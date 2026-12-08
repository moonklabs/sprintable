"""story 5164 — «이 서버에는 AI가 연결되어 있지 않아요»: the one question (`ai_availability.ai_connected`) asked before any screen or job calls Vertex.

Each test says both sides: AI NOT connected → the state (at once · no call to Vertex · no queue), AI connected → the path that existed before. The conftest default is
«connected» (a test of an AI path mocks the Vertex client); here a test calls `_off()` to say the server has no AI. Reverting the precheck of a surface makes its
«off» test red (the Vertex client would be called / the job queued) — and reverting the cache makes `test_the_answer_is_asked_once_and_remembered` red.
"""
import asyncio
import time
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from app.services import ai_availability, embedding_client


def _off(monkeypatch):
    ai_availability.reset_cache()
    monkeypatch.setattr(embedding_client, "has_credentials", lambda: False)


def _loop():
    return SimpleNamespace(
        id=uuid.uuid4(), org_id=uuid.uuid4(), project_id=uuid.uuid4(), title="loop", goal_tags=["x"], created_by_member_id=uuid.uuid4(),
    )


# ── the question itself ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_answer_is_asked_once_and_remembered(monkeypatch):
    ai_availability.reset_cache()
    calls = []

    def slow_no():
        calls.append(1)
        time.sleep(0.2)  # the real lookup of a server without credentials waits ~3 s; the shape is the same
        return False

    monkeypatch.setattr(embedding_client, "has_credentials", slow_no)
    t0 = time.monotonic(); first = ai_availability.ai_connected(); first_s = time.monotonic() - t0
    t0 = time.monotonic(); second = ai_availability.ai_connected(); second_s = time.monotonic() - t0
    assert (first, second) == (False, False) and len(calls) == 1
    assert first_s >= 0.2 and second_s < 0.05  # only the first ask waits


def test_a_remembered_answer_expires(monkeypatch):
    ai_availability.reset_cache()
    answers = iter([False, True])
    monkeypatch.setattr(embedding_client, "has_credentials", lambda: next(answers))
    assert ai_availability.ai_connected() is False
    monkeypatch.setattr(ai_availability, "TTL_SECONDS", 0.0)  # past its time: asked again, and the new answer is believed
    assert ai_availability.ai_connected() is True


async def test_the_async_ask_does_not_hold_the_event_loop(monkeypatch):
    ai_availability.reset_cache()

    def slow_no():
        time.sleep(0.3)
        return False

    monkeypatch.setattr(embedding_client, "has_credentials", slow_no)
    ticks = []

    async def ticker():
        while True:
            await asyncio.sleep(0.02)
            ticks.append(time.monotonic())

    task = asyncio.create_task(ticker())
    await asyncio.sleep(0.05)  # the ticker is running before the ask starts
    before = len(ticks)
    assert await ai_availability.ai_connected_async() is False
    ticked_during_the_ask = len(ticks) - before
    task.cancel()
    assert ticked_during_the_ask >= 5  # the loop kept running while the 0.3 s lookup waited in its thread (a held loop ticks 0 times)


def test_the_refusal_carries_a_code_and_the_sentence_in_both_languages():
    ko = ai_availability.not_connected_detail("ko")
    en = ai_availability.not_connected_detail("en")
    assert ko["code"] == en["code"] == "AI_NOT_CONNECTED"
    assert ko["message"] != en["message"] and ko["message"] and en["message"]
    assert "retry" not in en["message"].lower() and "again" not in en["message"].lower()  # no advice to try again


# ── surface 3: the similar-hypotheses search ────────────────────────────────────────────────────────────────────────────────

async def test_search_with_no_ai_answers_503_with_the_code_and_never_embeds(monkeypatch):
    from app.routers import context_pack as router

    _off(monkeypatch)
    embed = MagicMock(return_value=[0.1] * 768)
    session = AsyncMock()
    with patch("app.services.embedding_client.embed_text", embed), patch("app.services.project_auth.has_project_access", new=AsyncMock(return_value=True)):
        with pytest.raises(HTTPException) as err:
            await router.search_context_pack(
                project_id=uuid.uuid4(), query="query text", limit=5, locale="ko", accept_language=None,
                session=session, auth=SimpleNamespace(user_id=str(uuid.uuid4())), org_id=uuid.uuid4(),
            )
    assert err.value.status_code == 503 and err.value.detail["code"] == "AI_NOT_CONNECTED"
    embed.assert_not_called()


async def test_search_with_an_ai_still_asks_the_embedding_as_before():
    from app.routers import context_pack as router

    embed = MagicMock(return_value=None)  # connected, but Vertex gave nothing: the old EMBED_UNAVAILABLE answer, unchanged
    with patch("app.services.embedding_client.embed_text", embed), patch("app.services.project_auth.has_project_access", new=AsyncMock(return_value=True)):
        with pytest.raises(HTTPException) as err:
            await router.search_context_pack(
                project_id=uuid.uuid4(), query="query text", limit=5, locale="ko", accept_language=None,
                session=AsyncMock(), auth=SimpleNamespace(user_id=str(uuid.uuid4())), org_id=uuid.uuid4(),
            )
    assert err.value.status_code == 503 and err.value.detail["code"] == "EMBED_UNAVAILABLE"
    embed.assert_called_once()


# ── surface 2: the loop's context pack ──────────────────────────────────────────────────────────────────────────────────────

async def test_context_pack_with_no_ai_says_so_at_once_and_never_embeds(monkeypatch):
    from app.services.context_pack_items import build_loop_context_pack

    _off(monkeypatch)
    embed = MagicMock(return_value=[0.1] * 768)
    with patch("app.services.embedding_client.embed_text", embed):
        pack = await build_loop_context_pack(AsyncMock(), uuid.uuid4(), _loop())
    assert (pack.ai_connected, pack.embed_available, pack.items) == (False, False, [])
    embed.assert_not_called()


async def test_context_pack_with_an_ai_that_gives_no_vector_is_the_old_skipped_answer():
    from app.services.context_pack_items import build_loop_context_pack

    with patch("app.services.embedding_client.embed_text", MagicMock(return_value=None)):
        pack = await build_loop_context_pack(AsyncMock(), uuid.uuid4(), _loop())
    assert (pack.ai_connected, pack.embed_available) == (True, False)  # connected but Vertex answered nothing → «skipped», not «not connected»


# ── surface 1: the retro synthesis ──────────────────────────────────────────────────────────────────────────────────────────

async def test_retro_generation_with_no_ai_refuses_at_once_and_queues_nothing(monkeypatch):
    from app.routers import retros

    _off(monkeypatch)
    enqueue = AsyncMock()
    with patch("app.services.background_jobs.enqueue_background_job", enqueue):
        with pytest.raises(HTTPException) as err:
            await retros._queue_retro_generation(AsyncMock(), SimpleNamespace(), uuid.uuid4(), uuid.uuid4(), "synthesize", "en", None)
    assert err.value.status_code == 503 and err.value.detail["code"] == "AI_NOT_CONNECTED"
    assert "No AI" in err.value.detail["message"]
    enqueue.assert_not_called()


async def test_retro_generation_with_an_ai_queues_the_job_as_before():
    from app.routers import retros

    job = MagicMock()
    job.id, job.kind, job.status, job.result, job.error = uuid.uuid4(), "retro_synthesis", "pending", None, None
    job.created_at = job.finished_at = None
    with (
        patch("app.routers.retros.resolve_member", new=AsyncMock(return_value=SimpleNamespace(id=uuid.uuid4()))),
        patch("app.services.background_jobs.enqueue_background_job", new=AsyncMock(return_value=job)) as enqueue,
    ):
        resp = await retros._queue_retro_generation(AsyncMock(), SimpleNamespace(), uuid.uuid4(), uuid.uuid4(), "synthesize", "ko", None)
    assert resp.status_code == 202
    enqueue.assert_awaited_once()


# ── surface 4: the hypothesis «AI draft» ────────────────────────────────────────────────────────────────────────────────────

def test_a_draft_with_no_ai_is_the_template_at_once_and_never_calls_the_model(monkeypatch):
    from app.services import hypothesis

    _off(monkeypatch)
    gen = MagicMock(return_value="an AI sentence")
    with patch("app.services.llm_client.generate_text", gen):
        statement, llm_generated = hypothesis._draft_statement({"title": "a title", "description": "a description"})
    assert llm_generated is False and statement
    gen.assert_not_called()


def test_a_draft_with_an_ai_still_uses_the_model():
    from app.services import hypothesis

    with patch("app.services.llm_client.generate_text", MagicMock(return_value="an AI sentence")) as gen:
        statement, llm_generated = hypothesis._draft_statement({"title": "a title", "description": "a description"})
    assert (statement, llm_generated) == ("an AI sentence", True)
    gen.assert_called_once()


# ── surface 5: the briefing made by a status change ─────────────────────────────────────────────────────────────────────────

async def test_a_briefing_with_no_ai_does_not_embed_and_the_status_change_does_not_wait(monkeypatch):
    from app.services import loop_briefing

    _off(monkeypatch)
    embed = MagicMock(return_value=[0.1] * 768)
    created = {}

    class _Repo:
        def __init__(self, *a, **k): ...

        async def create(self, **kwargs):
            created.update(kwargs)
            return SimpleNamespace(id=uuid.uuid4())

    cm = MagicMock(); cm.__aenter__ = AsyncMock(return_value=None); cm.__aexit__ = AsyncMock(return_value=False)
    session = AsyncMock(); session.begin_nested = MagicMock(return_value=cm)
    loop = _loop()
    with (
        patch("app.services.embedding_client.embed_text", embed),
        patch("app.repositories.doc.DocRepository", _Repo),
        patch("app.services.doc_slug.resolve_unique_slug", new=AsyncMock(return_value="slug")),
    ):
        doc_id = await loop_briefing.assemble_context_pack_briefing(session, loop.org_id, loop)
    assert doc_id is not None and created["content"]
    embed.assert_not_called()


# ── the start-up warm-up and the catalog ────────────────────────────────────────────────────────────────────────────────────

def test_warming_up_asks_the_question_in_a_thread_and_remembers_the_answer(monkeypatch):
    ai_availability.reset_cache()
    monkeypatch.setattr(embedding_client, "has_credentials", lambda: False)
    ai_availability.warm_in_background()
    for _ in range(100):
        if ai_availability._answer is not None:
            break
        time.sleep(0.02)
    assert ai_availability._answer is not None and ai_availability._answer[0] is False


# ── added after review round 1 ──────────────────────────────────────────────────────────────────────────────────────────────

def test_concurrent_first_askers_share_one_lookup(monkeypatch):
    """Sixteen requests arrive while the server has not asked yet: ONE credential lookup, the others wait for its answer."""
    import threading

    ai_availability.reset_cache()
    calls = []

    def slow_no():
        calls.append(1)
        time.sleep(0.3)
        return False

    monkeypatch.setattr(embedding_client, "has_credentials", slow_no)
    answers = []
    ts = [threading.Thread(target=lambda: answers.append(ai_availability.ai_connected())) for _ in range(16)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert answers == [False] * 16 and len(calls) == 1


def test_the_korean_sentence_is_exact_and_gives_no_advice_to_try_again():
    msg = ai_availability.not_connected_detail("ko")["message"]
    assert msg == "이 서버에는 AI가 연결되어 있지 않아요"
    assert "다시" not in msg and "재시도" not in msg
