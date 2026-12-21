"""story #5165 — 마케팅 프리셋 시드 문안 «검수» → «검토» (사람들이 쓰는 말).

0398(뉴스레터)과 0399(블로그 글)가 놓은 플랫폼 프리셋 행(org_id NULL)의 사람이 읽는 문안 세 곳만 바꾸는
데이터 마이그레이션이다. 화면 문구는 같은 PR의 `apps/web/messages/ko.json`(`recipePreset.*`)이 시드 원문과
같아야 한다(tests/test_4202_platform_preset_copy_keys_realdb.py) — 두 곳이 갈리지 않게 한 묶음으로 낸다.

  preset.marketing.newsletter  description              «내용 검수와 발송 두 곳만 …» → «내용 검토와 발송 두 곳만 …»
  preset.marketing.newsletter  stage_metadata.review.action
                                                        «내용 검수 후 캠페인 만들기 승인» → «내용 검토 후 캠페인 만들기 승인»
  preset.marketing.blog_article stage_metadata.verification.action
                                                        «콘텐츠 규칙 검수 후 초안 제출» → «콘텐츠 규칙 검토 후 초안 제출»

안전 장치: 행마다 «지금 값이 옛 문안일 때만» 바꾼다(WHERE 절이 옛 값을 요구) — 이미 바뀐 행 · 다른 값으로 고친
행은 건드리지 않고, 두 번 돌려도 같다. 행이 없으면(프리셋을 아직 안 놓은 DB) 0행 갱신이라 아무 일도 안 한다.
downgrade는 같은 조건으로 옛 문안을 되돌린다. 스키마 · 다른 필드 · version 열은 바꾸지 않는다(0358과 같은 문안 보정).

Revision ID: 0516
Revises: 0515
Create Date: 2026-12-09
"""
from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0516"
down_revision = "0515"
branch_labels = None
depends_on = None

_NEWSLETTER = "preset.marketing.newsletter"
_BLOG = "preset.marketing.blog_article"

_NEWSLETTER_DESCRIPTION_OLD = (
    "소재 수집부터 발송 결과 확인까지 6단계예요. 내용 검수와 발송 두 곳만 사람이 승인하고, "
    "나머지는 에이전트가 진행해요."
)
_NEWSLETTER_DESCRIPTION_NEW = (
    "소재 수집부터 발송 결과 확인까지 6단계예요. 내용 검토와 발송 두 곳만 사람이 승인하고, "
    "나머지는 에이전트가 진행해요."
)
_NEWSLETTER_REVIEW_ACTION_OLD = "내용 검수 후 캠페인 만들기 승인"
_NEWSLETTER_REVIEW_ACTION_NEW = "내용 검토 후 캠페인 만들기 승인"
_BLOG_VERIFICATION_ACTION_OLD = "콘텐츠 규칙 검수 후 초안 제출"
_BLOG_VERIFICATION_ACTION_NEW = "콘텐츠 규칙 검토 후 초안 제출"


def upgrade() -> None:
    op.execute(sa.text("UPDATE event_definitions SET description = :new WHERE org_id IS NULL AND key = :key AND description = :old").bindparams(key=_NEWSLETTER, old=_NEWSLETTER_DESCRIPTION_OLD, new=_NEWSLETTER_DESCRIPTION_NEW))
    op.execute(sa.text("UPDATE event_definitions SET stage_metadata = jsonb_set(stage_metadata, '{review,action}', to_jsonb(CAST(:new AS text))) WHERE org_id IS NULL AND key = :key AND stage_metadata #>> '{review,action}' = :old").bindparams(key=_NEWSLETTER, old=_NEWSLETTER_REVIEW_ACTION_OLD, new=_NEWSLETTER_REVIEW_ACTION_NEW))
    op.execute(sa.text("UPDATE event_definitions SET stage_metadata = jsonb_set(stage_metadata, '{verification,action}', to_jsonb(CAST(:new AS text))) WHERE org_id IS NULL AND key = :key AND stage_metadata #>> '{verification,action}' = :old").bindparams(key=_BLOG, old=_BLOG_VERIFICATION_ACTION_OLD, new=_BLOG_VERIFICATION_ACTION_NEW))


def downgrade() -> None:
    op.execute(sa.text("UPDATE event_definitions SET stage_metadata = jsonb_set(stage_metadata, '{verification,action}', to_jsonb(CAST(:new AS text))) WHERE org_id IS NULL AND key = :key AND stage_metadata #>> '{verification,action}' = :old").bindparams(key=_BLOG, old=_BLOG_VERIFICATION_ACTION_NEW, new=_BLOG_VERIFICATION_ACTION_OLD))
    op.execute(sa.text("UPDATE event_definitions SET stage_metadata = jsonb_set(stage_metadata, '{review,action}', to_jsonb(CAST(:new AS text))) WHERE org_id IS NULL AND key = :key AND stage_metadata #>> '{review,action}' = :old").bindparams(key=_NEWSLETTER, old=_NEWSLETTER_REVIEW_ACTION_NEW, new=_NEWSLETTER_REVIEW_ACTION_OLD))
    op.execute(sa.text("UPDATE event_definitions SET description = :new WHERE org_id IS NULL AND key = :key AND description = :old").bindparams(key=_NEWSLETTER, old=_NEWSLETTER_DESCRIPTION_NEW, new=_NEWSLETTER_DESCRIPTION_OLD))
