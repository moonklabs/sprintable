"""story 5216 (S4b) — an override of `get_current_user` / `get_verified_org_id_no_project_gate` also covers its gateway twin (tests/conftest.py), so the ~400 tests that say «this request is this person» keep meaning it for the routes that took the twin."""
from fastapi import FastAPI

from app.dependencies.auth import (
    get_current_user,
    get_current_user_or_gateway,
    get_verified_org_id_no_project_gate,
    get_verified_org_id_no_project_gate_or_gateway,
)


def _fake():
    return "fake"


def test_the_override_of_an_original_sets_and_takes_away_its_twin():
    app = FastAPI()
    app.dependency_overrides[get_current_user] = _fake
    app.dependency_overrides[get_verified_org_id_no_project_gate] = _fake
    assert app.dependency_overrides[get_current_user_or_gateway] is _fake
    assert app.dependency_overrides[get_verified_org_id_no_project_gate_or_gateway] is _fake
    del app.dependency_overrides[get_current_user]
    app.dependency_overrides.pop(get_verified_org_id_no_project_gate)
    assert get_current_user_or_gateway not in app.dependency_overrides
    assert get_verified_org_id_no_project_gate_or_gateway not in app.dependency_overrides


def test_a_twin_alone_and_an_unrelated_key_are_left_as_they_are():
    app = FastAPI()
    app.dependency_overrides[get_current_user_or_gateway] = _fake
    assert get_current_user not in app.dependency_overrides
    app.dependency_overrides[_fake] = _fake
    assert set(app.dependency_overrides) == {get_current_user_or_gateway, _fake}
    app.dependency_overrides.update({get_current_user: _fake})
    assert app.dependency_overrides[get_current_user_or_gateway] is _fake
