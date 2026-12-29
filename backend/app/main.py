import asyncio
import logging
import os
import re
import sys
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from limits.errors import StorageError
from slowapi.errors import RateLimitExceeded
from sqlalchemy.exc import DBAPIError, PendingRollbackError

from app.core.config import settings
from app.core.db_error_redaction import safe_exception_text
from app.core.logging_config import configure_logging
from app.core.rate_limit import limiter
from app.models.conversation import MessageContentTooLong
from app.services import moved_org

# story #2179(2026-07-24, 오르테가군 판정) 근본수정 — 예전엔 `APP_ENV` 문자열 비교로 JSON
# 로그 여부를 갈랐다("development"가 아니면 JSON). 그런데 JSON 로그가 필요한 진짜 조건은
# "어느 환경인가"가 아니라 "Cloud Logging으로 나가는가" = "Cloud Run/GCE에서 도는가"다 —
# 환경 이름 컨벤션이 갈리면(dev/development·prod/production 등, #2179 조사에서 실제로 이미
# 코드베이스 전역에서 일관성이 깨져 있는 것 확認됨) 그 판정이 조용히 틀어진다(dev Cloud Run이
# APP_ENV 미설정으로 기본값 "development"를 상속해 텍스트 포매터를 타면서, story
# #2176(emit 구간 계측)·P1-S8(RAG 검색 계측)·llm_client(LLM 비용/토큰 계측)의 구조화 필드가
# 전부 조용히 버려지고 있었다 — 메시지 텍스트만 남고 값이 없었음).
#
# `is_really_local`(story #2071→#2152, `app/core/config.py`)이 이미 "이 프로세스가 진짜
# 로컬인가"를 이름이 아니라 실행 위치 신호로 판정한다(K_SERVICE 존재=Cloud Run 확定·
# PYTEST_CURRENT_TEST=테스트·SPRINTABLE_LOCAL_DEV=로컬 docker-compose 명시). 이 신호를
# 뒤집어 json_logs 축으로 재사용하면 환경 이름을 하나도 안 건드리고 dev·prod·GCE·MCP가
# 전부 자동으로 맞는다(GCE도 K_SERVICE가 없지만 SPRINTABLE_LOCAL_DEV가 없어 is_really_local
# =False로 정확히 판정됨 — #2152가 이미 해결). 로컬 개발(README 공식 경로인
# `docker compose up`이 SPRINTABLE_LOCAL_DEV=1을 심음)과 pytest 실행은 그대로 텍스트 로그를
# 받는다(무회귀).
# ⚠️판단 하나 남긴다(오르테가군 지적 — 판정 근거뿐 아니라 무너지는 조건까지) — bare
# `uvicorn` 직접 실행(docker-compose 없이, `SPRINTABLE_LOCAL_DEV` 미설정)은 이 변경으로
# **텍스트→JSON으로 바뀐다.** README 공식 로컬 개발 경로가 아니라는 이유로 의도적으로 이
# 영향권에 남겨뒀다 — 다음에 bare uvicorn을 쓰다 "왜 갑자기 JSON이 찍히지" 하고 헤매면
# `SPRINTABLE_LOCAL_DEV=1`을 직접 설정하거나(docker-compose.yml과 동일 신호) `docker compose
# up`으로 전환할 것. 이 경로까지 텍스트로 지켜야 한다는 요구가 생기면 그건 새 판단이 필요한
# 것이지 이 커밋의 누락이 아니다.
configure_logging(json_logs=not settings.is_really_local)
_logger = logging.getLogger(__name__)


def _wp_pipe_line_on() -> bool:
    """story 5153 — the work-space pipe line (route · registry · guard) is on only when `WP_PIPE_ENABLED` is on AND exactly one worker is certain: the pipe state is one
    process's memory (design v3 §5). More than one worker (or a worker count nobody can read) leaves it off, with one log line."""
    import os

    from app.services.wp_pipe_guard import pipe_line_allowed

    on = pipe_line_allowed(settings.wp_pipe_enabled, sys.argv, os.environ)
    if settings.wp_pipe_enabled and not on:
        logging.getLogger(__name__).warning("wp_pipe_disabled_multiple_workers: WP_PIPE_ENABLED is on but a single worker is not certain — the pipe line stays off")
    return on


@asynccontextmanager
async def lifespan(app: FastAPI):
    from app.core import shutdown as shutdown_module
    from app.core.database import engine, read_engine, worker_engine
    from app.routers.auth_firebase_internal import check_internal_secret_config
    from app.routers.cron import check_cron_secret_config
    from app.routers.verdict_capture import warn_if_webhook_secret_misconfigured
    from app.services.event_broker import check_outbox_dual_publish_config
    from app.services.firebase_verifier import check_mobile_app_check_config
    from app.services.pg_pubsub import check_listen_config, listen_loop
    from app.services.rate_limiter import warn_if_rate_limit_backend_is_memory

    # story c4c72eb1(E-ARCH GCE 이전) PR-A: asyncio.Event는 최초 .wait()/.set() 시점의 실행
    # 루프에 바인딩된다 — 테스트가 TestClient(app)로 lifespan을 여러 번(서로 다른 루프로) 태우는
    # 이 코드베이스 관례(story bea25062 주석 참조) 아래에서 단순 `.clear()`는 이전 루프에 바인딩된
    # 채로 남아 다음 루프에서 RuntimeError를 낸다(뮤테이션 셀프체크로 직접 재현). startup마다
    # 객체 자체를 재생성(shutdown.py의 reset_shutdown_event 참조 — 모듈 속성 접근으로 최신
    # 객체를 읽어야 하므로 아래도 `shutdown_module.shutdown_event`로 접근, 정적 import 금지).
    shutdown_module.reset_shutdown_event()
    from app.core import bounded_gate as _bounded_gate_start

    _bounded_gate_start.reset_all()  # story #4867 — gates are closed (limiting) while the app runs
    warn_if_webhook_secret_misconfigured()  # Bot-M.2 P3: 웹훅 secret misconfig 를 트래픽 前 경고.
    # E-ARCH S1: PG_LISTEN_ENABLED=false인 서비스(api)는 이 검증 자체가 무의미 — LISTEN을 절대
    # 안 켜므로 DB_PGBOUNCER/DATABASE_URL_DIRECT 정합을 강제할 이유가 없다(무해·불필요 fail 방지).
    # #2122 cutover: 크로스-인스턴스 dispatch 백플레인을 단일 결정(pg|redis)해 중복배달 차단. pg_listen_enabled
    # 직접 대신 resolver 로 게이팅 — PG_LISTEN + Redis dispatch 동시 활성이면 redis 우선(+ERROR). 미설정 시
    # 기존 플래그서 파생(무회귀). realtime=redis / api=pg 로 자연 갈림.
    from app.services.event_broker import resolve_backplane as _resolve_backplane
    _backplane = _resolve_backplane(log_conflict=True)  # 충돌 ERROR 는 startup 1회만
    # #2122 정합성 가드(mirror-risk·오르테가 2026-07-22): backplane=redis 인데 consume loop 이 안 도는 조합
    # (dual_publish/consume off 인데 dispatch on)이면 dispatcher 0 = 백플레인은 정해졌는데 **수신자 없는**
    # "조용한 사망"(오늘 #2122 가 정확히 그 모양이었다). dispatch 와 consume 은 독립 env 라 어긋날 수 있어
    # startup 서 감지 → loud ERROR + pg 폴백(strictly-better: redis consume loop 이 어차피 안 뜨니 중복배달
    # 없고, pg 가 뜨면 dispatcher 확보·안 떠도 최소한 침묵 아닌 로그로 관측 가능).
    if _backplane == "redis" and not (
        settings.event_broker_redis_dual_publish_enabled
        and settings.event_broker_redis_consume_enabled
    ):
        _logger.error(
            "REALTIME_BACKPLANE=redis(또는 dispatch_enabled)인데 consume loop 미기동"
            "(dual_publish/consume off) = dispatcher 0. PG listen 으로 폴백. (#2122 정합성 가드)"
        )
        _backplane = "pg"
    if _backplane == "pg":
        check_listen_config()  # ee7794eb ③ fail-closed: DB_PGBOUNCER on + DATABASE_URL_DIRECT 없으면 startup raise.
    check_internal_secret_config()  # 산티아고 §9 finding 4: non-local + 시크릿 미설정 fail-closed.
    check_cron_secret_config()  # story #2072: non-local + CRON_SECRET 미설정 fail-closed.
    check_outbox_dual_publish_config()  # story #2138: outbox + dual_publish/dispatch 동시 fail-closed.
    check_mobile_app_check_config()  # 산티아고 §9 finding 1: mobile 발급 on + App Check 미필수 fail-closed.
    warn_if_rate_limit_backend_is_memory()  # story #3418: 인스턴스 다중+memory=레이트리밋 인스턴스별 분리, 경고만(fail-closed 아님).
    from app.services.channel_adapters import assert_sandbox_channel_not_registered_in_prod
    assert_sandbox_channel_not_registered_in_prod()  # story 5b27b32f AC5: prod에 sandbox 채널 등재=기동 실패(fail-closed).
    from app.routers.dev_wordpress_stub import assert_wordpress_stub_not_registered_in_prod
    assert_wordpress_stub_not_registered_in_prod()  # story e4fc29fa 조각③c: prod에 WordPress 스텁 등재=기동 실패(fail-closed).
    from app.routers.dev_webhook_stub import assert_webhook_stub_not_registered_in_prod
    assert_webhook_stub_not_registered_in_prod()  # story e4fc29fa 조각④: prod에 webhook 스텁 등재=기동 실패(fail-closed).
    from app.routers.dev_ghost_stub import assert_ghost_stub_not_registered_in_prod
    assert_ghost_stub_not_registered_in_prod()  # story #3816 PR1: prod에 Ghost 스텁 등재=기동 실패(fail-closed).
    from app.routers.local_auth import assert_local_bootstrap_config
    assert_local_bootstrap_config()  # story #4825: 로컬 부트스트랩 스위치·비밀은 짝으로만, Cloud Run엔 절대 없음(fail-closed).
    # story bea25062: cutover 존재-캐시는 의도적으로 startup에서 warm 안 함(자체 발견 —
    # TestClient(app)로 lifespan을 태우는 기존 SSE 테스트들이 라우트 전용으로 짜둔 유한한
    # mock db.execute() 순서-큐를 startup 시점의 이 캐시 조회가 몰래 하나 소비해 실패시켰다).
    # 지연 초기화(첫 실 요청에서 채워짐)만으로 충분 — check_any_cutover_epoch_exists() 자체가
    # DB 접속 불가/미준비 시에도 fail-safe라 startup에서 먼저 확인해둘 실익이 크지 않다.
    # E-ARCH S1(2026-07-21, #2074 근본 — REST/실시간 서비스 분리 1단계): default=True(무회귀) —
    # api 서비스에 PG_LISTEN_ENABLED=false를 배선하면 이 인스턴스는 RAW_LISTEN 커넥션을 전혀
    # 안 잡는다(커넥션 예산 산식에서 이 항이 빠짐). realtime 서비스만 true로 유지.
    task = asyncio.create_task(listen_loop()) if _backplane == "pg" else None  # #2122: resolver 게이팅
    # E-L2 S5: 휴리스틱 트리거 워커는 default-off — 명시 활성화 시에만 task 생성(AC①).
    l2_task = None
    if settings.l2_trigger_enabled:
        from app.services.l2_trigger_worker import L2TriggerWorker

        l2_task = asyncio.create_task(L2TriggerWorker().run())
    # E-ARCH S2/S3(story #2078): redis_consume_loop은 dual_publish_enabled AND
    # redis_consume_enabled 둘 다 켜져야 task 생성 — Memorystore 미배선 상태(redis_url=None)
    # 에서도 이 브랜치 자체가 안 돌아 무해. consume_enabled는 "이 서비스가 Redis를 구독해
    # dispatch하는 역할인가"(SSE를 실제로 서빙하는 realtime만 True — api는 발행만 하고 구독은
    # 불필요, GHA per-env override로 false 배선) — dual_publish_enabled(발행, 모든 인스턴스
    # 필요)와 독립적인 축이다(2026-07-21 정리, PG_LISTEN_ENABLED durable 분리와 동일 패턴).
    # ⚠️이 loop은 두 가지 일을 한다 — (1) 항상: PG 도착 기록과 대조해 지연Δ 로그(관측)
    # (2) event_broker_redis_dispatch_enabled(default False, 별개 게이트)도 켜지면
    # publish_event()/_push_to_agent()를 실제로 호출해 SSE로 전달(실 dispatch).
    redis_shadow_task = None
    if settings.event_broker_redis_dual_publish_enabled and settings.event_broker_redis_consume_enabled:
        from app.services.event_broker import redis_consume_loop

        redis_shadow_task = asyncio.create_task(redis_consume_loop())
    # E-ARCH S3(story #2078) 3a단계: outbox dispatcher는 event_broker_outbox_enabled(default
    # False)일 때만 task 생성 — 꺼져 있으면 event_outbox row 자체가 안 쌓이니(OutboxEventBroker
    # 가 insert를 스킵) 폴링할 게 없다. redis_shadow_task와 별개 게이트(outbox insert가 켜졌다고
    # 즉시 dual-publish shadow까지 켜지는 건 아니다 — 두 플래그는 독립적으로 rollout 가능).
    outbox_dispatcher_task = None
    if settings.event_broker_outbox_enabled:
        from app.services.event_broker import outbox_dispatcher_loop

        outbox_dispatcher_task = asyncio.create_task(outbox_dispatcher_loop())
    # story #2460(§6 봉합②): delivery_jobs 워커 — story_status_events.py/conversations.py
    # send_message가 via_outbox=True로 무조건 enqueue하므로(플래그 없음, 두 콜사이트 하드코딩),
    # 이 워커도 무조건 기동해야 그 job들이 드레인된다(옵션 아님 — listen_loop과 동형으로 조건부
    # 게이팅 없이 기동).
    # story #2460(§6 봉합②): delivery_jobs 워커 — story_status_events.py/conversations.py
    # send_message가 via_outbox=True로 무조건 enqueue하므로(플래그 없음, 두 콜사이트 하드코딩),
    # 이 워커도 실배포에선 무조건 기동해야 그 job들이 드레인된다(listen_loop과 동형으로 조건부
    # 게이팅 없이 기동 — 단, listen_loop과 달리 이 워커는 SQLAlchemy 공용 풀(async_session_factory)
    # 을 물기 때문에 pytest 하에서는 예외적으로 안 띄운다. pytest는 TestClient(app)로 lifespan을
    # 매 테스트마다 «서로 다른 이벤트루프»로 반복 기동하는 관례가 있어(shutdown.py 모듈독스트링
    # 참조), 이 워커의 폴링 루프가 그 사이를 가로질러 살아있으면 전역 커넥션 풀에 다른 루프의
    # Future가 섞여 "attached to a different loop" 로 실측됐다(#2852 CI 첫 push에서 재현·
    # 태스크 비활성화 시 24/24 재통과로 원인 확定 — listen_loop은 SQLAlchemy 풀을 안 쓰는
    # raw asyncpg 전용 커넥션이라 이 클래스에 안 걸림, 이 워커와 다른 지점). `PYTEST_CURRENT_TEST`
    # 는 신규 발명이 아니라 이 파일의 `is_really_local`이 이미 쓰는 같은 pytest 탐지 관례.
    import os as _os

    delivery_dispatcher_task = None
    if not _os.environ.get("PYTEST_CURRENT_TEST"):
        from app.services.delivery_dispatcher import delivery_dispatcher_loop

        delivery_dispatcher_task = asyncio.create_task(delivery_dispatcher_loop())

    if _wp_pipe_line_on():  # story 5153 10b-3a — the work-space pipe line: the guard (one supervised task) + the host-stream service; with the line off none of it exists
        from app.services import wp_pipe_wiring as _wp_wiring_start

        try:
            await _wp_wiring_start.start()
        except Exception:  # a pipe line that could not start must not take the server down: no service exists, the route answers like a missing path, and no offer is taken (nothing keeps the registry's guard clock)
            logging.getLogger(__name__).exception("wp_pipe_start_failed: the pipe line stays off")

    lift_sweep_task = None
    if not _os.environ.get("PYTEST_CURRENT_TEST"):
        from app.services.desktop_limit_notice import lift_sweep_loop  # story 4781: the «working again» line waits for the hold, the sweep tells it when no report comes

        lift_sweep_task = asyncio.create_task(lift_sweep_loop())

    if "pytest" not in sys.modules:  # story 5164: ask «is an AI connected?» once now, so no person pays the lookup on the first AI button (a thread — nothing to await or cancel)
        from app.services.ai_availability import warm_in_background

        warm_in_background()
    from app.services.embedded_timers import start_embedded_timers  # story 4826: the app's own server knocks on its own cron routes (None elsewhere)

    embedded_timers_task = start_embedded_timers(app)

    from app.core import pool_holders as _pool_holders  # story #4864 — names whoever keeps a pooled connection too long (logs only; changes nothing)

    pool_holders_task = _pool_holders.start_watch()  # None under pytest / when switched off (the guard lives in start_watch, so a test can see the lifespan call it)
    door_task = None
    if os.environ.get("WP_DOOR_FD"):  # story 5216 (S7c-2): the session door — only a server the supervisor started as the door has this variable; nothing else imports or opens anything
        from app.services import gateway_door_main as _gateway_door

        door_task = _gateway_door.start_from_env()
    try:
        yield
    finally:
        # story c4c72eb1(E-ARCH GCE 이전) PR-A: SSE 생성기(events.py/agent_gateway.py)가
        # 이 신호를 구독해 강제 CancelledError를 기다리지 않고 스스로 정상 종료한다 — 다른
        # 정리 작업(태스크 cancel 등)보다 먼저 set해 SSE 스트림이 최대한 빨리 반응하게 한다.
        shutdown_module.shutdown_event.set()
        # story #4867 — the pieces waiting at a concurrency gate (pg_notify · AU metering · tool-call recording) would be cancelled by the 5-second drain and their writes lost:
        # open every gate now, so everything that waits goes through at once
        from app.core import bounded_gate as _bounded_gate

        _bounded_gate.open_all()
        if task is not None:
            task.cancel()
        if l2_task is not None:
            l2_task.cancel()
        if redis_shadow_task is not None:
            redis_shadow_task.cancel()
        if outbox_dispatcher_task is not None:
            outbox_dispatcher_task.cancel()
        if delivery_dispatcher_task is not None:
            delivery_dispatcher_task.cancel()
        if lift_sweep_task is not None:
            lift_sweep_task.cancel()
        if embedded_timers_task is not None:
            embedded_timers_task.cancel()
        if _wp_pipe_line_on():  # story 5153 — the guard's task is cancelled and awaited, every stream and every pipe this process holds is closed (the restart rule: nothing hangs on a process that is going away)
            from app.services import wp_pipe_wiring as _wp_wiring

            await _wp_wiring.stop()
        if pool_holders_task is not None:
            pool_holders_task.cancel()
            try:
                await pool_holders_task  # cancelled AND awaited: nothing is left running when the lifespan returns
            except asyncio.CancelledError:
                pass
        if door_task is not None:  # story 5216 (S7c-2): the door closes whole (key erased, socket closed) before the process goes
            door_task.cancel()
            try:
                await door_task
            except asyncio.CancelledError:
                pass
        try:
            if task is not None:
                try:
                    await task
                except asyncio.CancelledError:
                    pass
            if l2_task is not None:
                try:
                    await l2_task
                except asyncio.CancelledError:
                    pass
            if redis_shadow_task is not None:
                try:
                    await redis_shadow_task
                except asyncio.CancelledError:
                    pass
            if outbox_dispatcher_task is not None:
                try:
                    await outbox_dispatcher_task
                except asyncio.CancelledError:
                    pass
            if delivery_dispatcher_task is not None:
                try:
                    await delivery_dispatcher_task
                except asyncio.CancelledError:
                    pass
            if lift_sweep_task is not None:
                try:
                    await lift_sweep_task
                except asyncio.CancelledError:
                    pass
            if embedded_timers_task is not None:
                try:
                    await embedded_timers_task
                except asyncio.CancelledError:
                    pass
        finally:
            # story #2041(그라운딩 doc 67b44d1e, PR-A) — 위 listen_loop.finally가 닫는 건 LISTEN
            # 전용 raw 커넥션 하나뿐이다. pg_notify()가 fire_and_forget()으로 흩뿌린 개별
            # 태스크(각자 async_session_factory() 세션을 짧게 쥠)는 이 5개 named task cancel+
            # await가 전부 끝난 지금까지도 진행 중일 수 있다 — dispose보다 먼저 bounded 대기+
            # cancel해 커넥션을 붙든 채 강제종료되지 않게 한다(named task 5개가 이미 정지했으므로
            # 이 시점 이후 신규 발사가 없다 — drain_background_tasks 자체 docstring 참조).
            from app.services.pg_pubsub import drain_background_tasks
            await drain_background_tasks()

            # 좀비 연결 박멸(S:33e0c681): SIGTERM(Cloud Run 인스턴스 교체·스케일다운·리비전 삭제)
            # 시 SQLAlchemy 풀의 전 DB 연결을 정상 종료. dispose 누락 시 구 인스턴스가 연결을 안
            # 놓아 좀비 누적 → prod 100 cap 초과 → TooManyConnections(전 엔드포인트 500). lifespan
            # shutdown 은 in-flight 요청 drain 이후 실행되므로 dispose 순서 안전(AC3). pg_pubsub
            # raw 커넥션은 task.cancel→listen_loop finally 에서 이미 close. L2 워커는
            # l2_task.cancel→run finally 에서 advisory lock 해제·전용 커넥션 close.
            await engine.dispose()
            # Phase3(#2451): DATABASE_URL_READ 설정 시 read_engine 은 primary 와 «다른» 객체(별도 replica
            # 커넥션풀)라 별도 dispose 필요 — 안 하면 위 좀비-연결 클래스(S:33e0c681)가 replica 쪽에서 재발.
            # 미설정이면 read_engine is engine 이라 위 dispose 로 이미 정리됨(중복 dispose 방지).
            if read_engine is not engine:
                await read_engine.dispose()
            # story #2461(§6 봉합③ part2): worker_engine도 별도 풀 객체라 독립 dispose 필요
            # (read_engine과 동일 근거 — 안 하면 워커풀 쪽에서 좀비-연결 클래스 S:33e0c681 재발).
            # L2의 advisory-lock 커넥션 자체는 l2_task.cancel→run finally에서 이미 반납되지만,
            # 그건 "풀에 반납"이지 "풀 자체를 닫음"이 아니다 — 이 dispose가 그 나머지를 정리.
            await worker_engine.dispose()


from app.routers import a2a, agent_action_policy, agent_actions, agent_retire, chat_attachment_content, chat_presets, account, activation, activity_logs, admin_billing, background_jobs, admin_unhandled_errors, activity_stream, ads_boost, ads_boost_execution, agent_deployments, agent_gateway, agent_inbox, agent_message_policy, agent_permissions, desktop_chat_add, desktop_pair_attach, desktop_commands, desktop_direct, desktop_files, desktop_records, agent_personas, agent_run_profiles, agent_routing_rules, agent_runs, agent_sessions, agents, analytics, desktop_mac_link, desktop_endpoints, desktop_relay, desktop_setup, remote_control, watches, api_keys, channel_post_comments, channel_post_comment_replies, engagement_items, insight_snapshots, insights_board, assets, billing_keys, toss_webhooks, org_subscription_checkout, billing_packs, campaigns, content_rules, context_pack, publishing_metrics, connectors, channel_connections, channel_posts, deeplink_manifest, domain_labels, gate_config, gate_metrics, attachments, audit_logs, auth, auth_firebase_internal, auth_native_bootstrap, bridge, channel, command_center, conversations, cron, current_project, dashboard, dependencies, device_installations, dispatch, docs, entities, goals, event_notifications, events, evidence, exclusion, file_locks, gates, github_integration, glance, health, hitl, hitl_config, hypotheses, integrations, invite_accept, judgments, labels, legal, loop_measure_due, loops, material_lineage, mcp, me, meetings, members, measurement_connections, merge_gate, newsletter_send, notification_preferences, notifications, onboarding, open_api_keys, org_invites, org_generation_connectors, org_members, organizations, oss, pageview_metering, participation, plan_features, platform_settings, policy_documents, project_access, project_settings, projects, public_docs, public_pageview, public_site_posts, recipe_repeat_schedules, reference_candidates, references, release_notes, resolve, retros, rewards, role_templates, runtime_capabilities, session_context, site_posts, sprints, standups, stories, subscription, support_gateway_token, tasks, team_members, team_presence, today, trust_scores, usage, user_blocks, verdict_capture, verdicts, visual_artifacts, webhooks, workflow_executions, workflow_line_config, workflow_report, workflow_trigger, workflow_trigger_types, workflow_versions, ws_chat

# 도메인 축 B(org-1st-class-surface-ia-design-b §3): OpenAPI 태그 조직-우선 위계.
# 개별 라우터는 기존 세부 tag(예 "stories")를 그대로 유지하고 이 4축 태그를 추가로 보유(다중
# tags·additive) — FastAPI가 이 openapi_tags 순서대로 문서를 그룹핑하고, 여기 없는 세부 tag는
# 뒤이어 처음 등장한 순서로 노출된다. URL·오퍼레이션·세부 tag 값 불변(하위호환 100%).
_OPENAPI_TAGS = [
    {"name": "Organization", "description": "조직 — 구성원·역할·워크포스·신뢰 프로필·설정·통신"},
    {"name": "Work", "description": "작업 — 스토리·에픽·스프린트·워크플로우·산출물"},
    {"name": "Trust", "description": "신뢰 — 게이트·검증·감사 로그"},
    {"name": "Knowledge", "description": "지식 — 문서·스토리지·조직 학습(loop)"},
]

app = FastAPI(
    title="Sprintable API v2",
    description="FastAPI backend — Phase B migration layer",
    version="0.1.0",
    docs_url="/api/v2/_swagger" if settings.debug else None,
    redoc_url=None,
    lifespan=lifespan,
    openapi_tags=_OPENAPI_TAGS,
)

_HTTP_CODE_MAP: dict[int, str] = {
    400: "BAD_REQUEST",
    401: "UNAUTHORIZED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    409: "CONFLICT",
    422: "UNPROCESSABLE_ENTITY",
    429: "RATE_LIMITED",
}


def _moved_answer(exc: BaseException) -> HTTPException | None:
    """story 5225 — the database refused a write to an organization that lives on another server now: the ONE place that becomes an answer (423 `ORG_MOVED` + `moved_to`), whatever wrote and however the route
    dressed the error"""
    refusal = moved_org.refusal_behind(exc)
    return HTTPException(status_code=moved_org.MOVED_STATUS, detail=refusal) if refusal is not None else None


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    # story #2003(Phase B P1-a, E-A2A-PROTO): /rpc는 JSON-RPC 2.0 엔드포인트라 auth 실패
    # (get_verified_org_id/get_current_user Depends)와 agent-not-found(_get_agent_member)가
    # 핸들러 try/except 밖(dependency 단계/조기 호출)에서 raise 돼 REST 엔벨로프 대신 JSON-RPC
    # error envelope으로 렌더해야 한다. 경로 정밀 매치(`is_a2a_rpc_path`)라 이 파일의 다른 라우트
    # (agent-card.json 등)는 전혀 영향받지 않는다 — 아래 mapped/REST 분기는 그대로 유지.
    if exc.status_code >= 400 and exc.status_code != moved_org.MOVED_STATUS:
        exc = _moved_answer(exc) or exc  # (a route that turned the refusal into an answer of its own: a 409, a 500)
    if a2a.is_a2a_rpc_path(request.url.path):
        if exc.status_code == moved_org.MOVED_STATUS:  # (JSON-RPC over HTTP is always a 200: what the status and the `error` object say elsewhere is in `data` here)
            return await a2a.build_rpc_error_response(request, exc.status_code, exc.detail["message"], {k: v for k, v in exc.detail.items() if k != "message"})
        return await a2a.build_rpc_error_response(request, exc.status_code, exc.detail if isinstance(exc.detail, str) else str(exc.detail))

    mapped = _HTTP_CODE_MAP.get(exc.status_code, f"HTTP_{exc.status_code}")
    detail = exc.detail
    # dict detail 은 구조화 에러 의도(code/message/suggestion·retry_after 등) → error 객체로 패스스루.
    # 기존 str(detail) 은 dict 를 Python repr 로 직렬화해 FE JSON.parse 불가 + 의도한 code 유실
    # (SLUG_TAKEN/SLUG_INVALID/USER_NOT_IN_ORG/RATE_LIMITED 4곳 동일 교정). 문자열 detail(대다수)은
    # 기존 shape 그대로 — 회귀 0.
    if isinstance(detail, dict):
        error = {"code": detail.get("code", mapped), "message": detail.get("message", "")}
        for k, v in detail.items():
            if k not in ("code", "message"):
                error[k] = v
    else:
        error = {"code": mapped, "message": str(detail)}
    return JSONResponse(
        status_code=exc.status_code,
        content={"data": None, "error": error, "meta": None},
        headers=exc.headers,
    )


@app.exception_handler(DBAPIError)
@app.exception_handler(PendingRollbackError)
async def database_error_handler(request: Request, exc: Exception) -> JSONResponse:
    """story 5225 — a refused write to a moved organization; every other database error goes on to `unhandled_exception_handler`, as before"""
    moved = _moved_answer(exc)
    if moved is None:
        raise exc
    return await http_exception_handler(request, moved)


from app.services.agent_action import OpenScreenRequired, request_open_screen  # noqa: E402  (story 5041 B6)


@app.exception_handler(OpenScreenRequired)
async def open_screen_exception_handler(request: Request, exc: OpenScreenRequired) -> JSONResponse:
    """story 5041 B6 — an agent called a road a PERSON does on the screen: the card goes in front of the person (in this handler's OWN session — the road's was rolled back by the 403) and the agent is answered the same
    403 as before with `open_screen` in the body. A card that could not be put never changes the answer (best effort — the agent still has its 403)."""
    from app.core.database import async_session_factory

    try:
        async with async_session_factory() as session:
            await request_open_screen(request, session, org_id=exc.org_id, agent=exc.agent, screen_key=exc.screen_key)
            await session.commit()
    except Exception:  # noqa: BLE001 — the answer to the agent does not depend on the card
        logging.getLogger(__name__).warning("open_screen card not posted agent=%s screen=%s", getattr(exc.agent, "id", None), exc.screen_key, exc_info=True)
    return await http_exception_handler(request, HTTPException(status_code=403, detail=exc.detail))


_CLOCK_PRESS_PATH = re.compile(r"/api/v2/desktop/setups/[^/]+/clock")
# story 4976: a phone's instruction into a running turn (the words are in the body — plain, or as the envelope) is never sent back in a refusal
_DESKTOP_COMMAND_PATH = re.compile(r"/api/v2/agents/[^/]+/desktop-commands")
_DESKTOP_FILES_PATH = re.compile(r"/api/v2/desktop/computers/[^/]+/files")  # story 4983: a person's sealed files request
# story 4825 (AC6): on the desktop app's own server (embedded install) nothing under /api/v2/auth/ sends back what was typed — a password in any auth body (the owner's new password, a sign-in) is not echoed
# by a refusal. Keyed on the embedded switch, so a hosted deployment's answers are exactly as before.
_AUTH_PATH_PREFIX = "/api/v2/auth/"


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    """story #4330 — 본문 일시가 오프셋 없어 `OffsetDatetime`에 걸린 오류만 쿼리(4294)와 같은 422 `DATETIME_OFFSET_REQUIRED`
    봉투(`param` = 본문 경로 · `hint` 예시)로 바꾼다. 그 밖의 검증 오류는 FastAPI 기본 처리 그대로(형태 회귀 0)."""
    from app.core.datetime_query import OFFSET_REQUIRED_ERROR_TYPE, offset_required_detail

    for err in exc.errors():
        if err.get("type") == OFFSET_REQUIRED_ERROR_TYPE:
            loc = [str(part) for part in err.get("loc", ()) if part != "body"]
            return await http_exception_handler(
                request, HTTPException(status_code=422, detail=offset_required_detail(".".join(loc), request)),
            )
    # story #4733 (S5 · P2): what a person typed into a clock edit is never sent back in a refusal — FastAPI's default 422 carries each error's `input` (for a body-level error, the WHOLE body). On the phone's
    # clock route no error carries it; the rest of the answer is the default's, and every other route's answer is untouched.
    # story #4896: the same for the body of `POST /api/v2/events` — a refusal for a payload over the bound would otherwise carry the whole payload back (megabytes), and one holding NaN / Infinity could not be
    # written out as JSON at all (a server error in place of the 422).
    if (
        _CLOCK_PRESS_PATH.fullmatch(request.url.path)
        or (settings.is_embedded and request.url.path.startswith(_AUTH_PATH_PREFIX))
        or (request.method == "POST" and request.url.path.rstrip("/") == "/api/v2/events")
        # story 4949 (security lens): a refused permission report (a preview line over the bound · a character it may not carry) would carry the masked file lines back in `input`
        or (request.method == "POST" and request.url.path.rstrip("/") == "/api/v2/desktop/relay/permission-requests")
        or (request.method == "POST" and _DESKTOP_COMMAND_PATH.fullmatch(request.url.path.rstrip("/")) is not None)
        # story 4983: a refused files request (a sealed envelope · a project id) never carries what it was given back
        or (request.method == "POST" and _DESKTOP_FILES_PATH.fullmatch(request.url.path.rstrip("/")) is not None)
        # story 4986 (codex): a refused usage report (a name that breaks the label rule) never carries the name back — the same as «nothing of a body is logged» (desktop_usage.py)
        or (request.method == "PUT" and request.url.path.rstrip("/") == "/api/v2/desktop/relay/usage")
    ):
        exc = RequestValidationError([{k: v for k, v in err.items() if k != "input"} for err in exc.errors()])
    return await request_validation_exception_handler(request, exc)


@app.exception_handler(MessageContentTooLong)
async def message_too_long_handler(request: Request, exc: MessageContentTooLong) -> JSONResponse:
    """story #4605: a chat message past the content bound (any route that writes one) — 422 `message_too_long` with the limit and
    what came, in UTF-8 bytes; the a2a JSON-RPC route gets its own error envelope through the same handler."""
    message = f"The message is too long ({exc.got} bytes) — the limit is {exc.limit} bytes"
    if a2a.is_a2a_rpc_path(request.url.path):
        return await a2a.build_rpc_error_response(request, 422, f"message_too_long: {message}")
    return await http_exception_handler(request, HTTPException(status_code=422, detail={
        "code": "message_too_long", "message": message, "limit": exc.limit, "got": exc.got,
    }))


@app.exception_handler(RateLimitExceeded)
async def rate_limit_handler(request: Request, exc: RateLimitExceeded) -> JSONResponse:
    retry_after = str(getattr(exc, "retry_after", 60))
    resp = JSONResponse(
        status_code=429,
        content={"data": None, "error": {"code": "RATE_LIMITED", "message": "Too many requests"}, "meta": None},
    )
    resp.headers["Retry-After"] = retry_after
    return resp


@app.exception_handler(StorageError)
async def rate_limit_storage_error_handler(request: Request, exc: StorageError) -> JSONResponse:
    """story #2444: resend-verification 전용 격리 limiter(Redis storage_uri·wrap_exceptions=
    True)만 이 예외를 낸다 — 공유 in-memory limiter(login/refresh 등 8개, 무접촉)는 해당 없음.
    어뷰징 방지가 목적(선생님 명시)이라 Redis 장애 時 요청을 통과시키지 않고 명시적으로
    503 fail-closed — sse_lease(#2121, «429=fail-open» 컨벤션)와 정반대 정책을 의도적으로
    적용하는 자리(AC3)."""
    _logger.warning(
        "Rate limit storage unavailable on %s %s: %s", request.method, request.url.path, exc
    )
    return JSONResponse(
        status_code=503,
        content={
            "data": None,
            "error": {"code": "RATE_LIMIT_UNAVAILABLE", "message": "Service temporarily unavailable"},
            "meta": None,
        },
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """예상치 못한 500 에러 — 내부 정보는 로그에만, 클라이언트엔 일반 메시지.

    story #3672(2026-09-07, 3663 실사고) — 이 로그가 Cloud Run에만 남아 gcloud
    재로그인 없이는 원인 추적이 안 됐다(사람 의존 재개 경로). error_id(uuid4) 하나를
    로그 한 줄·응답 봉투 `error.error_id`·`unhandled_error_events` 행 셋에 같은 값으로
    싣는다 — 셋을 나중에 그 id로 상관시킬 수 있다. DB 기록은 best-effort(실패해도
    이 500 응답 자체는 그대로 나간다, record_unhandled_error_event 참고)."""
    if (moved := _moved_answer(exc)) is not None:  # story 5225 (a commit that was refused comes here straight from CommitBeforeResponseMiddleware)
        return await http_exception_handler(request, moved)
    error_id = uuid.uuid4()
    _logger.exception(
        "Unhandled exception on %s %s [error_id=%s]: %s", request.method, request.url.path, error_id, exc
    )
    # story #4741 — a database error's text carries the rejected row's values (SQL echo, the driver's message): the log record is redacted at its creation
    # (app/core/db_error_redaction.py), and the event row and a debug response below take the same safe summary
    _safe_text = safe_exception_text(exc)
    detail = _safe_text if settings.debug else "Internal server error"

    try:
        from app.services.unhandled_error_events import record_unhandled_error_event
        # story #3173 소비처와 같은 request.state 자리(au_org_id) — get_current_user()가
        # 인증에 성공했을 때만 채운다(그 前에 죽은 요청은 None이 정직한 값, 지어내지
        # 않는다). 문자열로 심겨 있어(AuthContext.org_id: str) UUID로 변환.
        _raw_org_id = getattr(request.state, "au_org_id", None)
        _raw_user_id = getattr(request.state, "au_user_id", None)
        # 페드루 PO 권고①(#4025 리뷰, 2026-09-07) — dev-app은 CF 경유라 x-request-id가
        # 지금은 거의 null. cf-ray(Cloudflare)·x-cloud-trace-context(GCP LB/Cloud Run)
        # 순으로 폴백 — 셋 다 "이 한 요청의 트레이스 식별자"라는 같은 뜻, 상관용일 뿐
        # 인가/검증에 안 쓰이니 값을 신뢰하지 않고 그대로 통과시켜도 안전하다.
        _request_id = (
            request.headers.get("x-request-id")
            or request.headers.get("cf-ray")
            or request.headers.get("x-cloud-trace-context")
        )
        await record_unhandled_error_event(
            error_id=error_id, method=request.method, path=request.url.path,
            exception_class=type(exc).__name__,
            message=_safe_text[:2000] if _safe_text else None,
            org_id=uuid.UUID(_raw_org_id) if _raw_org_id else None,
            user_id=uuid.UUID(_raw_user_id) if _raw_user_id else None,
            request_id=_request_id,
        )
    except Exception:
        _logger.exception("record_unhandled_error_event itself raised for error_id=%s", error_id)

    # story #2003: /rpc의 미처리 예외도 JSON-RPC envelope으로(code=-32603 표준 Internal error,
    # retryable=True — 5xx 분류). http_exception_handler와 동일 경로-정밀 매치.
    if a2a.is_a2a_rpc_path(request.url.path):
        return await a2a.build_rpc_error_response(request, 500, detail)

    return JSONResponse(
        status_code=500,
        content={
            "data": None,
            "error": {"code": "INTERNAL_ERROR", "message": detail, "error_id": str(error_id)},
            "meta": None,
        },
    )


app.state.limiter = limiter

# story #4389 — commit a write request's DB session **before** its response headers go out (was: in get_db's teardown, after the
# response was sent). Added first = innermost user middleware: every response of the app (including exception-handler responses)
# passes through it, and CORS / metering layers wrap the final status. See app/core/commit_before_response.py.
from app.core.commit_before_response import CommitBeforeResponseMiddleware

app.add_middleware(
    CommitBeforeResponseMiddleware,
    error_handler=unhandled_exception_handler,
    replay_body_for=a2a.is_a2a_rpc_path,
)


app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "X-Org-Id",
        "X-Project-Id",
        "X-Request-ID",
    ],
)

# story #3354(공개 beacon)·#3360(공개 site-posts) — 공개(무인증) 라우트만 CORS 완전 개방
# (app 전체 allowlist는 안 건드림). 전역 CORSMiddleware보다 나중에 add_middleware해 바깥쪽
# (요청을 먼저 가로챔)에 둬야 preflight OPTIONS가 전역 allowlist 판정에 안 걸린다.
from app.core.public_api_cors import PublicApiCorsMiddleware  # noqa: E402

app.add_middleware(PublicApiCorsMiddleware)

# story #3173(결제②-B) — AU(automation_units) 계측. app/dependencies/auth.py의
# get_current_user()가 request.state.au_actor/au_org_id를 심어두면 여기서 응답 완료 후
# 읽어 usage_meters에 쌓는다. 전체 fail-open(계측 예외가 요청에 영향 0) — 모듈 docstring 참고.
from app.services.au_metering import AUMeteringMiddleware  # noqa: E402

app.add_middleware(AUMeteringMiddleware)

# story #3722(Trust·BE) — 에이전트 인증 API 요청 1건 = agent_run_tool_calls 1행(서버
# 관측 기록). AUMeteringMiddleware와 같은 SSOT(request.state.au_actor/au_org_id/
# au_user_id)를 재사용 — 새 에이전트 판별 로직 0. fail-open(기록 실패가 요청에 영향 0).
from app.services.tool_call_recording import ToolCallRecordingMiddleware  # noqa: E402

app.add_middleware(ToolCallRecordingMiddleware)


class _ServingReportMiddleware:
    """story #4536 — this revision reports the commit it serves on its first outside request (services.agent_watches)."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http":
            from app.services.agent_watches import note_request

            try:
                note_request(scope.get("path") or "")
            except Exception:  # noqa: BLE001 — never in a request's way
                _logger.warning("deploy serving note failed", exc_info=True)
        await self.inner(scope, receive, send)


app.add_middleware(_ServingReportMiddleware)

# story #4332 — 요청마다 풀 체크아웃 대기 · SQL 수 · SQL 합계 ms(로그 한 줄만 · 응답 헤더 0). 맨 바깥에 둬 모든 미들웨어의 SQL까지 센다.
# 까디르 4697 ① — DB_TIMING_LOG_ENABLED가 켜진 경우에만 단다(꺼져 있으면 요청마다 드는 비용 0 · 엔진 쪽도 같은 판단 · database.py).
from app.core.request_db_timing import RequestDbTimingMiddleware, timing_enabled  # noqa: E402

if timing_enabled():
    app.add_middleware(RequestDbTimingMiddleware)

# story #4864 — the request's scope in a contextvar, so a pooled connection that is held too long can say which route took it (app/core/pool_holders.py). Pure ASGI, no I/O.
from app.core.config import settings as _pool_holder_settings  # noqa: E402
from app.core.pool_holders import PoolHolderScopeMiddleware  # noqa: E402

if _pool_holder_settings.pool_holder_watch_enabled:
    app.add_middleware(PoolHolderScopeMiddleware)

app.include_router(auth.router)
app.include_router(health.router)
app.include_router(activity_logs.router)
app.include_router(ads_boost.router)
app.include_router(ads_boost_execution.router)
app.include_router(newsletter_send.router)
app.include_router(activity_stream.router)
app.include_router(events.router)
app.include_router(agent_gateway.router)
app.include_router(dispatch.router)
app.include_router(assets.router)
app.include_router(release_notes.router)
app.include_router(conversations.router)
app.include_router(chat_presets.router)  # story 5066 (K5): the list of chat presets (read-only)
app.include_router(sprints.router)
# 계층 리네이밍 B1(story 1925): 목표(구 에픽) 전면 rename — 같은 router 객체를 신(primary)+구
# (deprecated alias) 두 prefix로 include(hierarchy-rename-alias-mechanism-design §2). FastAPI가
# 동일 APIRouter 인스턴스의 다중 prefix include를 표준 지원 — 핸들러 완전 동일, 로직 복제 0.
app.include_router(goals.router, prefix="/api/v2/goals", tags=["goals", "Work"])
app.include_router(goals.router, prefix="/api/v2/epics", tags=["epics-deprecated"], deprecated=True)
app.include_router(hypotheses.router)
app.include_router(loops.router)
app.include_router(loop_measure_due.router)
app.include_router(material_lineage.router)
app.include_router(context_pack.router)
app.include_router(dependencies.router)
app.include_router(labels.router)
app.include_router(labels.item_label_router)
app.include_router(participation.router)
app.include_router(verdicts.router)
app.include_router(exclusion.router)
app.include_router(verdict_capture.router)
app.include_router(trust_scores.router)
app.include_router(hitl_config.router)
app.include_router(domain_labels.router)
app.include_router(connectors.router)
app.include_router(channel_connections.router)
app.include_router(org_generation_connectors.router)
app.include_router(channel_posts.router)
app.include_router(background_jobs.router)  # story #4336 PR2 — 공용 작업 줄 상태 보기
app.include_router(campaigns.router)
app.include_router(content_rules.router)
app.include_router(publishing_metrics.router)
app.include_router(insight_snapshots.router)
app.include_router(channel_post_comments.router)
app.include_router(channel_post_comment_replies.router)
app.include_router(engagement_items.router)
app.include_router(insights_board.router)
app.include_router(gates.router)
app.include_router(evidence.router)
app.include_router(judgments.router)
app.include_router(session_context.router)
app.include_router(github_integration.router)
app.include_router(gate_config.router)
app.include_router(gate_config.org_router)
app.include_router(recipe_repeat_schedules.router)
app.include_router(gate_metrics.router)
app.include_router(workflow_line_config.router)
app.include_router(tasks.router)
app.include_router(today.router)
app.include_router(docs.router)
app.include_router(public_docs.router)
app.include_router(public_pageview.router)
app.include_router(public_site_posts.router)
app.include_router(meetings.router)
app.include_router(stories.router)
from app.routers import cross_review as _cross_review  # noqa: E402 — harness P1, reviewer runtime ≠ author runtime

app.include_router(_cross_review.router)
app.include_router(projects.router)
app.include_router(project_access.router)
app.include_router(team_members.router)
app.include_router(user_blocks.router)
app.include_router(agents.router)
app.include_router(a2a.router)
app.include_router(chat_attachment_content.router)  # story 4646 — 채팅 첨부 읽기(에이전트 · MCP 도구)
app.include_router(team_presence.router)
app.include_router(org_members.router)
app.include_router(standups.router)
app.include_router(retros.router)
app.include_router(role_templates.router)
app.include_router(entities.router)
app.include_router(reference_candidates.router)
app.include_router(references.router)
app.include_router(event_notifications.router)
app.include_router(notifications.router)
app.include_router(deeplink_manifest.router)  # story #1951: 딥링크 계약 매니페스트 v1 서빙
app.include_router(onboarding.router)
app.include_router(activation.router)
app.include_router(attachments.router)
app.include_router(notification_preferences.router)
app.include_router(analytics.router)
app.include_router(command_center.router)
app.include_router(rewards.router)
app.include_router(audit_logs.router)
app.include_router(dashboard.router)
app.include_router(glance.router)
app.include_router(current_project.router)
app.include_router(runtime_capabilities.router)
app.include_router(members.router)
app.include_router(measurement_connections.router)
app.include_router(measurement_connections.ga4_callback_router)
app.include_router(merge_gate.router)
app.include_router(organizations.router)
app.include_router(pageview_metering.router)
app.include_router(site_posts.router)
# story e4fc29fa(조각③c) — dev 전용 WordPress REST 모의(AC7 실왕복 표본 대상).
# sandbox_publish.py 등재 조건(SANDBOX_CHANNEL_ENABLED)과 같은 사상 — 이 라우터 자체가
# 조건부 등재(①층 방어), assert_wordpress_stub_not_registered_in_prod()가 기동 시
# prod 오조작을 잡는다(②층, lifespan에서 호출).
from app.routers import dev_wordpress_stub as _dev_wordpress_stub  # noqa: E402

if _dev_wordpress_stub.wordpress_stub_enabled():
    app.include_router(_dev_wordpress_stub.router)
# story e4fc29fa(조각④) — dev 전용 signed webhook 수신 스텁. 위와 같은 이중방어 사상.
from app.routers import dev_webhook_stub as _dev_webhook_stub  # noqa: E402

if _dev_webhook_stub.webhook_stub_enabled():
    app.include_router(_dev_webhook_stub.router)
# story #3816(PR1) — dev 전용 Ghost Admin API 모의. 위와 같은 이중방어 사상.
from app.routers import dev_ghost_stub as _dev_ghost_stub  # noqa: E402

if _dev_ghost_stub.ghost_stub_enabled():
    app.include_router(_dev_ghost_stub.router)
# story #4825 — the desktop app's embedded server only (SPRINTABLE_EMBEDDED + a 32+ char secret, never Cloud Run): not registered anywhere else.
from app.routers import local_auth as _local_auth  # noqa: E402

_local_auth.register_local_auth_routes(app)
_local_auth.apply_embedded_host_guard(app)
from app.routers import server_setup as _server_setup  # noqa: E402  story 5023 — same switch: only an embedded install has it

_server_setup.register_server_setup_routes(app)
app.include_router(resolve.router)
app.include_router(org_invites.router)
app.include_router(invite_accept.router)
app.include_router(me.router)
app.include_router(mcp.router)  # E-MCP S2: toolset 매니페스트
app.include_router(project_settings.router)
app.include_router(webhooks.router)
app.include_router(api_keys.router)
app.include_router(agent_message_policy.router)  # E-MSG-POLICY S3: 메시징 정책 관리
app.include_router(agent_runs.router)
app.include_router(agent_inbox.router)
app.include_router(policy_documents.router)
app.include_router(subscription.router)
app.include_router(support_gateway_token.router)
app.include_router(billing_keys.router)
app.include_router(toss_webhooks.router)
app.include_router(org_subscription_checkout.router)
app.include_router(billing_packs.router)
app.include_router(admin_billing.router)
app.include_router(admin_unhandled_errors.router)
app.include_router(account.router)
app.include_router(account.accounts_router)
app.include_router(oss.router)
app.include_router(agent_deployments.router)
app.include_router(agent_personas.router)
app.include_router(agent_routing_rules.router)
app.include_router(agent_sessions.router)
app.include_router(bridge.router)
app.include_router(cron.router)
app.include_router(auth_firebase_internal.router)
app.include_router(auth_native_bootstrap.router)
app.include_router(desktop_setup.router)  # story #4424 — setup-codes/exchange take no login
app.include_router(desktop_mac_link.router)  # story 4714 AC2 — mails the signed-in person a Mac link (own address only · counted per person)
app.include_router(desktop_relay.router)  # story #4529 — the device relay (device token only)
if _wp_pipe_line_on():  # story 5153 — the work-space pipe connect route; not registered while the flag is off (default) or more than one worker could run (the pipe state is one process's memory)
    from app.routers import wp_pipe as _wp_pipe

    app.include_router(_wp_pipe.router)
    from app.routers import wp_host_stream as _wp_host_stream  # story 5153 10b-3a — the computer's stream (`/api/v2/desktop/relay/wp/stream`); with the line off the path does not exist

    app.include_router(_wp_host_stream.router)
    from app.routers import wp_offer as _wp_offer  # story 5153 10b-3b — a phone's offer door (`POST /api/v2/desktop/computers/{id}/wp/pipes`); with the line off the path does not exist

    app.include_router(_wp_offer.router)
    from app.routers import wp_exchange as _wp_exchange  # story 5153 10c-1 — the exchange door (`POST /api/v2/desktop/relay/wp/exchange`, the computer's device token): an x_id is spent for a session; with the line off the path does not exist

    app.include_router(_wp_exchange.router)
    from app.routers import wp_host_key as _wp_host_key  # story 5153 connect step C1 — the computer registers its signing key (`PUT /api/v2/desktop/relay/wp/host-key`, device token, write-once); with the line off the path does not exist

    app.include_router(_wp_host_key.router)
app.include_router(remote_control.router)  # story #4535 — the org's «원격 제어» switch
app.include_router(desktop_endpoints.router)  # story #4801 — the addresses a device's agents use now (the app refreshes its stored ones)
app.include_router(agent_permissions.router)  # story #4533 — an agent's permission request · the phones that answer
app.include_router(desktop_commands.router)  # story #4534 — the DM header's session · a phone's stop / instruction
app.include_router(desktop_files.router)  # story 4983 — a person's sealed request to list a project's folder on their computer · the computer's sealed answer
app.include_router(desktop_pair_attach.router)  # story 5227 (④) — the owner phone's sealed ask to attach a second computer · the computer's sealed answer
app.include_router(desktop_chat_add.router)  # story 5227 — a paired phone's sealed ask to add the chat key · the computer's sealed answer
app.include_router(desktop_direct.router)  # story 4993 — a paired phone's sealed ask for a same-network direct door · the computer's sealed answer
app.include_router(desktop_records.router)  # story 4977 B2 — a person's history kept as sealed records the server cannot open (0493)
app.include_router(agent_run_profiles.router)  # story #4540 — the model · effort a desktop agent starts with
app.include_router(watches.router)  # story #4536 — an agent's watches (agent key · its own)
app.include_router(device_installations.router)
app.include_router(hitl.router)
app.include_router(agent_actions.router)
app.include_router(agent_action_policy.router)
app.include_router(agent_retire.router)
app.include_router(integrations.router)
app.include_router(workflow_versions.router)
app.include_router(workflow_trigger_types.router)
app.include_router(workflow_executions.router)
# story #3295(도메인탈고정 축2 후속) — workflow_templates HTTP 라우터 은퇴(FE 소비처 0건,
# 축2-ⓒ에서 settings 갤러리가 신세대 recipe_role_bindings apply로 이전 完). 모델/
# 리포지토리/테이블은 존치 — deployment_lifecycle.py가 WorkflowTemplateRepository를
# fleet 배포 자동 라우팅 규칙 생성의 기본 경로로 여전히 실사용(별개 도메인, 이전 대상
# 아님). 라우터 파일 자체는 안 지움 — SEC-S8 IDOR 회귀가드가 apply_template 함수를
# 직접 호출(HTTP 대신)로 이관해 계속 재사용.
app.include_router(file_locks.router)
app.include_router(workflow_report.router)
app.include_router(workflow_trigger.router)
app.include_router(usage.router)
app.include_router(visual_artifacts.router)
app.include_router(plan_features.router)
app.include_router(platform_settings.router)
app.include_router(legal.router)
app.include_router(open_api_keys.router)
app.include_router(channel.router)
app.include_router(ws_chat.router)

if settings.is_ee_enabled:
    from ee.routers import billing  # type: ignore[import]
    app.include_router(billing.router, prefix="/api/v2/billing")

    from ee.routers import push_devices  # type: ignore[import]
    app.include_router(push_devices.router, prefix="/api/v2/push")
