"""story 5115 — `org_time.time_block`: the time basis a tool answer carries so an agent says «today / yesterday» in the right zone.

Pure (no DB): the clock is the `now` parameter. The boundary samples are the hours the story is about — a Korean organization
between 00:00 and 09:00 KST, when the UTC date is still the day before (`15:00Z` … `24:00Z`)."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timezone

import pytest

from app.schemas.time_block import TimeBlock
from unittest.mock import AsyncMock, patch

from app.services.org_time import TIME_FALLBACK_NOTE, is_valid_iana, org_time_block, time_block


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _utc(y, mo, d, h, mi=0, s=0, us=0):
    return datetime(y, mo, d, h, mi, s, us, tzinfo=timezone.utc)


def test_korean_org_just_after_the_utc_day_changes_in_seoul():
    """PO's probe time: 2026-12-02 17:31Z is 2026-12-03 02:31 in Seoul — «today» is 12-03, not the UTC 12-02."""
    b = time_block("Asia/Seoul", _utc(2026, 12, 2, 17, 31, 7))
    assert b["org_today"] == date(2026, 12, 3)
    assert b["org_timezone"] == "Asia/Seoul"
    assert b["basis"] == "org_setting"
    assert "note" not in b
    assert b["now_utc"] == _utc(2026, 12, 2, 17, 31, 7)
    assert b["org_now"].isoformat() == "2026-12-03T02:31:07+09:00"


@pytest.mark.parametrize(
    "now,expected_day",
    [
        (_utc(2026, 12, 2, 14, 59, 59), date(2026, 12, 2)),   # 23:59:59 KST — still 12-02
        (_utc(2026, 12, 2, 15, 0, 0), date(2026, 12, 3)),     # 00:00:00 KST — the day changed
        (_utc(2026, 12, 2, 23, 59, 59), date(2026, 12, 3)),   # 08:59:59 KST — the nine hours the story is about
        (_utc(2026, 12, 3, 0, 0, 0), date(2026, 12, 3)),      # UTC midnight: both zones now say 12-03
    ],
)
def test_the_nine_hours_where_utc_and_seoul_days_differ(now, expected_day):
    assert time_block("Asia/Seoul", now)["org_today"] == expected_day


def test_a_zone_behind_utc_says_the_day_before():
    b = time_block("America/Los_Angeles", _utc(2026, 12, 3, 3, 0))  # 19:00 PST on 12-02
    assert b["org_today"] == date(2026, 12, 2)
    assert b["org_now"].isoformat() == "2026-12-02T19:00:00-08:00"


def test_no_zone_set_is_not_guessed_and_says_so():
    """A null zone is NOT turned into KST: the day is UTC's, the basis says `utc_fallback`, and a note explains."""
    b = time_block(None, _utc(2026, 12, 2, 17, 31))
    assert b["org_timezone"] is None
    assert b["org_today"] == date(2026, 12, 2)
    assert b["basis"] == "utc_fallback"
    assert b["note"] == TIME_FALLBACK_NOTE
    assert b["org_now"].isoformat() == "2026-12-02T17:31:00+00:00"


@pytest.mark.parametrize("stored", ["", "Mars/Olympus", "not a zone", "../etc/passwd"])
def test_a_stored_value_that_cannot_be_loaded_falls_back_instead_of_failing(stored):
    b = time_block(stored, _utc(2026, 12, 2, 17, 31))
    assert b["org_timezone"] is None and b["basis"] == "utc_fallback" and b["org_today"] == date(2026, 12, 2)


def test_microseconds_are_dropped_and_the_instant_is_the_same():
    b = time_block("Asia/Seoul", _utc(2026, 12, 2, 17, 31, 7, 987654))
    assert b["now_utc"].microsecond == 0 and b["org_now"].microsecond == 0
    assert b["now_utc"] == b["org_now"]  # the same instant, drawn two ways


def test_default_clock_is_the_real_now():
    b = time_block("Asia/Seoul")
    assert abs((datetime.now(timezone.utc) - b["now_utc"]).total_seconds()) < 5


def test_the_block_fits_the_response_schema_and_serialises_utc_with_z():
    b = TimeBlock.model_validate(time_block("Asia/Seoul", _utc(2026, 12, 2, 17, 31, 7)))
    j = b.model_dump(mode="json")
    assert j["now_utc"].endswith("Z") and j["org_now"].endswith("+09:00") and j["org_today"] == "2026-12-03"
    assert j["basis"] == "org_setting" and j["note"] is None
    f = TimeBlock.model_validate(time_block(None, _utc(2026, 12, 2, 17, 31))).model_dump(mode="json")
    assert f["basis"] == "utc_fallback" and f["note"] == TIME_FALLBACK_NOTE


@pytest.mark.parametrize(
    "stored",
    [uuid.UUID(int=7), 7, 3.5, b"Asia/Seoul", ["Asia/Seoul"], {"zone": "Asia/Seoul"}, object(), True],
    ids=["uuid", "int", "float", "bytes", "list", "dict", "object", "bool"],
)
def test_a_value_of_the_wrong_type_is_utc_fallback_and_never_raises(stored):
    """CI caught it: a fake session's first scalar was a UUID, `ZoneInfo(<UUID>)` raised TypeError and the whole dashboard answer
    died with 500. The added block must never kill the answer it rides on — a non-string is «no zone», said plainly."""
    assert is_valid_iana(stored) is False
    b = time_block(stored, _utc(2026, 12, 2, 17, 31))
    assert b["org_timezone"] is None and b["basis"] == "utc_fallback" and b["org_today"] == date(2026, 12, 2)


def test_is_valid_iana():
    assert is_valid_iana("Asia/Seoul") and is_valid_iana("UTC")
    assert not is_valid_iana(None) and not is_valid_iana("") and not is_valid_iana("Mars/Olympus")


@pytest.mark.anyio
@pytest.mark.parametrize("failure", [RuntimeError("replica gone"), TypeError("expected str"), ConnectionError("reset")], ids=["runtime", "type", "connection"])
async def test_a_failed_zone_lookup_never_takes_the_answer_down(failure):
    """the block is an add-on to dashboard / session-context / activity answers: when the organization's zone cannot be read the block
    says utc_fallback and the original answer still goes out (it used to be a 500 for the whole answer)."""
    with patch("app.services.org_time.get_org_timezone", new_callable=AsyncMock, side_effect=failure):
        b = await org_time_block(object(), uuid.UUID(int=1), _utc(2026, 12, 2, 17, 31))
    assert b["basis"] == "utc_fallback" and b["org_timezone"] is None and b["org_today"] == date(2026, 12, 2)


@pytest.mark.anyio
async def test_a_failed_zone_lookup_logs_its_cause(caplog):
    """the fallback is silent for the caller but not for the operator: the warning carries the exception (a real DB error must be readable)."""
    with patch("app.services.org_time.get_org_timezone", new_callable=AsyncMock, side_effect=RuntimeError("replica gone")):
        with caplog.at_level("WARNING", logger="app.services.org_time"):
            await org_time_block(object(), uuid.UUID(int=1), _utc(2026, 12, 2, 17, 31))
    rec = [r for r in caplog.records if "lookup failed" in r.getMessage()]
    assert rec and rec[0].exc_info and "replica gone" in str(rec[0].exc_info[1])


@pytest.mark.anyio
async def test_a_good_lookup_is_passed_through_to_the_block():
    with patch("app.services.org_time.get_org_timezone", new_callable=AsyncMock, return_value="Asia/Seoul"):
        b = await org_time_block(object(), uuid.UUID(int=1), _utc(2026, 12, 2, 17, 31))
    assert b["basis"] == "org_setting" and b["org_today"] == date(2026, 12, 3)


@pytest.mark.anyio
async def test_a_lookup_that_returns_the_wrong_type_is_utc_fallback():
    """the CI case: the fake session's first scalar was a UUID"""
    with patch("app.services.org_time.get_org_timezone", new_callable=AsyncMock, return_value=uuid.UUID(int=9)):
        b = await org_time_block(object(), uuid.UUID(int=1), _utc(2026, 12, 2, 17, 31))
    assert b["basis"] == "utc_fallback" and b["org_timezone"] is None
