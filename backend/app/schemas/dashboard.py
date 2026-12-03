from __future__ import annotations

import uuid
from typing import Any

from pydantic import BaseModel

from app.schemas.time_block import TimeBlock


class StoryItem(BaseModel):
    id: uuid.UUID
    title: str
    status: str
    story_points: int | None = None


class TaskItem(BaseModel):
    id: uuid.UUID
    title: str
    status: str


class MemoItem(BaseModel):
    id: uuid.UUID
    title: str | None
    status: str


class ForMember(BaseModel):
    """story 5100 — WHOSE work the answer lists: the member asked for (`member_id`; the caller's own when none is given). A fact, not a hint: `my_stories` / `my_tasks` read as «mine» to
    an agent that was asked about a PERSON's work — `type` says «agent» or «human», `name` says who (dev probe 12-03: 6 of 10 bare Claude runs answered «nothing assigned to you»
    from the agent's own empty list)."""
    id: uuid.UUID
    name: str
    type: str  # 'human' | 'agent'


class DashboardResponse(BaseModel):
    my_stories: list[StoryItem]
    my_tasks: list[TaskItem]
    open_memos: list[MemoItem]
    # story 5115 — the time basis (`now_utc` · the organization's zone · its «today»)
    time: TimeBlock
    for_member: ForMember
