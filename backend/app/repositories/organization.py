from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.deletion_audit import DeletionAuditLog
from app.models.organization import Organization
from app.models.participation import ParticipationRole
from app.models.project import OrgMember, Project
from app.services.org_billing_end import end_org_billing
from app.services.org_subscription_checkout import STALE_CLAIM_WINDOW

logger = logging.getLogger(__name__)

# SID 265f5b13/#2049 AC1: 신규 조직 생성 직후 참여 역할 세트가 하나도 안 만들어져
# `resolve_implementation_participation`(app/services/verdict_capture.py:55-63)이 항상
# is_default=True 역할을 못 찾고 None을 반환 — merge 게이트가 신규 조직 전부에서 원천적으로
# 안 만들어지는 P0였다(#2047 AC5 라이브 검증 중 발견: dev 테스트 조직 4곳 중 3곳은 role 0,
# 1곳은 is_default 없는 role 1개뿐). 뭉클랩(유일하게 정상 동작하는 조직)이 실측으로 보유한
# 5종 세트(implementation/po/qa/design/devops, 전부 2026-05-31 동시 생성)를 그대로 재사용한다
# — `hypothesis_owner`(2026-06-13 추가)는 다른 시점에 다른 경로로 생긴 역할이라 이 "기본 세트"
# 결정에서 제외한다(근거: created_at이 나머지 5개와 다름 → 별도 기능의 부산물로 판단).
DEFAULT_PARTICIPATION_ROLES: tuple[tuple[str, str, bool], ...] = (
    ("implementation", "구현", True),
    ("po", "PO", False),
    ("qa", "QA", False),
    ("design", "디자인", False),
    ("devops", "DevOps", False),
)


@dataclass
class OrgImpact:
    project_count: int
    member_count: int
    has_active_subscription: bool


@dataclass
class OrganizationWithRole:
    id: uuid.UUID
    name: str
    slug: str
    plan: str
    role: str
    timezone: str | None = None


class OrganizationRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get(self, org_id: uuid.UUID) -> Organization | None:
        result = await self.session.execute(
            select(Organization).where(Organization.id == org_id)
        )
        return result.scalar_one_or_none()

    async def slug_exists(self, slug: str) -> bool:
        result = await self.session.execute(
            select(Organization.id).where(Organization.slug == slug)
        )
        return result.scalar_one_or_none() is not None

    async def get_by_slug(self, slug: str) -> Organization | None:
        """story 139d2405(S-slug-infra): workspace slug 해소용(slug 전역 유일)."""
        result = await self.session.execute(
            select(Organization).where(Organization.slug == slug)
        )
        return result.scalar_one_or_none()

    async def create(
        self, name: str, slug: str, owner_member_id: uuid.UUID | None, timezone: str | None = None,
    ) -> Organization | None:
        if await self.slug_exists(slug):
            return None
        org = Organization(name=name, slug=slug, timezone=timezone)
        self.session.add(org)
        await self.session.flush()
        await self.session.refresh(org)
        # SID 265f5b13/#2049 AC1: 참여 역할 세트를 org 생성과 함께 심어 merge 게이트(및
        # participation을 전제하는 다른 모든 경로)가 신규 조직에서도 처음부터 동작하게 한다.
        self.session.add_all([
            ParticipationRole(org_id=org.id, key=key, label=label, is_default=is_default)
            for key, label, is_default in DEFAULT_PARTICIPATION_ROLES
        ])
        if owner_member_id is not None:
            await self.session.execute(
                text(
                    "INSERT INTO org_members (org_id, user_id, role)"
                    " SELECT :org_id, user_id, 'owner' FROM team_members WHERE id = :member_id"
                    " ON CONFLICT (org_id, user_id) DO NOTHING"
                ),
                {"org_id": str(org.id), "member_id": str(owner_member_id)},
            )
            # story #3635(BE·결함 클래스 근본·prod, 카디르 PR#3987 재발견, 페드루 코드 재확認
            # 2026-09-07) — 4번째 org_member 생성 경로. organizations.py::create_organization
            # 라우터의 owner_member_id=None 갈래(아래)만 ensure_human_member를 불렀고, 이
            # owner_member_id 지정 갈래(admin이 team_members id로 owner를 지정하는 호출)는
            # 여기 원자 INSERT만 하고 앵커를 안 만들었다 — ON CONFLICT DO NOTHING이라 RETURNING
            # 불가라, 라우터의 동형 패턴(94-107행) 그대로 두 단계(대상 user_id 조회 → 그
            # user_id로 방금 만든 org_member.id 재조회)로 캡처한 뒤 ensure_human_member를 부른다.
            from app.services.agent_anchor_sync import ensure_human_member

            target_user_id = (
                await self.session.execute(
                    text("SELECT user_id FROM team_members WHERE id = :member_id"),
                    {"member_id": str(owner_member_id)},
                )
            ).scalar_one_or_none()
            if target_user_id is not None:
                om_id = (
                    await self.session.execute(
                        text(
                            "SELECT id FROM org_members"
                            " WHERE org_id = :org_id AND user_id = :user_id"
                            " AND deleted_at IS NULL LIMIT 1"
                        ),
                        {"org_id": str(org.id), "user_id": str(target_user_id)},
                    )
                ).scalar_one_or_none()
                if om_id is not None:
                    await ensure_human_member(self.session, om_id)
        # fresh org에 default implementation 역할 시드 — 없으면 merge gate가
        # "no implementation participation"으로 gate row 없이 영구 보류(교착).
        from app.services.participation_helpers import seed_default_participation_role

        await seed_default_participation_role(self.session, org.id)
        return org

    async def list_for_user(self, user_id: uuid.UUID) -> list[OrganizationWithRole]:
        """사용자가 org_members로 속한 Organization 목록 반환 (name ASC)."""
        result = await self.session.execute(
            select(
                Organization.id,
                Organization.name,
                Organization.slug,
                Organization.plan,
                Organization.timezone,
                OrgMember.role,
            )
            .join(OrgMember, OrgMember.org_id == Organization.id)
            .where(
                OrgMember.user_id == user_id,
                OrgMember.deleted_at.is_(None),
            )
            .order_by(Organization.name.asc())
        )
        return [
            OrganizationWithRole(
                id=row.id, name=row.name, slug=row.slug, plan=row.plan, role=row.role, timezone=row.timezone,
            )
            for row in result.all()
        ]

    async def get_member_role(self, org_id: uuid.UUID, user_id: uuid.UUID) -> str | None:
        """org_members에서 user의 role 반환. 미소속 시 None."""
        result = await self.session.execute(
            select(OrgMember.role).where(
                OrgMember.org_id == org_id,
                OrgMember.user_id == user_id,
                OrgMember.deleted_at.is_(None),
            )
        )
        return result.scalar_one_or_none()

    async def update_name(self, org_id: uuid.UUID, name: str) -> Organization | None:
        """Organization 이름 수정 후 갱신된 객체 반환. 미존재 시 None."""
        org = await self.get(org_id)
        if org is None:
            return None
        org.name = name
        await self.session.flush()
        await self.session.refresh(org)
        return org

    async def _billing_is_live(self) -> bool:
        """story #4752 (4756 prod promotion): is payment entry open on this deployment — `platform_settings.billing_checkout_enabled`, the one value every checkout road judges by
        (`services/platform_settings.require_billing_checkout_enabled`; off by default, migration 0255). Where it is off the billing tab does not exist on the web and no checkout can
        begin, so a subscription row there is not something the person can «cancel first» (an admin plan grant is enough to make one): it must not stop a deletion. A missing row
        counts as open — the side that blocks, never the one that silently ends a subscription. One statement; no payment module is imported."""
        row = (await self.session.execute(text("SELECT billing_checkout_enabled FROM platform_settings LIMIT 1"))).first()
        return True if row is None else bool(row[0])

    async def _carries_payment_ties(self, org_id: uuid.UUID) -> bool:
        """story #4752 (codex): the «no money» premise of a closed payment entry is checked, not assumed — the switch may have been turned off after payments existed. An organization that
        holds a provider subscription id (Polar), an active billing key or a confirmed order is not one the closing may end quietly (the provider side would go on charging / is owed a
        refund): it keeps blocking, as on a deployment with payment entry open. A grant-only row has none of these."""
        row = await self.session.execute(
            text(
                "SELECT 1 WHERE EXISTS (SELECT 1 FROM org_subscriptions WHERE org_id = :o AND polar_subscription_id IS NOT NULL)"
                " OR EXISTS (SELECT 1 FROM org_billing_keys WHERE org_id = :o AND status = 'active')"
                " OR EXISTS (SELECT 1 FROM billing_orders WHERE org_id = :o AND status = 'confirmed')"
            ),
            {"o": str(org_id)},
        )
        return row.first() is not None

    async def _has_active_or_in_flight_subscription(self, org_id: uuid.UUID) -> bool:
        """구독 status='active'뿐 아니라 #2511(결제②-D후속) checkout_claimed_at이
        STALE_CLAIM_WINDOW 안(=진행 中)인 claim도 "활성"으로 취급한다.

        카디르 결함사냥 HIGH②(#2898 재QA, 2026-08-07) — checkout claim 성공 直後(구독
        status는 아직 'pending', active 아님)의 그 창에서는 이 체크가 놓쳤다: org 삭제가
        (구독 status='active' 아님이라) 통과해버리면, 뒤늦게 그 checkout의 charge가
        confirmed돼도 org가 이미 사라진 뒤라 **삭제된 org에 실 청구가 완료**될 수 있었다
        (#2896 step④ CAS는 org_id 매칭이라 org 삭제 자체는 못 막는 축). #2511과 동일
        STALE_CLAIM_WINDOW/SSOT로 "진행 中"을 판정 — 죽은/멈춘(stale) claim은 여전히
        무시(자기치유 회귀 없음).

        story #4752 (4756): where payment entry is closed (`_billing_is_live` false) and the organization carries no payment ties (`_carries_payment_ties`) nothing counts — the closing ends the row with the organization (no money moves)."""
        if not await self._billing_is_live() and not await self._carries_payment_ties(org_id):
            return False
        now = datetime.now(timezone.utc)
        row = await self.session.execute(
            text(
                "SELECT 1 FROM org_subscriptions WHERE org_id = :org_id AND ("
                " status = 'active'"
                " OR (checkout_claimed_at IS NOT NULL AND checkout_claimed_at >= :stale_cutoff)"
                ") LIMIT 1"
            ),
            {"org_id": str(org_id), "stale_cutoff": now - STALE_CLAIM_WINDOW},
        )
        return row.first() is not None

    async def get_impact(self, org_id: uuid.UUID) -> OrgImpact:
        """삭제 전 영향도 조회 — project 수, member 수, 활성(또는 진행 中 checkout claim)
        subscription 여부."""
        proj_count_row = await self.session.execute(
            select(func.count()).select_from(Project).where(
                Project.org_id == org_id,
                Project.deleted_at.is_(None),
            )
        )
        project_count = proj_count_row.scalar() or 0

        member_count_row = await self.session.execute(
            select(func.count()).select_from(OrgMember).where(
                OrgMember.org_id == org_id,
                OrgMember.deleted_at.is_(None),
            )
        )
        member_count = member_count_row.scalar() or 0

        has_active_subscription = await self._has_active_or_in_flight_subscription(org_id)

        return OrgImpact(
            project_count=project_count,
            member_count=member_count,
            has_active_subscription=has_active_subscription,
        )

    async def delete_by_user(
        self, org_id: uuid.UUID, user_id: uuid.UUID, confirmation: str,
        confirm_without_impact: bool = False,
    ) -> dict:
        """owner 전용 삭제 — user_id로 직접 권한 검증 + confirmation 문자열 검사.

        #2092(P0 보안, 유나 발견 2026-07-22) — 이전엔 GET /{id}/impact(영향도 미리보기)와
        이 삭제 자체가 서버에서 완전히 무관계였다. 화면이 조회 실패 상태에서도 "계속
        진행해도 됩니다"라고 권했고, 설령 화면 카피를 고쳐도 서버가 impact 조회 성공
        여부를 아예 안 보므로 API 직접 호출로 그대로 뚫렸다(카피 수정만으론 동작 결함이
        안 닫힌다는 게 story 원문 핵심).

        fix: 삭제 직전 서버가 **직접** get_impact()를 재조회한다(클라이언트가 "조회
        실패했다"고 주장하는 걸 신뢰하지 않는다 — 서버 자신의 조회 성패만 신뢰). 그 재조회
        자체가 실패하면 confirm_without_impact=True(사용자가 "확認하지 못한 상태로
        삭제합니다"를 명시 인정)가 아닌 한 거부한다. override로 진행된 삭제는
        DeletionAuditLog.note에 그 사실을 남긴다(AC3 "확認 없이 삭제한 것으로 기록됩니다").

        카디르 결함사냥 TOCTOU-fix(3차 재QA, #2898 리뷰, 2026-08-07) — 이전엔 "재확認"
        헬퍼 체크가 실제로는 딱 한 번뿐이었고, savepoint로 감싼 두 번째 get_impact()
        호출은 반환값을 버려("에러 안 났나"만 보는 부작용용) 재확認이 실은 재확認이
        아니었다. 그 헬퍼 통과~실 delete 사이(여러 statement)에 별도 커넥션이 checkout
        claim을 UPSERT+commit해도(org_subscriptions.org_id는 organizations에 FK가
        없어 DB가 이 경쟁을 원천 차단 안 함, READ COMMITTED) 못 잡는 TOCTOU였다.

        근본 fix: org 행 자체를 `FOR UPDATE`로 잠근다(함수 시작, 다른 모든 체크보다
        먼저) — checkout claim UPSERT 경로(org_subscription_checkout.py)도 자기
        claim 시작 前에 같은 org 행을 FOR UPDATE로 잠그므로, 이 행을 두고 둘이
        Postgres 자체의 행 잠금으로 직렬화된다. 어느 쪽이 먼저 잠그든 "창"이 없다 —
        삭제가 먼저면 checkout이 커밋된 삭제 後 org 없음으로 실패, checkout이 먼저면
        삭제가 그 lock 해제(=claim 커밋) 後에야 재조회해 "진행 中"을 정확히 본다.
        재조회(get_impact) 반환값도 이제 실제 게이트로 쓴다(버리지 않는다)."""
        # story #4771 (follow-up, security lens): the final `DELETE FROM organizations` sets `users.last_org_id` NULL (FK ON DELETE SET NULL) for every user that points at the
        # organization — a USER row, taken AFTER the organization row, while the account deletion takes the user row first and the organization rows next: organization delete ‖
        # account deletion deadlocked (7 + 1 of 60 rounds measured; 6 of 20 in PR 5217's CI once a sign-in leaves `last_org_id` behind). The one order puts users before the
        # organization, so the users that point at it are locked HERE, in id order, before the organization row. Only after the owner check (a plain read): somebody who may not
        # delete the organization is refused without taking a lock a member's account deletion could wait on. The row-by-row work below is unchanged.
        if (await self.session.execute(select(Organization.id).where(Organization.id == org_id))).scalar_one_or_none() is None:
            return {"ok": False, "reason": "not_found"}
        if await self.get_member_role(org_id=org_id, user_id=user_id) != "owner":
            return {"ok": False, "reason": "forbidden"}
        await self.session.execute(
            text("SELECT id FROM users WHERE last_org_id = :o ORDER BY id FOR UPDATE"), {"o": org_id},
        )
        lock_result = await self.session.execute(
            select(Organization).where(Organization.id == org_id).with_for_update()
        )
        org = lock_result.scalar_one_or_none()
        if org is None:
            return {"ok": False, "reason": "not_found"}

        role = await self.get_member_role(org_id=org_id, user_id=user_id)
        if role != "owner":
            return {"ok": False, "reason": "forbidden"}

        if confirmation != org.name:
            return {"ok": False, "reason": "confirmation_mismatch"}

        # 카디르 결함사냥 HIGH①(#2898 2차 재QA, 2026-08-07) — get_impact()가 진짜
        # Postgres 에러로 실패하면 그 커넥션의 트랜잭션 자체가 "aborted" 상태로
        # 오염된다. override(confirm_without_impact=True)로 진행해도 그 아래
        # audit-log insert·org delete가 같은(오염된) 트랜잭션 위에서 실행되므로
        # 조용히 실패하거나, 이 함수는 {"ok": True}를 반환했는데 실제로는 아무것도
        # 안 지워지고 라우터의 후속 commit(try/except 없음)에서야 500이 터졌다 —
        # override라는 탈출구가 정작 가장 현실적인 실패(진짜 DB 에러)에서 "깨끗한
        # 성공도 깨끗한 실패도 아닌 500"이 되는 게 근본 결함. get_impact() 호출을
        # SAVEPOINT(begin_nested)로 감싸 실패해도 바깥 트랜잭션(FOR UPDATE 락 포함)은
        # 오염되지 않게 한다 — 그 아래 audit insert·delete는 항상 깨끗한 트랜잭션
        # 위에서 실행된다.
        impact_note: str | None = None
        try:
            async with self.session.begin_nested():
                impact = await self.get_impact(org_id=org_id)
        except Exception:
            logger.warning(
                "org.delete.impact_check_failed org_id=%s confirm_without_impact=%s",
                org_id, confirm_without_impact, exc_info=True,
            )
            if not confirm_without_impact:
                return {"ok": False, "reason": "impact_unavailable"}
            impact_note = "영향도(impact) 확認 없이 삭제됨 — 조회 실패 상태에서 사용자가 명시적으로 진행을 인정"
        else:
            # 반환값을 실제로 쓴다 — FOR UPDATE로 잠근 이 시점 기준 최신 상태(checkout이
            # 락 대기 中이었다면 이 재조회 前에 이미 커밋 완료된 뒤이므로 여기 반영됨).
            if impact.has_active_subscription:
                return {"ok": False, "reason": "active_subscription"}

        return await self._close_organization(org, actor_user_id=user_id, note=impact_note)

    async def delete_for_account_closure(self, org_id: uuid.UUID, user_id: uuid.UUID) -> dict:
        """story #4752 (AC4, PO rule): the account deletion closes an organization whose only active member is the person deleting the account — the same closing as the owner's
        organization delete (`_close_organization`: audit row, people's seats, public links and keys, channel tokens, billing), without the typed name or the impact preview (the
        confirmation window of the account deletion names the organizations that close with it). Whatever the person's role. An active (or in-flight) subscription stops it —
        `active_subscription`: a paid organization is cancelled first, by hand. The organization row is locked first, as in the owner's delete."""
        lock_result = await self.session.execute(select(Organization).where(Organization.id == org_id).with_for_update())
        org = lock_result.scalar_one_or_none()
        if org is None:
            return {"ok": False, "reason": "not_found"}
        if await self._has_active_or_in_flight_subscription(org_id):
            return {"ok": False, "reason": "active_subscription"}
        # the plan said nobody else is active here; someone may have joined since (an accepted invite does not take this lock) — look again, now that the row is held (codex 5189)
        joined = (await self.session.execute(
            text(
                "SELECT count(*) FROM org_members x"
                " WHERE x.org_id = :o AND x.deleted_at IS NULL AND x.user_id <> :u"
            ),
            {"o": org_id, "u": user_id},
        )).scalar_one()
        if joined:
            return {"ok": False, "reason": "members_joined"}
        return await self._close_organization(org, actor_user_id=user_id, note="account deletion: the only member left, the organization closes with the account")

    async def _close_organization(self, org: Organization, *, actor_user_id: uuid.UUID, note: str | None) -> dict:
        """The closing of an organization both deletes share (the owner's delete and the account deletion): the checks (who may · name · impact · subscription) are the callers'."""
        org_id = org.id
        self.session.add(DeletionAuditLog(
            id=uuid.uuid4(), org_id=org_id, actor_id=actor_user_id,
            entity_type="organization", entity_id=org_id, entity_title=org.name,
            note=note,
        ))
        # story 4726 — `org_members.org_id` has no foreign key (baseline schema.sql: only a primary key and a unique on
        # (org_id, user_id)), so deleting the organizations row below does not remove the people's rows: the owner row stayed
        # with deleted_at NULL and kept counting in the free plan's owned-organization limit (ee/plan_limits.py
        # check_org_create_limit) — the one person who deleted their only organization could not make a new one (402 on dev,
        # 10-17). The rows of a deleted organization are ended with it, in the same transaction, the way an account or member
        # removal ends them (deleted_at): every reader of org_members already filters `deleted_at IS NULL`, so the fix lives
        # here once instead of in each of the readers (35 raw queries and 73 ORM selects).
        await self.session.execute(
            update(OrgMember)
            .where(OrgMember.org_id == org_id, OrgMember.deleted_at.is_(None))
            .values(deleted_at=func.now())
        )
        # story 5216 (S1): the organization's gateway bindings end with it (the seats above first, then the binding rows — the one lock order); the rows go with the organization (cascade) right after
        from app.services.gateway_binding import revoke_bindings_of_organization

        await revoke_bindings_of_organization(self.session, org_id=org_id)
        # story #4771 — the one lock order: the agent member rows, then the setup rows, BEFORE any key row. The statements below revoke the organization's agent keys, and the
        # final delete cascades to `desktop_setups`; with the keys first this was the opposite of a disconnect, the account deletion's closer, a member removal and migrations
        # 0463 / 0464 (all: agent member rows → setup rows → keys → tokens), a deadlock pair whenever they overlapped (3 + 1 of 20 randomly started rounds on develop,
        # measured by the security lens). Taking both here, in id order, makes the cascade find rows this transaction already holds. The order, outermost first:
        # users · organization · refresh tokens · seats (`org_members`) · agent member rows · setup rows · agent keys then device tokens · everything else.
        await self.session.execute(
            text("SELECT id FROM members WHERE org_id = :o AND type = 'agent' ORDER BY id FOR UPDATE"), {"o": org_id},
        )
        await self.session.execute(
            text("SELECT id FROM desktop_setups WHERE org_id = :o ORDER BY id FOR UPDATE"), {"o": org_id},
        )
        # story 4728 (AC0 measured on a real PG): the organization row going away leaves the public links, public keys and agent keys
        # of that organization alive in tables with no foreign key to it (doc_share_tokens · org_metering_keys · site_posts · agent_api_keys
        # all keep org_id as a plain column) — a doc share link kept answering 200 with the deleted organization's text. They are ended
        # here, in the delete's own transaction, before `members` is cascaded away (that cascade turns agent_api_keys.member_id to NULL and
        # the key could no longer be matched to its organization). The public readers also check that the organization exists
        # (services/doc_share.resolve_public · services/pageview_counter.resolve_org_by_public_key), which covers organizations that were
        # deleted before this change.
        for stmt in (
            "UPDATE doc_share_tokens SET status = 'revoked', revoked_at = now() WHERE org_id = :o AND status = 'active'",
            "UPDATE org_metering_keys SET revoked_at = now() WHERE org_id = :o AND revoked_at IS NULL",
            "UPDATE site_posts SET unpublished_at = now() WHERE org_id = :o AND unpublished_at IS NULL",
            # the same for what background jobs would keep using for a dead organization: the channel tokens its refresh cron renews, the
            # GA4 tokens its scoring cron reads, and the posts that are still waiting to go out to an outside channel
            "UPDATE channel_connections SET status = 'revoked', encrypted_access_token = NULL, encrypted_refresh_token = NULL"
            " WHERE org_id = :o AND status <> 'revoked'",
            "DELETE FROM ga4_connections WHERE org_id = :o",
            "UPDATE publication_commands SET status = 'cancelled' WHERE org_id = :o AND status IN ('pending', 'blocked', 'blocked_unapproved')",
            (
                "UPDATE agent_api_keys SET revoked_at = now() WHERE revoked_at IS NULL"
                " AND (member_id IN (SELECT id FROM members WHERE org_id = :o)"
                " OR team_member_id IN (SELECT id FROM members WHERE org_id = :o))"
            ),
        ):
            await self.session.execute(text(stmt), {"o": org_id})
        # story #4752 (4756): the organization's subscription row is ended HERE, by a statement of its own, not only by `end_org_billing` below — a deployment that does not carry the
        # billing modules (prod while payment entry is closed) has no `end_org_billing`, and a row left `active` on a deleted organization is picked up by the renewal job (it tries to
        # charge, finds no billing key, flips the row to past_due and, a grace period later, writes a free row for an organization that is gone). The same statement as the subscription
        # line of `end_org_billing` (a subset, so running both changes nothing): develop and a deployment without billing end the row the same way. No money, key or order is touched here.
        await self.session.execute(
            text(
                "UPDATE org_subscriptions SET status = 'canceled', checkout_claimed_at = NULL, updated_at = now()"
                " WHERE org_id = :o AND status IN ('active', 'past_due', 'pending')"
            ),
            {"o": org_id},
        )
        await end_org_billing(self.session, org_id)  # failed 주문 · 빌링키 · 구독 — 같은 트랜잭션
        await self.session.delete(org)
        return {"ok": True}

    # #2092(카디르 결함사냥, #2898 리뷰, 2026-08-07) — 구 delete(org_id, requester_member_id)
    # 메서드를 제거했다. 이 fix가 새로 만든 안전장치(impact 재조회+savepoint 격리·human-only
    # 강제(라우터)·checkout_claimed_at 인지·DeletionAuditLog 기입) 전부가 이 메서드에는
    # 하나도 없었다 — 호출부가 현재 0곳(grep 확認, 죽은 코드)이지만, 살려두면 향후 누군가
    # "더 짧으니까" 실수로 이걸 다시 배선해 이번 fix 전체를 조용히 무력화하는 "부활 경로"가
    # 된다. 그 경로 자체를 없앤다 — private화(밑줄)가 아니라 삭제, 죽은 트랩은 존재 자체가
    # 위험이라 남겨둘 이유가 없다.
