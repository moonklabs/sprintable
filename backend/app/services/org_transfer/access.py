"""Who may take an organization out. The bundle is the organization's every conversation and document, so only an OWNER of that organization may export it — read where the
rest of the product reads «owner» (`services.remote_control.owner_people`: `members.org_role` on the anchor branch, `org_members.role` on the legacy one)."""
from __future__ import annotations

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.remote_control import owner_people


class NotOrgOwnerError(PermissionError):
    """the person is not an owner of the organization — nothing is exported"""


async def ensure_org_owner(db: AsyncSession, org_id: uuid.UUID, user_id: uuid.UUID) -> uuid.UUID:
    """The owner's member id in this organization, or `NotOrgOwnerError`. Answers the same refusal for «not a member» and «a member, not an owner» (no hint who is in the org)."""
    owners = await owner_people(db, org_id)
    member_id = owners.get(user_id)
    if member_id is None:
        raise NotOrgOwnerError("only an owner of the organization can export it")
    return member_id
