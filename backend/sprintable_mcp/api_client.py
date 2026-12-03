"""SprintableClient — httpx 기반 PM API HTTP 클라이언트."""
from __future__ import annotations

import contextvars
import logging
import re
import time
from typing import Any

import httpx

logger = logging.getLogger(__name__)

# 85429ee0: per-call 프로젝트 override(org-agent 멀티프로젝트 grant). server._flat 가 tool-call 스코프로
# set/reset. 설정 시 client.project_id(쿼리/바디) + X-Project-Id 헤더에 반영. 미설정 시 키 default(무회귀).
_project_override: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "mcp_project_override", default=None
)


def set_project_override(project_id: str | None):
    """per-call 프로젝트 override 설정 — 반환 token 으로 reset(server _flat wrapper 가 tool 호출 스코프로 사용)."""
    return _project_override.set(project_id or None)


def reset_project_override(token) -> None:
    _project_override.reset(token)


# story #3722(Trust·PR2) — MCP=이름표만. call_tool 훅(server.py _flat wrapper)이 도구 호출
# 스코프로 set/reset(_project_override와 동형 패턴) → request()가 X-Sprintable-Tool 헤더로
# 실어 BE 미들웨어(tool_call_recording.py)가 기록 행의 tool 컬럼을 채운다. 미설정(REST 직접
# 호출·구버전 클라이언트)이면 헤더 미전송 — BE는 tool=None으로 정직하게 기록(무회귀).
_tool_name_override: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "mcp_tool_name_override", default=None
)


def set_tool_name_override(tool_name: str | None):
    return _tool_name_override.set(tool_name or None)


def reset_tool_name_override(token) -> None:
    _tool_name_override.reset(token)


# E-MCP-HTTP S1: per-request API 키 override(http 모드 멀티테넌트). http 미들웨어가 요청경계서
# Authorization: Bearer <key> 를 set → request() 가 그 키로 백엔드 호출. 미설정(stdio)이면 env
# 단일키(self._api_key) 사용(무회귀). contextvar 라 async 동시요청별 격리.
_api_key_override: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "mcp_api_key_override", default=None
)


def set_api_key_override(api_key: str | None):
    """per-request API 키 override 설정 — 반환 token 으로 reset(http 미들웨어가 요청 스코프로 사용)."""
    return _api_key_override.set(api_key or None)


def reset_api_key_override(token) -> None:
    _api_key_override.reset(token)


# E-MCP-HTTP ee2f4e58: per-key 해소 컨텍스트 캐시(http 멀티테넌트). 키 → {member_id,org_id,project_id}.
# http 미들웨어가 요청경계서 ensure_auth_context(key) 로 1회 해소·캐시 → 명시 project_id 없는 툴도 그 키의
# default 로 해소(stdio startup resolve_auth_context 와 parity). 싱글톤 self._* 에 쓰지 않아 테넌트 격리(무블리드).
_auth_ctx_cache: dict[str, dict[str, str]] = {}
# story 4849 — a key found revoked is dropped from the cache, and every key check of that key that is STILL IN FLIGHT is marked, so a check that found the key good before it was revoked
# cannot put the entry back when it finishes. Only checks in flight are held (removed when each ends), so nothing grows with the number of keys seen.
_inflight_checks: dict[str, set[object]] = {}
_invalidated_checks: set[object] = set()
# story 4849 — when each cached key was last CHECKED with the server, and how long that check is trusted. A key that passed once and was revoked afterwards is refused on the first request
# after this window (not at the next restart); inside the window the cached context is served without asking the backend, as before.
_auth_checked_at: dict[str, float] = {}
AUTH_RECHECK_SECONDS = 60.0
# story 4851 (the 4849 review) — an ordinary call that answers 401 re-asks the server about the key (see `_raise_if_key_revoked`); that is capped to ONE question per key per window, and the
# answer is remembered for the window: (asked at, «the server no longer knows this key»). Without the cap every 401 of a busy key would cost an extra /auth/me.
_recheck_after_401: dict[str, tuple[float, bool]] = {}
_RECHECK_MEMO_MAX = 256


def _remember_recheck(key: str, at: float, revoked: bool) -> None:
    """the ONLY writer of `_recheck_after_401`: expired entries go on every write, and when it is full of fresh ones the oldest goes — so the bound holds however many checks are in flight
    (a check that was started, got evicted meanwhile and now writes its verdict simply makes room again; an evicted key is just asked again)."""
    for stale in [k for k, (when, _) in _recheck_after_401.items() if at - when >= AUTH_RECHECK_SECONDS]:
        del _recheck_after_401[stale]
    _recheck_after_401.pop(key, None)
    while len(_recheck_after_401) >= _RECHECK_MEMO_MAX:
        del _recheck_after_401[next(iter(_recheck_after_401))]
    _recheck_after_401[key] = (at, revoked)


def set_cached_default_project(key: str, project_id: str) -> None:
    """story 4849 — what `set_default_project` does to the cache of one key: the cached default changes, and every check of that key still in flight (it read the OLD default
    from the server) is marked so that it cannot put the old default back when it ends."""
    ctx = _auth_ctx_cache.get(key)
    if ctx is not None:
        ctx["project_id"] = project_id
        ctx["is_project_ambiguous"] = False
    _invalidated_checks.update(_inflight_checks.get(key, ()))


def _forget_key(key: str) -> None:
    _auth_ctx_cache.pop(key, None)
    _auth_checked_at.pop(key, None)
    _invalidated_checks.update(_inflight_checks.get(key, ()))

# 백엔드 에러 본문을 MCP 에러 문자열에 노출할 때, 비정상적으로 큰 body가
# 에이전트 컨텍스트를 잠식하지 않도록 자르는 상한.
_ERROR_BODY_MAX = 1500


# story #3933 — `{CODE}: 사람이 읽는 문장` 관례는 이 코드베이스가 이미 어디서나 쓴다
# (_extract_error_message 자신의 출력·아래 tests/*의 합성 fixture 전부 이 모양). code는
# 대문자+숫자+밑줄만(소문자 섞인 "mentioned_ids: invalid UUID" 같은 필드명류 메시지를
# code로 오인하지 않게) — 첫 콜론만 자른다(message 안에 콜론이 더 있어도 안전, maxsplit
# 없이 정규식 자체가 non-greedy 앞부분만 code로 잡음).
_CODE_PREFIX_RE = re.compile(r"^([A-Z][A-Z0-9_]*): (.*)$", re.DOTALL)


def _split_code_message(message: str) -> tuple[str | None, str]:
    m = _CODE_PREFIX_RE.match(message)
    if m:
        return m.group(1), m.group(2)
    return None, message


class SprintableApiError(Exception):
    """story #3933 — `.code`/`.message`/`.detail`을 붙여 `response.py::err()`가 구조화된
    응답을 조립할 수 있게 한다. 생성자 시그니처(status, message, body)는 그대로 — 기존
    호출부·테스트 fixture(`SprintableApiError(404, "NOT_FOUND: ...")`류)가 전부 이 2·3-인자
    형이라 바꾸면 그 전부를 고쳐야 한다(불필요한 파급).

    페드루 PO CHANGES①(PR#4357 리뷰) — `code`는 키워드 인자로 «명시 전달»이 정본이다
    (`request()`가 이미 `_extract_error_code(body)`로 code를 따로 알고 있는 자리 —
    `_extract_error_message`가 만든 `f"{code}: {message}"` 문자열을 다시 정규식으로
    쪼개 되파싱하는 건 문자열 왕복에 기대는 불필요한 간접이었다). code를 안 주면(기존
    호출부·테스트 fixture 하위호환) message 앞부분에서 파생하는 폴백으로만 동작한다."""

    def __init__(self, status: int, message: str, body: Any = None, code: str | None = None) -> None:
        super().__init__(message)  # str(exc)는 항상 원본 `message`(보통 "{code}: msg" 합본) 그대로 — 하위호환.
        self.status = status
        self.body = body
        _derived_code, stripped_message = _split_code_message(message)
        self.code = code or _derived_code
        self.message = stripped_message
        self.detail = body


# story 4849 — what a person reads when the API key cannot be checked. Two different truths, two different lines:
#  · the server said the key is not one it knows (401 / 403): wrong, mistyped or revoked — the person needs a NEW key, and a wrong key and a revoked key read the same
#    (the server must not say which keys ever existed);
#  · the server could not be asked (5xx, timeout, no connection): the key may be fine — the person must NOT be told to make a new one.
# The key itself is never part of a line, a log message or an exception text.
INVALID_KEY_LINE = (
    "The API key is wrong or has been revoked. Get a new key in Sprintable: Agents → Recruit. "
    "/ API 키가 틀렸거나 지워졌습니다. Sprintable의 Agents → Recruit에서 새 키를 받으세요."
)
# story 4858 — the same sentence for the places that can carry only plain ASCII: the `error_description` of the 401's `WWW-Authenticate` header (RFC 6750 §3). Codex prints that header whole
# on its one error line and shows nothing of the body, so this is the only place its user can read why the key was turned away. Derived from INVALID_KEY_LINE (one sentence, one source):
# the English half, with the arrow written as «>» (a header value is ASCII; and it must not hold a double quote or a backslash).
INVALID_KEY_HEADER_DESCRIPTION = INVALID_KEY_LINE.split(" / ")[0].replace("→", ">")
UNREACHABLE_LINE = (
    "The Sprintable server could not be reached to check the API key (it may be down for a moment) — the key is not at fault; try again shortly. "
    "/ 키를 확인하려고 Sprintable 서버에 닿지 못했습니다(잠깐 아플 수 있음) — 키 탓이 아니니 잠시 뒤 다시 해 보세요."
)


class InvalidApiKey(SprintableApiError):
    """The server does not know this key (401 / 403 on the key check)."""

    def __init__(self, status: int = 401) -> None:
        super().__init__(status, INVALID_KEY_LINE, None, code="INVALID_API_KEY")


class ServerUnreachable(SprintableApiError):
    """The key could not be checked because the server could not be asked (5xx, timeout, connection)."""

    def __init__(self, status: int = 503) -> None:
        super().__init__(status, UNREACHABLE_LINE, None, code="SERVER_UNREACHABLE")


def _format_validation_errors(detail: list) -> str | None:
    """FastAPI 422 RequestValidationError 배열 → 'field: msg' 요약.

    detail 항목 shape: {"loc": ["body", "metric_definition", "source"], "msg": "...", "type": "..."}.
    loc의 선행 "body"/"query"/"path" 토큰은 노이즈라 제거하고 남은 경로를 '.'로 잇는다.
    """
    parts: list[str] = []
    for item in detail:
        if not isinstance(item, dict):
            parts.append(str(item))
            continue
        loc = item.get("loc") or []
        trimmed = [str(p) for p in loc if p not in ("body", "query", "path")]
        field = ".".join(trimmed) if trimmed else "(request)"
        msg = item.get("msg") or item.get("type") or "invalid"
        parts.append(f"{field}: {msg}")
    return "; ".join(parts) if parts else None


def _extract_error_code(body: Any) -> str | None:
    """story #3933 CHANGES①(PR#4357) — `_extract_error_message`와 정확히 같은 우선순위로
    code «만» 뽑는다(문자열로 합친 뒤 되파싱하지 않고, raise 시점에 명시 전달하기 위함).
    shape 3(422 배열)·4(평문)·5(비-JSON)는 code 개념이 없어 None."""
    if not isinstance(body, dict):
        return None
    env = body.get("error")
    if isinstance(env, dict):
        code = env.get("code")
        if code:
            return str(code)
    detail = body.get("detail")
    if isinstance(detail, dict):
        code = detail.get("code")
        if code:
            return str(code)
    return None


def _extract_error_message(status: int, body: Any) -> str:
    """백엔드 4xx/5xx 응답 본문에서 사람이 읽을 수 있는 사유를 추출한다.

    지원 shape (우선순위 순):
      1. {"error": {"code", "message", ...}}  — 앱 표준 엔벨로프(main.py http_exception_handler)
      2. {"detail": {"code", "message"}}      — dict detail HTTPException(엔벨로프 전 raw, 방어적)
      3. {"detail": [ {loc, msg, type}, ... ]} — FastAPI 422 pydantic 검증 배열
      4. {"detail": "...문자열..."}            — 평문 detail
      5. JSON이 아니거나 미지의 shape         — 본문 텍스트를 잘라서 그대로 노출

    이전 구현은 1만 보고 2~5를 버려(특히 422 검증 배열) 'Sprintable API 422'로 삼켜버렸다.
    """
    # 5: JSON 파싱 실패 → 원문 텍스트(잘림)로 폴백.
    if isinstance(body, str):
        text = body.strip()
        if not text:
            return f"Sprintable API {status}"
        if len(text) > _ERROR_BODY_MAX:
            text = text[:_ERROR_BODY_MAX] + "…(truncated)"
        return f"Sprintable API {status}: {text}"

    if isinstance(body, dict):
        # 1: 표준 {error: {code, message}} 엔벨로프.
        env = body.get("error")
        if isinstance(env, dict):
            code = env.get("code")
            message = env.get("message") or ""
            if code and message:
                return f"{code}: {message}"
            if message:
                return str(message)
            if code:
                return str(code)
        elif isinstance(env, str) and env:
            return env

        detail = body.get("detail")
        # 2: dict detail({code, message}) — 엔벨로프 미적용 raw HTTPException 방어.
        if isinstance(detail, dict):
            code = detail.get("code")
            message = detail.get("message") or ""
            if code and message:
                return f"{code}: {message}"
            if message:
                return str(message)
        # 3: 422 검증 배열.
        if isinstance(detail, list):
            summary = _format_validation_errors(detail)
            if summary:
                return f"Sprintable API {status} validation: {summary}"
        # 4: 평문 detail.
        if isinstance(detail, str) and detail.strip():
            return f"Sprintable API {status}: {detail.strip()}"

    # 미지의 shape — 직렬화해서 잘라 노출(완전 삼킴 방지).
    try:
        import json as _json

        text = _json.dumps(body, ensure_ascii=False)
        if len(text) > _ERROR_BODY_MAX:
            text = text[:_ERROR_BODY_MAX] + "…(truncated)"
        return f"Sprintable API {status}: {text}"
    except Exception:
        return f"Sprintable API {status}"


class UnsafeRequestPath(ValueError):
    """story #4430 — a request path refused before any HTTP (see SprintableClient._reject_unsafe_path)."""

    def __init__(self, path: str) -> None:
        super().__init__(f"unsafe_request_path: refused a path with an empty, «.» or «..» segment: {path!r}")


class SprintableClient:
    """Sprintable PM API 싱글톤 클라이언트.

    사용 순서:
      1. client.configure(api_url, api_key)
      2. await client.resolve_auth_context()   ← 부팅 시 1회
      3. await client.get/post/put/patch/delete(...)
    """

    def __init__(self) -> None:
        self._base_url: str = ""
        self._api_key: str = ""
        self._member_id: str = ""
        self._org_id: str = ""
        self._project_id: str = ""
        # E-MCP-OPT(story ff6cb90d): auth/me의 근본 판정(resolved_default_project_id 계열) 미러 —
        # self._project_id 는 그 판정의 project_id(단일/명시 default)를 그대로 담고(ambiguous면 빈
        # 문자열), 아래 두 필드는 ambiguous일 때 require_project_id()가 가이드 메시지를 만드는 재료.
        self._project_id_ambiguous: bool = False
        self._accessible_project_ids: list[str] = []
        # story 4849 — True once the key check of the stdio key has ANSWERED (even with no project at all); «never checked» is a different state from «checked: several / no projects»
        self._auth_resolved: bool = False

    def configure(self, api_url: str, api_key: str) -> None:
        if not api_url:
            raise ValueError("api_url is required")
        if not api_key:
            raise ValueError("api_key is required")
        self._base_url = api_url.rstrip("/")
        self._api_key = api_key

    # story 5095 (B): does the server we talk to take an AGENT's send with a `client_nonce` and answer a repeat with the message it already made? Learned from /auth/me (the field `agent_send_nonce`); False until it is read and for any
    # server that does not say it (an older one) — the send then makes no token and sends again never (a second send there would be a second message).
    _server_agent_send_nonce: bool = False

    @property
    def agent_send_nonce(self) -> bool:
        return self._server_agent_send_nonce

    async def _auth_me(self) -> Any:
        """The key check. 401 / 403 → InvalidApiKey; 5xx, a timeout or no connection → ServerUnreachable; any other failure is left as it was."""
        try:
            return await self.get("/api/v2/auth/me")
        except SprintableApiError as exc:
            if exc.status in (401, 403):
                raise InvalidApiKey(exc.status) from None
            if exc.status >= 500:
                raise ServerUnreachable(exc.status) from None
            raise
        except httpx.TransportError:
            raise ServerUnreachable() from None

    async def _raise_if_key_revoked(self, key: str) -> None:
        now = time.monotonic()
        memo = _recheck_after_401.get(key)
        if memo is not None and now - memo[0] < AUTH_RECHECK_SECONDS:
            if memo[1]:
                raise InvalidApiKey()   # asked a moment ago and the server did not know the key: the same answer, without asking again
            return                      # asked a moment ago and the server still knows it: this 401 is about something else, the original error stands
        _remember_recheck(key, now, False)   # marks «asked just now» before the await, so concurrent 401s of this key do not each ask
        answered = False
        try:
            await self.get("/api/v2/auth/me")
            answered = True
        except SprintableApiError as exc:
            if exc.status in (401, 403):
                _remember_recheck(key, now, True)
                _forget_key(key)
                raise InvalidApiKey(exc.status) from None
            # any other answer of the server (500, 503, 429, 404 …) says nothing about the key: the original error stands
        except Exception:  # noqa: BLE001 — transport trouble, an unreadable answer, anything: cannot tell, so the original error stands
            pass
        if not answered and _recheck_after_401.get(key) == (now, False):
            # the question did not get a «the key is fine» answer (anything but a 401 / 403 verdict or a good answer): the mark made before the await is taken back (only OUR mark;
            # a newer verdict stays) — otherwise a revoked key whose re-check ended in a server error or was lost in transit would not be asked about again for a whole window,
            # and its line would come 60 seconds late
            del _recheck_after_401[key]

    async def resolve_auth_context(self) -> dict[str, str]:
        """GET /api/v2/auth/me → org_id/project_id/member_id 캐시(stdio 부팅 시 1회).

        E-MCP-OPT(story ff6cb90d §1): project_id 는 이제 근본 판정 필드
        (resolved_default_project_id)에서 채운다 — 단일 접근가능 프로젝트 또는 명시
        default_project_id 일 때만 값이 있고, 멀티프로젝트+미설정(ambiguous)이면 빈 문자열(추측
        0). require_project_id() 가 이 ambiguous 상태를 감지해 가이드 에러를 낸다."""
        data = await self._auth_me()
        self._auth_resolved = True
        self._server_agent_send_nonce = data.get("agent_send_nonce") is True  # story 5095 (B): what the SERVER says it does — only an explicit true counts
        self._member_id = data.get("member_id") or ""
        self._org_id = data.get("org_id") or ""
        self._project_id = data.get("resolved_default_project_id") or ""
        self._project_id_ambiguous = bool(data.get("is_project_ambiguous"))
        self._accessible_project_ids = data.get("accessible_project_ids") or []
        logger.info(
            "auth context resolved member_id=%s org_id=%s project_id=%s ambiguous=%s",
            self._member_id, self._org_id, self._project_id, self._project_id_ambiguous,
        )
        return {
            "member_id": self._member_id,
            "org_id": self._org_id,
            "project_id": self._project_id,
        }

    async def ensure_auth_context(self, api_key: str) -> dict[str, str]:
        """E-MCP-HTTP ee2f4e58: per-request bearer 키의 default 컨텍스트(member/org/project)를 키별
        1회 해소·캐시. http 미들웨어가 요청경계서 호출 → 명시 project_id 없는 툴 호출도 그 키의 default 로
        해소(stdio resolve_auth_context 와 parity·422 제거). 싱글톤 self._* 는 건드리지 않아 테넌트 격리.

        멀티프로젝트 키: /api/v2/auth/me 가 주는 server-canonical **근본 판정**(resolved_default_
        project_id, ff6cb90d §1)을 그대로 사용(클라 임의선택 0). ambiguous 면 project_id 빈 채로
        둬 호출자가 명시하게 한다(require_project_id() 가 이 상태를 감지해 가이드 에러).

        캐시된 컨텍스트는 AUTH_RECHECK_SECONDS(60초) 동안만 «확인된 것»으로 믿는다(story 4849 — 한 번 통과한 키가
        그 뒤 지워졌을 때 재기동까지 계속 통과하던 틈). 창 안에서는 백엔드를 안 묻는다(기존과 같음). 창이 지난 뒤
        첫 요청이 다시 /auth/me 를 묻는다: 서버가 키를 모르면 InvalidApiKey, 서버가 아플 뿐이면(5xx·시간 넘김)
        이미 통과한 키를 쫓아내지 않고 캐시된 값을 그대로 쓴다. set_default_project 툴은 성공 시 이 캐시를 직접 갱신한다.
        """
        if not api_key:
            return {}
        cached = _auth_ctx_cache.get(api_key)
        if cached is not None and (time.monotonic() - _auth_checked_at.get(api_key, 0.0)) < AUTH_RECHECK_SECONDS:
            return cached
        token = object()
        _inflight_checks.setdefault(api_key, set()).add(token)
        try:
            try:
                data = await self._auth_me()
            except InvalidApiKey:
                _forget_key(api_key)   # marks the checks of this key still in flight too: a slower one that succeeds later is not cached
                raise
            except ServerUnreachable:
                if cached is not None:
                    # the server is ill, not the key: a key that already passed is not turned away for it, and it is asked again in a few seconds, not on every request
                    _auth_checked_at[api_key] = time.monotonic() - AUTH_RECHECK_SECONDS + 5.0
                    return cached
                raise
            self._server_agent_send_nonce = data.get("agent_send_nonce") is True  # story 5095 (B): a server-wide fact, read from any key's check
            ctx = {
                "member_id": data.get("member_id") or "",
                "org_id": data.get("org_id") or "",
                "project_id": data.get("resolved_default_project_id") or "",
                "is_project_ambiguous": bool(data.get("is_project_ambiguous")),
                "accessible_project_ids": data.get("accessible_project_ids") or [],
            }
            if token not in _invalidated_checks:   # not put back if the key was found revoked while this check was in flight
                _auth_ctx_cache[api_key] = ctx
                _auth_checked_at[api_key] = time.monotonic()
            return ctx
        finally:
            _invalidated_checks.discard(token)
            running = _inflight_checks.get(api_key)
            if running is not None:
                running.discard(token)
                if not running:
                    del _inflight_checks[api_key]

    def _effective_ctx(self) -> dict[str, str]:
        """현 요청의 effective 키(per-request override ∨ env 단일키)에 해소된 컨텍스트.

        stdio: override 미설정이라 env 키 기준이고 캐시는 비어 있어 {} → 프로퍼티는 self._* 로 폴백(무회귀).
        http: 미들웨어가 그 요청 키로 ensure_auth_context 해둬 default 컨텍스트를 돌려준다.
        """
        key = _api_key_override.get() or self._api_key
        return _auth_ctx_cache.get(key, {})

    @property
    def member_id(self) -> str:
        # stdio env-key 해소값 우선 → 없으면(http) per-key 해소 캐시.
        if _api_key_override.get():   # story 4851 — a request with its own key (HTTP): that key's context only, never the process-wide value
            return self._effective_ctx().get("member_id", "")
        return self._member_id or self._effective_ctx().get("member_id", "")

    @property
    def org_id(self) -> str:
        if _api_key_override.get():
            return self._effective_ctx().get("org_id", "")
        return self._org_id or self._effective_ctx().get("org_id", "")

    @property
    def project_id(self) -> str:
        # per-call override(85429ee0) 우선. override=None(=미설정·arg 부재)은 falsy 라 skip →
        # stdio env-key default → http per-key 해소 default(ee2f4e58). 이 fall-through 가 422 제거 핵심.
        explicit = _project_override.get()
        if explicit:
            return explicit
        if _api_key_override.get():
            # story 4851 — an HTTP process serves many keys, so the process-wide value (`_project_id`, written by the stdio startup check) must never answer for one of them:
            # a key answers from its OWN context. Before this, one key's set_default_project turned every other key's no-argument call to that project (403 for keys without
            # access, a write into the wrong project for keys that share it).
            return self._effective_ctx().get("project_id", "")
        return self._project_id or self._effective_ctx().get("project_id", "")

    def require_project_id(self) -> str:
        """E-MCP-OPT(story ff6cb90d §1) — **무인자 콜 + 기본값 미설정 = 명시 에러**가 실제로 나가는
        지점. project_id 가 필요한 대다수 툴은 이 메서드를 쓴다(org-level 이 의도인 chat/일부
        standup 툴만 project_id 프로퍼티를 직접 써 무회귀). override/single-project/명시 default
        중 하나로 해소되면 그 값을 반환·전부 없으면(ambiguous) 접근 가능 프로젝트 목록을 담아
        SprintableApiError 를 던진다 — 툴 함수의 기존 try/except 가 그대로 잡아 err() 로 노출."""
        pid = self.project_id
        if pid:
            return pid
        ctx = self._effective_ctx()
        per_key = bool(_api_key_override.get())   # story 4851 — HTTP: this key's context only, the process-wide fields belong to the one key of a stdio process
        accessible = ctx.get("accessible_project_ids") or ([] if per_key else self._accessible_project_ids)
        if not ctx and (per_key or not self._auth_resolved) and not accessible and (per_key or not self._project_id_ambiguous):
            # story 4849 — nothing was resolved for this key (the check failed, or never ran): that is NOT «several projects» — before this, a key the server did not know was told
            # «this key can reach several projects», a false guide.
            raise SprintableApiError(
                503,
                "이 키의 프로젝트를 아직 확인하지 못했습니다. 잠시 뒤 다시 해 보세요. / The projects of this key could not be looked up yet; try again shortly.",
                code="KEY_NOT_CHECKED",
            )
        raise SprintableApiError(
            400,
            "여러 프로젝트에 접근 가능한 키입니다. project_id를 지정하거나 "
            "sprintable_set_default_project로 기본 프로젝트를 설정하세요.",
            body={"accessible_project_ids": accessible},
        )

    @staticmethod
    def _reject_unsafe_path(path: str) -> None:
        """story #4430 (Qadir 4853 ②) — a path that would mean something else once normalized never leaves this client.

        Tools build paths from agent-supplied strings (`f"/api/v2/user-blocks/{member_id}"`); `../visual-artifacts/<id>` there
        is normalized by the HTTP stack into another endpoint, called with the agent's key — and past gates that judged the
        *tool* (e.g. «not destructive»). The class is closed here, before any request: a segment that is empty, `.` or `..`, or
        that decodes to one of those or to a separator, is refused. The query string is not a path and is not checked."""
        from urllib.parse import unquote

        route = path.split("?", 1)[0]
        if not route.startswith("/"):
            raise UnsafeRequestPath(path)
        for segment in route.split("/")[1:]:
            decoded = unquote(segment)
            if segment == "" or decoded in (".", "..") or "/" in decoded or "\\" in decoded:
                raise UnsafeRequestPath(path)

    async def request(
        self,
        method: str,
        path: str,
        *,
        json: dict | None = None,
        params: dict | None = None,
        unwrap: bool = True,
        return_headers: bool = False,
    ) -> Any:
        self._reject_unsafe_path(path)
        url = f"{self._base_url}{path}"
        # E-MCP-HTTP S1: effective 키 = per-request override(http 멀티테넌트) ∨ env 단일키(stdio·무회귀).
        _key = _api_key_override.get() or self._api_key
        from .config import settings as _mcp_settings

        headers = {
            "Authorization": f"Bearer {_key}",
            "x-agent-api-key": _key,
            "Content-Type": "application/json",
            # E-MCP-OPT S5(#5): BE 가 첫인증 등 텔레메트리에서 실 transport 를 알 수 있도록 자기신고
            # (BE 는 이 값을 신뢰만 하고 인가에 쓰지 않음 — 순수 관측용, per-request bearer/scope 가 실
            # SSOT). 미설정 시 BE 는 fallback "stdio"(레거시 무회귀).
            "X-MCP-Transport": (_mcp_settings.mcp_transport or "stdio").strip().lower(),
        }
        # 85429ee0: per-call override 시 X-Project-Id 헤더 전송 — 백엔드 get_verified_org_id 가
        # has_project_access 로 멤버십 검증 후 그 프로젝트로 컨텍스트 전환(mutation 라우트). 미설정 시
        # 헤더 미전송(키 default·무회귀).
        _override = _project_override.get()
        if _override:
            headers["X-Project-Id"] = _override

        # story #3722(Trust·PR2) — X-Sprintable-Tool(call_tool 훅 ContextVar, _project_override와
        # 동형) + X-Sprintable-Run-Id(런타임이 프로세스 env로 주입 — fleet wake 페이로드→env 관례,
        # per-call override 불요). 둘 다 미설정이면 헤더 미전송(BE는 tool=None·run_id 미귀속으로
        # 정직하게 기록 — 무회귀).
        _tool = _tool_name_override.get()
        if _tool:
            headers["X-Sprintable-Tool"] = _tool
        if _mcp_settings.sprintable_run_id:
            headers["X-Sprintable-Run-Id"] = _mcp_settings.sprintable_run_id

        # POST/PUT/PATCH body에 context 필드 자동 주입. ee2f4e58: 프로퍼티 경유로 읽어 http per-key
        # 해소 default 까지 반영(stdio 는 self._* 우선이라 무회귀).
        if method.upper() in ("POST", "PUT", "PATCH") and json is not None:
            if not json.get("project_id") and self.project_id:
                json = {**json, "project_id": self.project_id}
            if not json.get("org_id") and self.org_id:
                json = {**json, "org_id": self.org_id}
            if not json.get("created_by") and self.member_id:
                json = {**json, "created_by": self.member_id}

        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.request(method, url, json=json, params=params, headers=headers)

        if not resp.is_success:
            body: Any = None
            try:
                body = resp.json()
            except Exception:
                # 비-JSON 본문(HTML 502, 평문 등)도 삼키지 않고 노출.
                try:
                    body = resp.text
                except Exception:
                    body = None
            if resp.status_code == 401 and path.split("?", 1)[0] != "/api/v2/auth/me":
                # story 4849 — a 401 is not always about the key (a connector's upstream token answers 401 too). Ask the server whether it still knows THIS key: only if it
                # says no is this the revoked-after-cached case (same line as at connection time; the cached default is dropped so the next connection is checked again).
                # Otherwise the original error stands, untouched.
                await self._raise_if_key_revoked(_key)
            message = _extract_error_message(resp.status_code, body)
            raise SprintableApiError(resp.status_code, message, body, code=_extract_error_code(body))

        # story #4430 (Qadir 4853 ①) — a success with no body (204, or an empty 200) is None, not a JSON error: DELETE routes
        # answer 204, and parsing that raised after the change had already been made — the tool reported «error» for a done
        # removal. Every tool that calls a 204 route shared this hole.
        if resp.status_code == 204 or not resp.content:
            data = None
            return (data, resp.headers) if return_headers else data
        data = resp.json()
        # ⛔story #2294 ③ 후속(오르테가 라이브 실측, 2026-07-29): {data: T, ...sibling} 래핑을
        # 무조건 data만 남기고 sibling(예: references·command_gate)을 통째로 버렸다 — 그 결과
        # #2294가 만든 references{stored,dropped} 사이드밴드가 MCP 호출부에는 «한 번도» 안
        # 닿고 있었다(CI green·배포 SHA 일치인데도 사용자에게 안 보였던 정확한 원인). 그리고
        # 같은 이유로 이 함수를 공유하는 **command_gate도 처음부터 MCP 경로에서 안 보였다**
        # (이번에 같이 드러난 기존 버그 — 별도로 새로 만든 게 아니다). unwrap=False를 넘기면
        # 언래핑하지 않고 전체를 그대로 반환한다(소수 호출부 — sibling 키가 필요한 곳만 씀).
        if unwrap and isinstance(data, dict) and "data" in data:
            data = data["data"]
        # story #2428: X-Total-Count/X-Next-Cursor(stories.py 계열 — 헤더 기반 페이지네이션,
        # docs.py/notifications.py의 body meta{has_more,next_cursor} 규약과 wire shape가 다름)를
        # 읽으려는 호출부용. httpx.Headers는 대소문자 무관 dict-like — 그대로 넘긴다.
        if return_headers:
            return data, resp.headers
        return data

    async def get(self, path: str, *, params: dict | None = None) -> Any:
        return await self.request("GET", path, params=params)

    async def get_with_headers(self, path: str, *, params: dict | None = None) -> tuple[Any, Any]:
        """story #2428 — X-Total-Count/X-Next-Cursor 헤더로 페이지네이션을 신호하는
        엔드포인트(stories.py 계열)용. `(body, headers)` 튜플 반환 — headers는 httpx.Headers
        (대소문자 무관 접근)."""
        return await self.request("GET", path, params=params, return_headers=True)

    async def get_full(self, path: str, *, params: dict | None = None) -> Any:
        """story #3331 — get()과 동일하되 `{data: T, ...sibling}` 래핑을 풀지 않고 그대로
        반환한다(post_full()의 GET 짝 — sibling 키(total·limit·offset 등 body 기반
        페이지네이션 메타)가 필요한 소수 호출부(list_conversations)용). X-Total-Count 같은
        헤더 기반 페이지네이션은 get_with_headers()가 이미 담당 — 이건 body-embedded 메타
        전용."""
        return await self.request("GET", path, params=params, unwrap=False)

    async def post(self, path: str, *, json: dict | None = None) -> Any:
        return await self.request("POST", path, json=json or {})

    async def post_full(self, path: str, *, json: dict | None = None) -> Any:
        """post()와 동일하되 `{data: T, ...sibling}` 래핑을 풀지 않고 그대로 반환한다 —
        sibling 키(references·command_gate 등)가 필요한 소수 호출부(send_chat_message)용."""
        return await self.request("POST", path, json=json or {}, unwrap=False)

    async def put(self, path: str, *, json: dict | None = None) -> Any:
        return await self.request("PUT", path, json=json or {})

    async def patch(self, path: str, *, json: dict | None = None) -> Any:
        return await self.request("PATCH", path, json=json or {})

    async def delete(self, path: str, *, params: dict | None = None) -> Any:
        return await self.request("DELETE", path, params=params)


client = SprintableClient()


# story #4441 (Qadir 4853 2nd line) — a success with no body is `None` (story #4430). A tool that reads a field or spreads
# the result right away turned that into «Error: UNKNOWN: 'NoneType' …» — a success reported as a failure. These two are
# the one place that says what «no body» means for a result read as a mapping or as a list; any other result comes back
# as the very same object, so a response with a body is unchanged byte for byte.
# (tests/test_4441_mcp_tools_empty_body_guard.py runs every tool on an empty body.)
def as_mapping(result: Any) -> Any:
    """`{}` for a success with no body; otherwise `result` itself."""
    return {} if result is None else result


def as_list(result: Any) -> Any:
    """`[]` for a success with no body; otherwise `result` itself."""
    return [] if result is None else result
