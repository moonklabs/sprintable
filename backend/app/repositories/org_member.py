import uuid
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import OrgMember


class OrgMemberRepository:
    """org_id 기반 스코핑 — OrgScopedMixin 미사용이므로 BaseRepository 미상속."""

    def __init__(self, session: AsyncSession, org_id: uuid.UUID) -> None:
        self.session = session
        self.org_id = org_id

    def _base_filter(self):
        return (OrgMember.org_id == self.org_id, OrgMember.deleted_at.is_(None))

    async def get(self, id: uuid.UUID) -> OrgMember | None:
        result = await self.session.execute(
            select(OrgMember).where(*self._base_filter(), OrgMember.id == id)
        )
        return result.scalar_one_or_none()

    async def get_by_user(self, user_id: uuid.UUID) -> OrgMember | None:
        result = await self.session.execute(
            select(OrgMember).where(*self._base_filter(), OrgMember.user_id == user_id)
        )
        return result.scalar_one_or_none()

    async def list(self, **filters: Any) -> list[OrgMember]:
        q = select(OrgMember).where(*self._base_filter())
        for attr, val in filters.items():
            q = q.where(getattr(OrgMember, attr) == val)
        result = await self.session.execute(q)
        return list(result.scalars().all())

    async def create(self, **data: Any) -> OrgMember:
        obj = OrgMember(org_id=self.org_id, **data)
        self.session.add(obj)
        await self.session.flush()
        await self.session.refresh(obj)
        # story #3635(BE·결함 클래스 근본·prod, 페드루 PO 確定 2026-09-07) — org_member
        # 생성 경로 전수 그라운딩에서 이 메서드(관리자 직접 추가 org_members.py:154의
        # 유일한 호출부)만 members 앵커를 안 만들고 있었다(org_invite.py·organizations.py
        # 등 나머지는 이미 ensure_human_member 호출). 단일 choke point인 이 메서드
        # 안에서 채워 향후 새 호출부가 생겨도 자동으로 안전하다(호출부별로 흩어 두지
        # 않는다 — 새 판정자 발명 0, agent_anchor_sync.py의 같은 함수 재사용).
        from app.services.agent_anchor_sync import ensure_human_member
        await ensure_human_member(self.session, obj.id)
        return obj

    async def update(self, id: uuid.UUID, **data: Any) -> OrgMember | None:
        role_before = None
        if "role" in data:
            # story 5216 (S1, codex r1): the seat row is locked FOR UPDATE and its role read from the database in the same statement — a concurrent role change cannot slip between «the old role» and the
            # write, so «the role moved» is judged against the role this write really replaces (an unlocked read could compare a stale role and miss a change, or bump twice)
            role_before = (await self.session.execute(
                select(OrgMember.role).where(OrgMember.org_id == self.org_id, OrgMember.id == id).with_for_update()
            )).scalar_one_or_none()
        await self.session.execute(
            update(OrgMember)
            .where(OrgMember.org_id == self.org_id, OrgMember.id == id)
            .values(**data)
        )
        if "role" in data:
            # story #3510 — 0075 ID 보존 불변식(members.id == org_member.id, 휴먼)으로
            # 앵커(members.org_role)를 같은 트랜잭션에 동기화한다. members 행이 아직 없는
            # grant-only 휴먼(members-sync 갭)이면 0행 UPDATE로 조용히 no-op(anchor 리졸버가
            # org_members 폴백으로 흡수, member_resolver.py 참고) — 별도 존재 확인 불필요.
            from app.models.member import Member
            await self.session.execute(
                update(Member)
                .where(Member.id == id, Member.type == "human")
                .values(org_role=data["role"])
            )
        after = await self.get(id)
        if "role" in data and after is not None and role_before is not None and data["role"] != role_before:
            # story 5216 (S1): a role that moved raises the generation of this person's gateway bindings in this organization (every request of a live session reads it) — the seat row is written
            # above, the binding rows after: the one lock order
            from app.services.gateway_binding import bump

            await bump(self.session, org_id=self.org_id, account_user_id=after.user_id)
        return after

    async def soft_delete(self, id: uuid.UUID) -> bool:
        """deleted_at 설정으로 soft delete."""
        from datetime import datetime, timezone
        member = await self.get(id)
        if member is None:
            return False
        await self.session.execute(
            update(OrgMember)
            .where(OrgMember.org_id == self.org_id, OrgMember.id == id)
            .values(deleted_at=datetime.now(timezone.utc))
        )
        return True
