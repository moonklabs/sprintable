from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict


class MeResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    org_id: uuid.UUID
    # story 5041 (④ lap): null = the person's organisation has NO project. It used to be the ORGANISATION's id standing in for one (the field was a required UUID), which the next call took for a project («project_ids not in org»).
    project_id: uuid.UUID | None = None
    user_id: uuid.UUID | None = None
    name: str | None  # story #3758 — org_members-only 폴백 분기가 display_name 없으면 None을 정직하게 돌림(email/id 폴백 0)
    email: str | None = None  # E-ONBOARDING S2: User.email 노출
    type: str
    role: str
    is_active: bool
    project_name: str | None = None
    # story 5225: the organization of this answer lives on another server now and is read-only here — its address ('' = the address is not known); null = it is not moved. The paired window (second
    # computer · phone) has no organization list to read it from, so it reads it here.
    moved_to: str | None = None
    has_password: bool | None = None
    # story #3122(계정 연결) — 설정 화면이 "어떤 provider가 이미 연결돼 있는지" 그리는 데 씀.
    # linked_providers=[]가 has_password=False와 같이 오면(둘 다 로그인 수단 0) 그 자체가
    # 이상 상태(가입 rail 어딘가 결함)라 unlink 가드(auth.py LAST_LOGIN_METHOD)가 막는다 —
    # 이 응답 필드는 순수 표시용, unlink 허용 판정은 서버가 매번 다시 계산한다(신뢰 안 함).
    linked_providers: list[str] = []
    # story #3768 — 설정 화면의 TwoFactorSection이 상태를 알려고 POST /totp/setup을
    # «마운트마다» 불러 매번 새 시크릿을 DB에 썼다(읽어야 할 자리에 쓰기). has_password와
    # 같은 자리에 읽기 전용으로 노출 — User.totp_enabled 그대로, 새 개념 0.
    totp_enabled: bool | None = None


class UpdateMe(BaseModel):
    name: str
