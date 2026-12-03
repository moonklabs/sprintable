"""story 5115 — the «time basis» block a tool answer carries so an agent says «today / yesterday» in the right zone.
Built by `app.services.org_time.time_block` (the one place)."""
from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel


class TimeBlock(BaseModel):
    now_utc: datetime
    # IANA name of the organization's zone; null = the organization has not set one (never guessed)
    org_timezone: str | None
    # the calendar day it is for the organization right now (UTC's day when `basis` is `utc_fallback`)
    org_today: date
    # the same instant as `now_utc`, drawn with the zone's offset
    org_now: datetime
    basis: Literal["org_setting", "utc_fallback"]
    note: str | None = None
