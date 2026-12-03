"""story 5082 (PO 12-01) — a bare «#number» of an agent's words is lifted into the story's link whenever the room's PROJECT has a story with that number, even when the same number is ALSO a linked pull request's number in the org's ledger (the story 3652 rule② used to
switch the lifting off for them: on dev the linked PRs already carry 5064 · 5074 · 5077 … so no room lifted a story number of the 5000s). What keeps a pull request's number from being read as a story stays in force and is pinned here with the SAME ledger shape:
the words of a pull request before the number · `owner/repo#N` · a repo's name before «#N» · a GitHub address in the same words. A number that only the ledger has (no story of that number in the project) stays as written. Each test goes red on the old rule.
Real DB (the promoter's own lookups)."""
from __future__ import annotations

import pytest

from tests.test_2629_bare_story_ref_promotion import (  # noqa: F401 — fixtures (autouse ones apply here too) and the seeds
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _seed_org_project,
    _seed_pr_link,
    _seed_story,
    _session_factory,
    anyio_backend,
)

pytestmark = [pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"), pytest.mark.anyio]

# the dev shape (12-01): a story and a linked pull request carry the SAME number
NUMBER = 5074


async def _world(s):
    org, project = await _seed_org_project(s)
    story = await _seed_story(s, org.id, project.id, number=NUMBER, title="이벤트 카드 모양 빌더")
    other = await _seed_story(s, org.id, project.id, number=1, title="그 PR이 이어진 장")
    await _seed_pr_link(s, org.id, other.id, repo_full_name="moonklabs/sprintable", pr_number=NUMBER)
    return org, project, story


async def _lift(s, org, project, content):
    from app.services.story_ref_promoter import promote_bare_story_refs

    return await promote_bare_story_refs(s, org_id=org.id, project_id=project.id, content=content)


async def test_a_number_that_is_both_a_story_of_the_project_and_a_linked_pr_is_lifted_to_the_story():
    from app.services.reference_token import build_reference_token

    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, story = await _world(s)
            result, ids = await _lift(s, org, project, f"남은 둘: 1. 카드 빌더 #{NUMBER} 마무리 2. 다음 장")
            assert build_reference_token("story", story.id, f"#{NUMBER} 이벤트 카드 모양 빌더") in result  # (the original «#N» stays in front of the title — rule③)
            assert ids == {story.id}
    finally:
        await engine.dispose()


async def test_a_number_only_the_ledger_has_stays_as_written():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, _story = await _world(s)
            content = "그 번호는 #9999 였던"  # (no pull-request word: only «no story of that number in the project» keeps it as written)
            other = await _seed_story(s, org.id, project.id, number=2, title="또 다른 장")
            await _seed_pr_link(s, org.id, other.id, repo_full_name="moonklabs/sprintable", pr_number=9999)  # (a linked PR 9999, and NO story 9999 in the project)
            result, ids = await _lift(s, org, project, content)
            assert result == content and ids == set()
    finally:
        await engine.dispose()


@pytest.mark.parametrize("words", [
    "PR #{n} 병합됐는",
    "pull request #{n} 확인",
    "PR 번호 #{n} 확인",
    "merge request #{n} 확인",
    "PRs #{n} and #9999 병합됐는",
    "#{n} (PR) 병합됐는",
    "#{n}(pull request) 병합됐는",
])
async def test_the_words_of_a_pull_request_before_the_number_keep_it_from_being_read_as_the_story(words):
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, story = await _world(s)
            content = words.format(n=NUMBER)
            result, ids = await _lift(s, org, project, content)
            assert result == content and ids == set() and story.id not in ids
    finally:
        await engine.dispose()


async def test_owner_repo_hash_and_a_repos_name_before_the_number_are_not_the_story():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, story = await _world(s)
            for content in (f"randomorg/randomrepo#{NUMBER} 확인", f"moonklabs/sprintable#{NUMBER} 확인 바라는"):
                result, ids = await _lift(s, org, project, content)
                assert story.id not in ids, content  # (the ledger may turn «moonklabs/sprintable#N» into the PR's linked story — never into THIS story of the same number)
            # the repo's NAME before «#N» (the 3652 incident's own shape): lifted to the story the PR is LINKED to, never to the story that merely has the same number
            result, ids = await _lift(s, org, project, f"sprintable #{NUMBER} 확인 바라는")
            assert story.id not in ids
    finally:
        await engine.dispose()


async def test_a_github_address_in_the_same_words_says_the_number_is_a_pull_request():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, story = await _world(s)
            content = f"https://github.com/moonklabs/sprintable/pull/{NUMBER} 머지됐는. #{NUMBER} 관련 후속 확인 바라는"
            result, ids = await _lift(s, org, project, content)
            assert story.id not in ids and f"entity:story:{story.id}" not in result  # (the address stays; the later bare number is what the same message called a pull request)
    finally:
        await engine.dispose()
