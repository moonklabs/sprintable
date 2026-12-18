from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# E-LOOP-LEDGER P1: gemini-embedding-001 @ output_dimensionality=768(파운데이션 crux 확정,
# 2026-07-01) — app.models.embedding.Embedding.embedding(vector 컬럼)과 embedding_client.py
# 양쪽이 이 단일 상수를 참조한다(중복 선언 제거, PO 지시 2026-07-02). 배포별로 달라질 값이
# 아니라(모델 자체를 바꾸는 결정) env-overridable Settings 필드가 아닌 plain 상수로 둔다.
EMBEDDING_DIMENSION = 768


class Settings(BaseSettings):
    @field_validator("public_api_url")
    @classmethod
    def _public_api_url_is_an_origin(cls, value: str) -> str:
        from app.core.origin_check import parse_origin

        try:
            return parse_origin(value, allow_empty=True)
        except ValueError as exc:
            raise ValueError(f"PUBLIC_API_URL: {exc}") from exc

    model_config = SettingsConfigDict(env_file=(".env", ".env.local"), env_file_encoding="utf-8", extra="ignore")

    # Database
    # Cloud SQL Auth Proxy 연결 예시:
    #   postgresql+asyncpg://sprintable:PASSWORD@127.0.0.1:5433/sprintable
    # Cloud SQL Unix socket 연결 예시 (Cloud Run 등):
    #   postgresql+asyncpg://sprintable:PASSWORD@/sprintable?host=/cloudsql/sprintable:asia-northeast3:sprintable-dev
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:54322/postgres"
    # ee7794eb ③: DB_PGBOUNCER on 時 DATABASE_URL 은 PgBouncer(transaction-mode) 를 가리키는데, pg_pubsub
    # raw LISTEN/NOTIFY 는 transaction-mode 비호환(연결이 statement 마다 반납돼 LISTEN 상태 소실) → **direct
    # Cloud SQL URL 별도**로 우회. 미설정 시 database_url 폴백(non-PgBouncer 환경). on+미설정 = startup
    # fail-closed(pg_pubsub.check_listen_config·main lifespan).
    database_url_direct: str = ""
    # Phase3(§6): 읽기 전용 DSN(선택) — DATABASE_URL_READ. 미설정이면 database_url(primary)로 폴백(«무해»).
    # 2026-10-26 prod 읽기 복제본을 삭제했고 prod는 이 값을 설정하지 않는다(읽기도 primary) — 복제본을 다시 세우면 그 DSN을 여기에 넣는다.
    # ⚠️ get_read_db 는 «read-your-writes lag 허용» 읽기(목록·대시보드·타인 데이터)에만 — 방금 쓴 걸
    #    즉시 읽는 경로는 get_db(primary) 유지(replica lag 로 «내 write 안 보임» 방지).
    database_url_read: str = ""

    # Cloud SQL (D-S1: Phase D GCP 인프라)
    cloud_sql_instance_dev: str = "sprintable-494803:asia-northeast3:sprintable-dev"
    cloud_sql_instance_prod: str = "sprintable-494803:asia-northeast3:sprintable-prod"

    # E-LOOP-LEDGER P1-S2: Vertex AI 임베딩(gemini-embedding-001) — cloud_sql_instance_*와 동일
    # GCP project/region(sprintable-494803·asia-northeast3) 기본값. ADC로 인증(신규 크리덴셜 관리 0,
    # ga4_client.py/gcs.py와 동일 패턴).
    gcp_project_id: str = "sprintable-494803"
    vertex_ai_location: str = "asia-northeast3"

    # E-INFRA S2 + ee7794eb: DB 커넥션 풀 **rollout-safe** right-size (env DB_POOL_SIZE/DB_MAX_OVERFLOW override).
    # ⚠️ 배포 rollout 時 old+new 리비전이 **동시 점유(2×)** — steady 산식만 쓰면 배포 중 max_connections
    #    초과(2026-06-29 dev TooManyConnections·#1766 rollout 전요청 500). **인스턴스당 실 커넥션은 pool
    #    밖의 raw 연결까지** 포함해야 한다(까심 적출): pg_pubsub.listen_loop = raw asyncpg **상시 1개**(pool
    #    미점유).
    #    ⛔story #2461(§6 봉합③ part2, 2026-08-05) 갱신 — "l2_worker는 engine.connect→pool 내·
    #    추가 0"이던 예전 문장은 더 이상 사실이 아니다. L2 advisory-lock 영구연결 + embedding_backlog/
    #    workflow_sla_processor/workflow_handoff_watchdog/event_broker outbox의 claim/finalize 세션이
    #    이제 `worker_engine`(별도 소형 풀, 기본 worker_db_pool_size+worker_db_max_overflow=2+1=3)으로
    #    옮겨갔다 — **새 budget line으로 추가**해야 한다(RAW처럼 "pool 밖"은 아니지만 별개 풀이라
    #    기존 primary pool 항과 합산 불가, 독립 항으로 더해야 함).
    #    → **per_instance = (pool+overflow) + RAW(1) + (worker_pool+worker_overflow) = 4 + 1 + 3 = 8**
    #    (기존 5에서 +3).
    #    rollout-aware 산식: **2 × maxScale × per_instance + admin/migration headroom ≤ max_connections.**
    #   ① 앱 최소요구(실측): pool+overflow ≥ 4 (total 3 이면 send_message pool_timeout). ∴ pool 3/1=4 고정(밑으로 불가).
    #   ② dev(f1-micro ~25·maxScale 실측 10→PO **1** 적용 rev 01240-hkc): 2×1×8+5 = 21 ≤ 25 (여유 4 — 기존
    #      10에서 6 줄었다. maxScale 2로 올리면 2×2×8+5=37>25 → 즉시 초과, 이 풀 신설 前엔 여유 있었다).
    #   ③ prod(g1-small 100·maxScale **실측 필수**·⛔디디는 prod 접근 없어 이 값 직접 확인 불가):
    #      per_instance=8 기준 안전 상한 maxScale은 «옛 계산(per_instance=5, maxScale≤8)보다 낮아진다」
    #      — **PO/infra가 이 변경을 prod 배포 前 반드시 재검산**할 것(옛 maxScale≤8 그대로 두면
    #      2×8×8+20=148>100으로 즉시 초과 가능성). 이 워커풀을 쓰는 3개 cron 엔드포인트
    #      (/embed-backlog·/workflow-sla·/workflow-handoff-watchdog)가 prod에서 이미 Cloud
    #      Scheduler로 불리고 있다면 이 재검산이 **배포 前 필수**다.
    # ⚠️ 향후 always-on LISTEN/raw 연결 추가 시 RAW 카운트 ++ 동반(산식 누락 = 이번 false-PASS 재발).
    # ⚠️ --concurrency=80 과 별개: 풀은 DB op 점유 구간만 잡고 즉시 반납·초과분 pool_timeout 대기(실패 아님).
    db_pool_size: int = 3
    db_max_overflow: int = 1

    # PgBouncer ④: 사이드카(localhost:6432·pool_mode=transaction) 경유 여부(env DB_PGBOUNCER).
    # off(기본): 직접 Cloud SQL — 현 동작 100% 유지(사이드카 없어도 다운 X).
    # on: statement_cache 비활성(pooled conn 간 prepared statement reuse 깨짐 방지) +
    #     ⭐app-side pool 을 «충분히 크게»(인스턴스당 동시성 수용). PgBouncer 가 이 클라이언트
    #     커넥션들을 «적은 Cloud SQL 서버커넥션(default_pool_size)»으로 묶으므로 큰 앱 풀이 안전하다.
    #     ⛔2026-08-03 부하테스트 교훈(#2445): 앱 풀을 2로 «최소화」했더니 부하(200/s)에서 앱 내부
    #     QueuePool 큐잉→30s 타임아웃→92% 500(08-03 사고 재현·단 PgBouncer/Cloud SQL 은 건강했음).
    #     앱 풀은 «인스턴스당 동시성」을 정하지 PgBouncer 가 대신하지 않는다 — 최소화는 backwards고
    #     PgBouncer 도입 취지(큰 앱 풀을 안전하게)를 무력화한다. (재테스트로 실측 튜닝.)
    db_pgbouncer: bool = False
    db_pgbouncer_pool_size: int = 25   # ⭐앱 동시성 수용(크게). PgBouncer가 Cloud SQL 커넥션을 묶어 안전.
    db_pgbouncer_max_overflow: int = 10
    # story #4332 — 요청마다 «풀 체크아웃 대기 · SQL 수 · SQL 합계 ms» 로그 한 줄(app/core/request_db_timing.py). 폴링 경로 때문에
    # 양이 커서 환경 값으로만 켠다(dev 켬 · PO). 응답 헤더엔 어떤 경우에도 싣지 않는다(존재 여부 누출 · test_2261_c3).
    db_timing_log_enabled: bool = False
    # story #4864 (prod 11-09: the request pool, 20+10, was full for hours — every DB request failed after 30 s; the database showed «idle in transaction» sessions
    # of 2–15 hours and no way to tell WHO held them). Two levers, both small:
    #  · pool holder watch (app/core/pool_holders.py): a checked-out connection is written down (who · since when · the route) and a loop logs one line when one is held
    #    longer than `pool_holder_warn_sec` or the pool is ≥ 80% out — with the file:line the holding task is waiting at right now. On by default, costs two dict operations per checkout.
    #  · `idle_in_transaction_session_timeout` on the REQUEST and READ engines (not the worker pool: its advisory-lock connections are meant to stay): the database ends a session that
    #    sits inside an open transaction longer than this (ms). 0 = off. Not sent in PgBouncer mode (PgBouncer refuses unknown startup parameters).
    pool_holder_watch_enabled: bool = True
    pool_holder_warn_sec: int = 60
    pool_holder_poll_sec: int = 15
    # story 5120 (dev 12-03: 15 copies of ONE statement ran for up to 1 100 s, held 11-12 of 30 pool places and nothing could end them) — a PERSON'S request path (`get_db` · `get_read_db`) gives each of its transactions a statement time limit
    # (`SET LOCAL statement_timeout`, set at the beginning of every transaction of the session, so it survives a mid-request commit). Not the worker pool, not the internal cron / auth routes (`/api/v2/internal/…`: a cleanup that
    # deletes 200 000 rows is meant to run long), not migrations / backfills (their own connections). 0 = off. PgBouncer-safe (`SET LOCAL`, not a startup parameter).
    db_request_statement_timeout_ms: int = 30_000
    # story 5139 — the agent API-key failure ledger (`agent_auth_failure`: one row per 401, 30 000 a day on prod, nothing deleted it) keeps its rows this many days; older rows are deleted in batches by the minute
    # sweep (`/internal/cron/changes-purge`). 0 = OFF (the default: a deletion cannot be taken back, so a deploy alone deletes nothing on prod — the person who runs it sets `AUTH_FAILURE_PURGE_DAYS`). A value
    # below 1 day is off too: the two readers of the ledger look at the last 5 MINUTES (agent_auth_failure.py · command_center.py), and a typo must never reach them.
    auth_failure_purge_days: int = 0
    auth_failure_purge_batch: int = 5_000  # rows one sweep deletes at most (one short statement; a backlog is taken down a batch a minute)
    db_idle_in_txn_timeout_ms: int = 900_000  # PO 11-09: 15 min — the zombies of 11-09 were hours old, and a few legitimate request paths (SSE backfill · direct webhook fan-out · request-pool cron) can sit past 5 min
    # story #4867 — background work that takes a REQUEST-pool place per piece is let through `limit` at a time (app/core/bounded_gate.py; 0 = no gate). Nothing is dropped: the rest wait their turn.
    pg_notify_max_concurrent: int = 4  # one org-wide event = one pg_notify per member (a 40-member org took 30 of 30 places at once)
    au_metering_max_concurrent: int = 2  # one AU metering task per agent API request (its own connection + an org-wide advisory lock)
    tool_call_recording_max_concurrent: int = 2  # one tool-call recording task per agent tool-call request (its own connection)
    # story #4336(PO 04:52Z) — 발행 명령 워커 틱 예산 = min(스케줄러 시한, 이 서비스의 요청 시한) − 여유(publication_command.py).
    # 요청 시한은 배포가 Cloud Run `--timeout`과 같은 값을 넣는다(cloudbuild `_BACKEND_TIMEOUT`). 모르면 보수적으로 300(옛 prod 값).
    backend_request_timeout_seconds: int = 300
    # 스케줄러 시한은 infra/cloud-scheduler/jobs.json publication-commands.attempt_deadline과 같아야 한다(테스트 고정).
    publication_worker_scheduler_deadline_seconds: int = 1800

    # story #2461(§6 봉합③ part2, PO 승인 2026-08-05): worker_engine(app/core/database.py)
    # 전용 풀 크기 — 위 db_pool_size 산식 갱신 주석 참조(신규 budget line, prod 재검산 필요).
    worker_db_pool_size: int = 2
    worker_db_max_overflow: int = 1

    # JWT
    jwt_secret: str = ""

    # story 5216 (S4a) — the ONE `Origin` a request of a gateway session must carry (the web port's own origin, as the gateway writes it for the upstream); empty = no gateway session is accepted at all
    gateway_upstream_origin: str = ""

    # story #4825 (공개 2-②, 로컬 모드 로그인) — the desktop app's embedded server mints the owner's first session with this per-install secret
    # (`POST /api/v2/auth/local-bootstrap`, loopback only). Hosted deployments must never carry it: `is_embedded` is the single switch, and the
    # route exists only when it is on. The value is never logged or printed.
    local_bootstrap_secret: str = ""

    # story 5025 (C1 · contract v1.2 §3 · §5) — the key the server SIGNS a computer's phone capabilities with (Ed25519). `capability_signing_key` is a 32-byte seed, base64url (never logged); `capability_signing_key_file` is a
    # file that holds the same (a self-run server: the data folder, mode 0600). Neither set → the capability road is OFF on this server (no `attest_keys`, no pull, no push: a host sees an older server). NEVER the JWT secret,
    # the local-bootstrap secret or the repository-signing secret. `capability_retired_keys` = comma-separated seeds of keys that were replaced: kept only to sign the ROTATION DOOR (a retired key says «the new key is mine
    # to hand on»). `capability_epoch` rises only with a key swap or a recovery (a host's high-water mark is the pair (epoch, serial)).
    capability_signing_key: str = ""
    capability_signing_key_file: str = ""
    capability_retired_keys: str = ""
    capability_epoch: int = 1

    # story 5023 (B2-2 a) — a WORKSPACE SERVER (the headless Linux host) asks for the first-owner rule: with no owner a sign-up needs the setup code, once an owner exists sign-up is closed to everybody but an invited e-mail
    # (`app/services/server_owner_setup.py`). Off by default and only ever on an embedded install (`is_embedded`): the desktop app and a hosted deployment keep their sign-up exactly as it is.
    server_owner_setup: bool = False

    # story 4826 (공개 2-③ (나)) — the app's own server runs the scheduled jobs itself (`app/services/embedded_timers.py`), in-process, instead of a cloud scheduler.
    # On by default (`is_embedded` still decides WHERE it can run: only the app's own server); the test configuration (tests/conftest.py) turns it off, and the
    # one test that checks the lifespan turns it back on. An explicit setting, not a look at whether pytest is running.
    embedded_timers_enabled: bool = True

    # story #3259(지원v1·1경계) — Support Gateway 위임 토큰 서명 시크릿. jwt_secret과 **의도적으로
    # 분리**(별도 값) — 이 시크릿이 유출돼도 fleet JWT_SECRET과는 무관(반대도 동일). Support
    # Gateway는 이 시크릿의 검증만 하고 jwt_secret은 아예 모른다(support-gateway/app/config.py).
    support_gateway_token_secret: str = ""
    support_gateway_token_ttl_seconds: int = 300

    # story #3279(지원v1·후속) — 운영자 회신 배달(backend→support-gateway). escalation_events
    # 배달(gateway→backend, backend_escalation_events_url은 support-gateway 쪽 설정)의 반대
    # 방향 — support-gateway/app/routers/operator_replies.py의 절대 URL. 미설정 시 배달을
    # 정직하게 skip한다(app/services/operator_reply_delivery.py).
    support_gateway_operator_reply_url: str = ""

    # story #183fe7a5(지원v1·후속) — 게이트 해소(approve/reject) → gateway
    # SupportEscalation.status 동기화(콜백, backend→support-gateway, operator_reply_url과
    # 같은 방향·다른 aud). support-gateway/app/routers/escalation_resolution.py의 절대 URL.
    # 미설정 시 동기화를 정직하게 skip(app/services/escalation_resolution_delivery.py) — 이
    # 자체가 approve/reject 자체를 막지 않는다(best-effort, AC3).
    support_gateway_escalation_resolution_url: str = ""

    # story #3263(지원v1·5에스컬레이션) — 트랜잭셔널 메일의 "즉시 고객센터로 문의" 문구가
    # 실재하지 않는 표면(고객센터)을 가리키던 fiction 정정. 위젯(story #3260)이 dev에만 떠
    # 있고 prod는 아직 미노출(NEXT_PUBLIC_SUPPORT_WIDGET_ENABLED)이라, 메일 카피가 위젯
    # 승격보다 먼저 prod에 나가면 "가리키는 표면이 고객 화면엔 없는" 새 fiction이 재발한다.
    # 이 플래그를 위젯 플래그와 **같은 cloudbuild SSOT·같은 승격 커밋**으로 묶어 순서를
    # 사람 기억이 아니라 구조로 보장한다(페드루 PO 확定, 2026-08-31) — false(기본값·prod)면
    # 지시문 자체를 지운다("발신 전용" 안내로 대체), true(dev·prod 승격 시)면 위젯을 가리킨다.
    support_contact_surface_widget: bool = False

    # story #3263(지원v1·5에스컬레이션, 페드루 PO 확定 2026-08-31) — 에스컬레이션 게이트/DM의
    # requester. 고객 org_member를 moonklabs 스코프 Gate/Conversation에 그대로 꽂으면 org
    # 경계 위반(신원 오염)이라 기각됐다(Gate·ConversationParticipant는 단일 org 스코프).
    # approver(PO) 겸용도 "요청자를 잘못 기록"이라 기각. 정본=moonklabs org 안의 "Sprintable
    # 지원" 에이전트 멤버(제품이 실제로 티켓을 상신하는 실체 — 거짓 없는 서사, PO와 별개라
    # 자기승인도 아님). PO가 운영 액션(POST /api/v2/team-members)으로 이미 생성(dev,
    # 2026-08-31) — 값은 그 **team_members.id**(agent 멤버는 org_members 행이 아예 없다 —
    # member_resolver.py::resolve_member의 "휴먼=org_member.id / 에이전트=team_member.id"
    # 통합 신원 계약 그대로, 별도 변환 불요). 미설정이면 에스컬레이션 배달을 정직하게
    # skip한다(SupportEscalation 행 자체는 그대로 보존 — support-gateway 쪽과 동일한
    # "배달 실패는 원본 기록을 막지 않는다" 원칙).
    support_escalation_requester_member_id: str = ""
    # story #3263 — 게이트/DM이 실릴 moonklabs org/project. slug로 참조(환경별 UUID가 달라도
    # 안정적 — organizations.slug/projects.slug가 전역·org-scope 유일 SSOT).
    support_escalation_target_org_slug: str = "moonklabs"
    support_escalation_target_project_slug: str = "sprintable"
    # story #3263 — 지정 결재자(designated_approver_id). v1은 PO(페드루) 1인 — "고객 문의
    # 에스컬 카드가 전부 선생님 결재함에 꽂히면 안 된다"(PO 확定) — org owner/admin은 결재
    # 자격 자체는 그대로 있되(dispatch_approval_request_cards 기존 관례) 액션 카드는 이
    # 1인에게만. 페드루군도 agent 멤버(email 축 없음)라 이메일 해소 대신 team_members.id를
    # 직접 주입(PO 본인 지시, 2026-08-31 — email 방식보다 견고).
    support_escalation_approver_member_id: str = ""

    # story #4341 — 플랫폼 운영 알림(결제 늦은 성공 무효 · 확정 환불 실패 · 발행 예산 밖)을 받는 운영 대화 id. 빈 값 = 미설정 →
    # 알림은 «전달 안 됨»(not_configured)을 돌려주고 pending으로 남아, 값이 들어오면 재시도가 보낸다(거짓 성공 0).
    # 조직은 그 대화 행에서 읽는다(따로 적지 않는다 — 두 값이 어긋날 자리를 만들지 않게).
    ops_alert_conversation_id: str = ""

    # CORS (쉼표 구분 origins, Cloud Run 환경변수 CORS_ORIGINS로 주입)
    cors_origins: str = "http://localhost:3000,http://localhost:3108,https://app.sprintable.ai"

    # App
    app_env: str = "development"
    debug: bool = False

    # OAuth — Google (story #2155: GitHub 로그인 제거 — GitHub App/봇 연동과는 무관, :209 참조)
    google_client_id: str = ""
    google_client_secret: str = ""
    # OAuth — Apple(story #3118, App Store Guideline 4.8 — 서드파티 로그인 제공 앱은 동등
    # 프라이버시의 Sign in with Apple 병행 필수). Google과 달리 client_secret이 고정 문자열이
    # 아니라 이 3개 값(Team ID·Services ID·Key ID+개인키)으로 매 요청 ES256 서명 JWT를
    # 생성해야 한다(_apple_client_secret_jwt() 참고) — apple_team_id는 apple-app-site-
    # association 라우트에 이미 실린 기지값(JN798BC4KC)과 동일해야 한다(선생님 확認 済).
    apple_team_id: str = ""
    apple_services_id: str = ""  # OAuth client_id로도 쓰인다(Apple 용어=Services ID).
    apple_key_id: str = ""
    apple_private_key: str = ""  # SIWA Key .p8 파일 내용 그대로(PEM, ES256 개인키).
    # Next.js 프론트엔드 URL (OAuth redirect_uri 조합용)
    app_url: str = "http://localhost:3000"
    # story #3583-BE(Phase2·마케팅운영, 페드루 PO 確定 2026-09-06) — GA4 측정 연결
    # OAuth. 이 백엔드 자신의 URL(Cloud Run 서비스 URL 등) — Google이 이 값+
    # "/api/v2/measurement-connections/ga4/callback"으로 직접 리다이렉트한다
    # (github_integration.py::install_callback과 동형 — FE BFF 콜백 라우트 0,
    # `app_url`은 프론트 도메인이라 이 자리에 못 쓴다). Google Cloud Console에
    # 이 정확한 콜백 URL을 리다이렉트 URI로 등록하는 것은 이 스토리 밖(analytics.
    # readonly 스코프 동의화면 검수와 같은 PO/사람 항목).
    backend_url: str = ""
    # story 4796 — the public address of this API (scheme + host [+ port], no path): the origin that links which are STORED or handed to other parties are built from
    # (the public link of a published hosted-site post, the `web_origin` of device-proof challenges). Empty = the request's own host, as before. The request's host is not
    # a public address: behind the VM's pass-through front door it is the Cloud Run host (the door sets `Host` to it), and on the VM it is whatever the front door passes.
    # The dev pipeline sets it from `_FASTAPI_URL` (the one switch, RUNBOOK §9); a bad value stops the app at start-up (the new revision never becomes ready).
    public_api_url: str = ""

    # EE / SaaS gating
    license_consent: str = ""

    # story #2777(E-ADMIN-REDESIGN·결제 운영) — 어드민 처리 액션(빌링 재시도·사용권 부여)의
    # SA ID-token 인가 레인. backend-dev/prod는 IAP 뒤가 아니라 공개 run.app 직결 서빙(PO
    # 실측 2026-08-18) — internal-api의 agent-lane(SA ID token+allowlist)과 동형 패턴만
    # 이식, IAP 검증은 없음. audience 미설정=fail-closed(503, dependencies/admin_auth.py).
    admin_operator_audience: str = ""
    # 콤마 구분 SA 이메일 allowlist. 미설정=fail-closed(빈 allowlist는 아무도 통과 못 함).
    admin_operator_allowlist: str = ""

    # story #2777 — 어드민 mutation(빌링 재시도·사용권 부여)의 PROD 완전차단 하드가드가
    # 읽는 배포 환경 신호. 기존에 이 앱이 읽는 "지금 dev/prod 어디" 신호가 전무했다(그라운딩
    # 확認 — K_SERVICE는 "Cloud Run 위"만 판별, dev/prod 구분 불가). cloudbuild.yaml의
    # 기존 `_DEPLOY_ENV` 치환을 이 env var로 처음 배선한다(dev-safe 기본값 "dev").
    deploy_env: str = "dev"

    # E-EVENTBUS: dev=true, prod=false (기존 웹훅 병행 운영)
    eventbus_enabled: bool = False

    # story #4397 — send push notifications to a person's devices across their orgs (push_devices.user_id), instead of only
    # the devices last registered in the notification's org. Env PUSH_DEVICES_BY_USER. Default off; dev and prod on (cloud-build.yml) — prod was held until
    # the app build that unregisters on /login and re-registers on an account change was out (store builds with mobile 168, 10-25).
    push_devices_by_user: bool = False

    # E-ARCH S1(2026-07-21, 선생님 "가자" 승인 — 채팅 5초 지연/#2074 근본): REST(api)와
    # 실시간(SSE/LISTEN)이 같은 Cloud Run 서비스에 있어 인스턴스 기아(콜드스타트 경합)로
    # 서로를 굶기던 구조를 분리하는 1단계. 이 플래그를 끄면 이 인스턴스는 pg_pubsub LISTEN을
    # 전혀 시작 안 함(RAW_LISTEN 커넥션 소비 0) — api 서비스에 false, 신규
    # sprintable-realtime-{env} 서비스에 true로 배선한다(같은 이미지, env만 다름).
    # default=True(무회귀) — 명시적으로 끄지 않는 한 기존 단일서비스 배포와 동일 동작.
    pg_listen_enabled: bool = True

    # E-ARCH S2(story #2078·설계 오르테가군 판정 2026-07-21): PG NOTIFY 옆에 Redis(Memorystore)
    # dual-publish를 shadow로 추가하는 단계. default=False(무회귀) — Memorystore 인스턴스가 아직
    # 없어도(PO lane·1단계 abort-0 실측 확認 후 배선 예정) 이 PR 자체는 아무 동작도 안 바꾼다.
    # 켜져도 PG NOTIFY가 여전히 authoritative(dispatch는 PG 경로만 사용) — Redis는 realtime
    # gateway의 shadow-consume 비교용(지연·중복률 측정)이라 유실돼도 정합성 영향 0
    # (agent_gateway.py의 acked_seq DB 재조회 패턴과 동형 근거 — 오늘 세션 교차검증 완료).
    event_broker_redis_dual_publish_enabled: bool = False
    redis_url: str | None = None  # Memorystore 연결 문자열(공유 — event_broker + RedisRateLimiter). flag on인데 None이면 경고 로그만(fail-safe).

    # E-ARCH S2 근본 정정(2026-07-21, 착수 전 확認 — shadow-consume은 "도달" 관측이지 "전달"이
    # 아니었다): 원래 redis_consume_loop(구 redis_shadow_consume_loop)은 로그만 남기고
    # publish_event()/_push_to_agent()를 호출 안 했다 — 그 상태에서 PG_LISTEN_ENABLED=false로
    # LISTEN을 걷으면 Redis 발행은 되는데 아무도 안 받아 실시간이 전면 정지했을 것. 이 플래그가
    # 켜지면 그 loop이 실제로 SSE 큐까지 전달한다(self-skip 포함, pg_pubsub._dispatch_received
    # 와 동형). default=False — event_broker_redis_dual_publish_enabled만으로는 여전히 관측만
    # (무회귀). ⚠️event_broker_outbox_enabled와 동시에 켜지 말 것 — outbox 발행분은
    # instance_id가 없어 self-skip이 안 돼 중복 dispatch 위험(3b에서 해소 예정).
    event_broker_redis_dispatch_enabled: bool = False

    # #2120(E-ARCH 근본, 2026-07-22): chat_presence "working" 저장을 instance-local in-memory →
    # Redis 공유로 전환하는 롤아웃 게이트. off(기본)=현 in-memory 경로 그대로(무회귀). on이라도
    # redis_url None/Redis 다운 시 in-memory 로 fail-open(presence=non-critical UI degrade). 롤백=off.
    presence_redis_enabled: bool = False

    # #2120 AC2(2026-07-22): online liveness(30s SSE-틱 hot-path DB write)를 Redis TTL 키로.
    # §2 presence_redis_enabled 와 **독립** kill switch — AC2 롤백이 검증완료 §2(working)를 끄지
    # 않게. AC2는 disconnect 판정·reachability(메시지 배달 경로)까지 건드리므로 격리 필수. 기본 off.
    presence_online_redis_enabled: bool = False

    # #2121(E-ARCH, 2026-07-22): SSE 연결 카운터(429/503)를 Redis ZSET lease(TTL 자가회수)로. process-local
    # 카운터가 멀티인스턴스서 부정확 → 429/503 오발. 독립 flag(#2120 교훈·롤백이 presence/§2 안 끔). 기본 off.
    # off/Redis 다운 → 기존 in-process 카운트로 폴백(fail-open·연결 거부 안 함).
    sse_lease_redis_enabled: bool = False

    # story 4791(INFRA-DIET ⑥): 에이전트 스트림의 «수신자 하나·인계» 임대(`perkey:<agent>`)를 Redis가 없을 때 Postgres 행으로.
    # Redis 임대가 켜져 있으면 쓰지 않음(그쪽이 주경로·상태 갈라짐 방지). 끄면 예전 동작(인스턴스별 메모리) — 롤백 스위치.
    sse_lease_pg_enabled: bool = True

    # #2122(E-ARCH, 2026-07-22): fanout(특히 wake_agent)을 Redis 백플레인에 태워 크로스-인스턴스 배달.
    # 현재 wake_agent 는 pg_notify 직접(event_broker 우회)이라 GCE(PG_LISTEN=false)서 타노드 미도달 +
    # __wake__ 마커가 event_type 에만 있어 브리지(_push_to_agent=data만 큐잉)서 유실 = 크로스노드 wake 이중 파손.
    # fix = event_broker.publish + __wake__ 를 data 에. 독립 flag(#2120/#2121 교훈·롤백 격리). 기본 off=현 동작.
    fanout_wake_redis_enabled: bool = False

    # #2122 cutover 셀렉터: 크로스-인스턴스 dispatch 백플레인을 하나로 강제(중복배달 차단). PG listen 과
    # Redis consume 브리지는 구조 동일 — 둘 다 dispatch 하면 같은 이벤트 2회 배달. ""(미설정)=기존 플래그서
    # 파생(충돌 시 redis 우선+ERROR)·"pg"|"redis"=명시 강제. "잘못된 상태를 표현 불가능하게"(불린 2개 대신 enum).
    realtime_backplane: str = ""

    # 그룹(비-DM) 대화에서 에이전트는 «부른 말만» 받는다(story #2603 P0의 기본계약) — 기본 ON(story 5030).
    # 8-13 핫픽스(#3008)가 이 기본을 껐던 까닭(불균일 · 아래)을 5030이 걷었다: 에이전트 생성 때 «global/sse/all»
    # 설정 행을 명시로 심어(notification_preference_defaults) 그 행이 이 기본보다 앞서 모든 말을 받았고(심은 행이
    # 없는 에이전트만 막혀 «일부만 막힘»), 이벤트 알림은 부르지 않고 방에 실렸다. 이제 심기를 멈췄고 심은 값은
    # 이관으로 걷었으며 알림은 받을 에이전트를 명시로 부른다. 이 값은 비상 스위치로만 남긴다 — False면
    # agent group도 all(사전 #2603 동작).
    agent_group_default_mentions: bool = True

    # E-ARCH S2 정리(2026-07-21, LISTEN 제거 완료 후 발견): redis_consume_loop task 생성이
    # event_broker_redis_dual_publish_enabled 하나로만 게이트돼 있었다 — dual_publish(발행,
    # 모든 인스턴스가 필요)와 consume(구독+dispatch, SSE를 실제로 서빙하는 서비스만 필요)
    # 역할이 뒤섞여, api(SSE 미서빙)도 불필요하게 Redis 구독을 유지했다(낭비 + shadow 비교
    # 로그 노이즈 — api는 LISTEN이 없어 PG 도착 기준점이 영원히 0이라 항상 "redis-only"로
    # 오독될 수 있는 상태였다). default=True(무회귀) — realtime이 이미 이 loop로 실 dispatch
    # 중이라 default를 False로 하면 재배포 시 실시간이 끊긴다. api 쪽만 GHA per-env override로
    # false 배선(story #2078 PG_LISTEN_ENABLED durable 분리·PR #2364와 동일 패턴).
    event_broker_redis_consume_enabled: bool = True

    # #2158(E-ARCH, 2026-07-24): DB row 없는 transient push(conversation.read·presence·
    # conversation.working 등 `_push_to_agent()` 직접호출 B계열)가 SSE 재연결 공백(실측
    # 359~427ms)에 `_agent_connections` 큐 부재로 조용히 영구유실(pushed=False, 재시도/DB잔존
    # 없음) — 까심 2회 독립 라이브 재현. DB row화 대신(hot-path 부하 재적재 회피, #2123 유지)
    # Redis ZSET에 짧은 TTL(기본 30s — sse_transient_replay.py 참조) 재생 버퍼를 둔다.
    # default=False(무회귀) — off/redis_url 미설정/다운이면 기존 동작(유실)과 동일, 새 실패
    # 모드 0(presence/lease와 동형 fail-open 철학).
    sse_transient_replay_enabled: bool = False

    # E-ARCH S3(story #2078) 3a단계: `event_outbox` row insert를 EventBroker.publish()에 추가로
    # 얹는다(호출 타이밍은 안 바뀜 — 여전히 caller commit 이후, 별도 짧은 트랜잭션이라 아직 진짜
    # atomic outbox는 아님). default=False(무회귀) — 켜지기 전엔 OutboxEventBroker가 inner
    # (DualPublishEventBroker) 동작만 그대로 위임한다. outbox_dispatcher_loop 도 이 플래그로
    # 게이트(꺼져 있으면 realtime gateway에서 폴링 task 자체를 안 만든다).
    event_broker_outbox_enabled: bool = False

    # E-L2 휴리스틱 트리거 워커. default-off — 명시 활성화 전엔 lifespan task 미생성(무동작).
    # advisory_lock=on이면 멀티인스턴스 중 pg_try_advisory_lock holder 1개만 poll/evaluate.
    l2_trigger_enabled: bool = False
    l2_trigger_advisory_lock: bool = False
    # S8 운영 config(안전 rollout). 모두 기본값=무제약/무필터.
    l2_trigger_disabled_types: str = ""  # CSV — 비활성화할 trigger_type(예 "velocity_spike,scope_creep")
    l2_trigger_org_allowlist: str = ""  # CSV org_id — 비면 전 org, 지정 시 해당 org만 발사
    l2_trigger_max_wakes_per_org_per_hour: int = 0  # >0이면 org 시간당 wake 상한(초과 skip), 0=무제한

    # E-H1 머지 verdict 게이트(report-done merge·board in-review→done 직접 PATCH). default-off —
    # 팀 워크플로 경로라 켜면 trust None일 때 done이 전부 보류돼 team stall. 실 enable은 S10 E2E+
    # 접는조건 後 의도적으로. allowlist 지정 시 해당 org만 게이트(점진 rollout).
    h1_merge_gate_enabled: bool = False
    h1_merge_gate_org_allowlist: str = ""  # CSV org_id — 비면 enabled 시 전 org, 지정 시 해당 org만
    # advisory(B): set 시 게이트 eval + decision/gate row/metrics는 기록하되 →done 차단(409/202)을
    # 면제(done 통과·관측만). cold-start 동안 coverage/우회율/seed 데이터 계속 쌓되 고마찰 차단은 면제.
    # 정책은 A(human-only enforcing)·advisory는 개발/관측용 임시 모드(미설정=enforcing 보존).
    h1_merge_gate_advisory: bool = False

    # SPR-13: org 생성의 email verification 요구 스위치. 기본 True(호스티드/prod 동작 보존).
    # 이메일 provider(RESEND_API_KEY) 미설정 셀프호스트는 인증 메일이 콘솔 폴백이라 org 생성이
    # 영구 403(온보딩 데드엔드) — compose 가 False 로 내려 fresh 설치를 통과시킨다.
    require_verified_email_for_org_create: bool = True

    # E-HITL-GATING S-GATE-2: config 게이트 집행 활성(default-off·dev allowlist 점진 rollout·무회귀).
    # off면 enforce_gate 미동작(기존 done/merge 무변경). allowlist 비면 enabled 시 전 org, 지정 시 해당 org만.
    gate_config_enforce_enabled: bool = False
    gate_config_enforce_org_allowlist: str = ""  # CSV org_id

    # E-DG S18(P0-5): Decision Gate line engine 안전 롤아웃 control. default-off — 미설정 org 는
    # 라이브 100% 무영향(엔진 미진입). enabled+allowlist(비면 전 org) org 만 runtime mode 로 활성.
    # mode = off|shadow|advisory|enforcing(per-line config rollout_mode 와 min 으로 결합=보수적 ceiling).
    # circuit breaker(P0-1)가 engine failure 다발 시 org 를 advisory 로 자동 강등(보드 freeze 방지).
    decision_gate_line_enabled: bool = False
    decision_gate_line_org_allowlist: str = ""  # CSV org_id — 비면 enabled 시 전 org, 지정 시 해당 org만
    decision_gate_line_mode: str = "off"  # off|shadow|advisory|enforcing(기본 off)

    # E-MEMBER-SSOT AC2-3: 신원 해소를 anchor(members+member_identity_aliases) 기반으로 전환하는
    # shadow 플래그. off(기본)=레거시 resolver(org_members/team_members). on=anchor resolver.
    # 라이브 cutover는 AC3-1 — 여기선 shadow(parity 검증용), 기본 off라 실 read 경로 무변경.
    member_ssot_resolver_shadow: bool = False

    # E-MEMBER-SSOT AC3-1: API key 인증을 canonical members.id로 cut하는 플래그.
    # off(기본)=team_members 경로(레거시), on=members 경로. ⚠️ 전 에이전트 통신 생명선이라
    # 머지 후에도 off 기본 — 실 에이전트 무중단 실증 후 단계적 on.
    member_ssot_apikey_cut: bool = False

    # 908075db 단계1: _build_app_metadata de-fallback. off(기본)=기존 추측 fallback 거동 100% 유지.
    # on=명시 의도(switch target / 저장된 last_project_id)에 has_project_access(35a0691e grant-aware) 있으면
    # 그 project를 존중(가장-오래된-team_member 추측 skip). 단계1은 명시존중 분기만 추가 — 추측 fallback과
    # side-effect(last_project_id 덮어쓰기)는 단계2서 제거. flag off=거동 무변경(회귀 0), gcloud 무관.
    build_app_metadata_defallback: bool = False

    # Polar Billing SDK
    polar_access_token: str = ""
    polar_sandbox: bool = True  # dev=True(sandbox), prod=False
    polar_webhook_secret: str = ""  # HMAC signature 검증용

    # 결제②-C0(story #2491): Toss Payments — 원화 정기결제(빌링키) 어댑터(TossAdapter, story C1~).
    # provider = 통화의 함수(원화→Toss·달러→Polar, billing-arch-modular-pg-ledger-v0-1 §2) — polar_*와
    # 동형 패턴. dev는 Secret Manager에 TOSS_PAYMENTS_SECRET_KEY_DEV 등으로 등록·Cloud Run env
    # TOSS_PAYMENTS_SECRET_KEY(이 필드명 대문자화)로 secretKeyRef 매핑(PO, 2026-08-06 — 인프라 lane,
    # DATABASE_URL_DIRECT/GITHUB_APP_CLIENT_SECRET 등과 동일 바인딩 컨벤션). prod(live_*)는 정식출시
    # 확認 전까지 미배선 — 값이 비어 있으면 PolarAdapter의 "토큰 없으면 mock" 분기와 동형으로 TossAdapter
    # 도 fail-safe해야 한다(C1 구현 시 준수).
    toss_payments_secret_key: str = ""
    # story #4335 AC4 — dev 라이브 검증용 «느린 Toss»: 청구가 Toss에서 끝난 뒤 응답을 이만큼 늦게 돌려받는다(응답 뒤 작업이 결론을
    # 늦게 내는 판 → 조회 대사가 order_id로 완료를 확정하는지 본다). 기본 0(끔) · prod 배포에선 값과 무관하게 무시.
    toss_test_charge_response_delay_seconds: float = 0.0
    toss_payments_client_key: str = ""
    toss_payments_crypto_key: str = ""
    toss_merchant_id: str = "bill_sprint1d9"  # 비민감 — Secret Manager 대상 아님(PO 확認)

    # 결제②-C4(story #2495): Toss 웹훅(BILLING_DELETED 등 보조 이벤트) HMAC 서명 검증
    # 시크릿 — PolarAdapter의 polar_webhook_secret과 동형. 미설정이면 TossAdapter.
    # verify_webhook이 dev 한정으로 통과(경고 로그) — 해당 write가 멱등이라 안전한 폴백.
    toss_webhook_secret: str = ""

    # 결제②-C1(story #2492): org_billing_keys.encrypted_billing_key 암호화 키(들).
    # MultiFernet 회전 지원 — 콤마구분 다건, **맨 앞이 암호화에 쓰이는 현재 키**(나머지는
    # 복호 전용으로만 남아 옛 값 복호 유지). PO 결정(2026-08-07): 같은 신뢰모델(Toss 시크릿
    # 키도 이미 Secret Manager 단일값으로 앱이 읽음)이라 KMS/HSM 대신 Fernet — 신규 의존성 0
    # (cryptography는 python-jose[cryptography] 경유로 이미 설치돼 있음). 빌링키는 PG 발급
    # 토큰(원본 카드 아님)이라 PCI상 HSM 강제도 없음. 평문은 charge 호출 그 순간에만 메모리에
    # 존재해야 한다 — 로그·API 응답·DB 어디에도 남기지 않는다(app/services/billing_key_crypto.py).
    org_billing_key_encryption_key: str = ""

    # story #3373(Phase1·마케팅운영) — channel_connections.encrypted_*(OAuth 토큰) 암호화
    # 키(들). org_billing_key_encryption_key와 동일 패턴(MultiFernet 회전, 콤마구분)이지만
    # 독립 시크릿 — 결제 키 회전이 채널 토큰에 영향 주지 않는다(도메인 분리, PO 확定).
    channel_credential_encryption_key: str = ""
    # OAuth state(CSRF+org 바인딩+PKCE verifier+nonce+TTL) 서명 키 — github_app_state_secret과
    # 동형(별도 시크릿, auth.py의 로그인용 OAuth state 키와 분리·그라운딩 §9 "기본=분리" 확定).
    channel_oauth_state_secret: str = ""

    # story #4101(#4095 그라운딩 doc c65ce586 §3-4·PO Q②병렬 확定, 2026-09-21) —
    # org_generation_connectors.credentials(고객 소유 생성 모델 provider 자격) 암호화 키.
    # channel_credential_encryption_key와 완전히 독립된 시크릿(도메인 분리 원칙 — 발행 채널
    # 토큰 회전이 생성 커넥터 자격에 영향을 주지 않고 그 반대도 마찬가지). 같은 MultiFernet
    # 회전 패턴(콤마구분 다건).
    generation_connector_credential_encryption_key: str = ""
    # Threads(Meta) 서버 OAuth의 앱 id/secret은 env var가 **아니다**(페드루 PO 정정
    # 2026-09-03 08:40Z, 블루프린트 §8) — 조직별 자격은 channel_app_credentials 테이블,
    # SaaS 기본 공용 앱 자격은 platform_settings.threads_platform_app_id/
    # encrypted_app_secret(어드민 관리, app/services/channel_app_credentials.py의 3단
    # 우선순위 참고). 여기 Settings에는 대응 필드가 없다 — 만들지 않는다(선생님 결정③,
    # "코드 배포 없이 바뀌어야 하는 값은 env var 금지" 원칙 그대로 적용).
    # 페드루 PO 리뷰(2026-09-03 07:26Z·07:56Z) — Threads의 PKCE(code_challenge) 수용 여부가
    # 문헌상 미확認이라, 실왕복에서 Meta가 거부하면(threads_oauth.py 참고) 재배포 없이 끄는
    # 자리. 기본 True(PKCE 시도) — dev 실왕복 검증에서 거부되면 False로.
    threads_pkce_enabled: bool = True

    # story 194acb63(Phase0 결함·S8 후속, 배포 11 실측) — 발행된 글의 "공개 URL"(S8 상세
    # 화면)이 백엔드 자기 주소(+public_key 쿼리)로 새던 결함의 근본 원인: 랜딩 베이스가
    # env가 아니라 org별 site 커넥터 설정에만 있어(오늘은 어느 org도 등록 안 함) 항상
    # API 주소로 폴백했다. deploy SSOT(cloudbuild.yaml)로 배선하는 전역 기본값 — 미설정
    # 이면 이 URL을 아예 안 만든다(null, 화면은 「—」·지어내지 않는다, AC1). site 커넥터
    # (조직별 재정의)는 `_resolve_public_url`(발행 액션 자체의 URL, 이 결함 범위 밖)이
    # 여전히 우선한다 — 이 설정은 S8 표시 전용의 별도 해소 경로다.
    public_site_base_url: str = ""

    # E-H1-S6: GitHub webhook(PR/CI verdict 캡처) HMAC 검증 시크릿. 미설정이면 webhook 거부(inert).
    github_webhook_secret: str = ""

    # E-GHAPP Bot-S: GitHub App(봇) — per-org 설치/링킹. user-login OAuth(github_client_id/secret)와
    # 별개 credential. private key 는 Secret Manager only(env 는 dev/local fallback·로그 노출 0).
    github_app_id: str = ""                  # GitHub App numeric id (installation 토큰 API 경로용)
    github_app_client_id: str = ""           # App client ID — JWT `iss`(현 권장)
    github_app_client_secret: str = ""        # App OAuth client secret — install callback user-token 교환(소속 검증)
    github_app_slug: str = ""                # 설치 URL: github.com/apps/<slug>/installations/new
    github_app_private_key: str = ""         # PEM. dev/local fallback only — prod 는 Secret Manager
    github_app_private_key_secret: str = ""  # Secret Manager resource name (prod 우선 소스)
    github_app_state_secret: str = ""        # 설치 callback state(CSRF+org+nonce+TTL) 서명 키
    # Bot-M.2: App 웹훅 HMAC 시크릿(legacy github_webhook_secret 과 분리). 미설정=app-source inert.
    # github_webhook_secret 과 동일값(misconfig)이면 app inert + startup warning(legacy 무회귀 보존).
    github_app_webhook_secret: str = ""

    # S-COMM-07: 에이전트 inbox webhook HMAC 검증 시크릿
    agent_inbox_webhook_secret: str = ""

    # story #3815(Phase3·3-5 PR2, 페드루 PO 確定 2026-09-12) — YouTube 종량 quota는
    # 조직별이 아니라 **플랫폼 전체**(우리 GCP 프로젝트가 Google에 공유하는 단일
    # 일일 예산) 축이라 org_content_rules(조직별 규칙) 재사용 대상이 아니다. 정식
    # 정착지는 platform_settings(어드민 관리, 하드코딩·env 금지 원칙)이지만 그
    # 테이블은 sprintable-admin(별도 레포)의 write UI가 있어야 실제로 조정 가능—
    # 이 PR은 백엔드 단독이라 페드루 PO 明示("env/규칙 조정 가능")대로 env로 연다.
    # ⚠️미확認 — 실제 YouTube Data API v3 quota 비용표(지식 컷오프 2026-01 기준
    # 최선 추정: 일일 10,000 unit·videos.insert=1,600·videos.list=1)는 재확認 대상.
    youtube_quota_daily_limit_units: int = 10_000
    youtube_quota_cost_insert_units: int = 1_600
    youtube_quota_cost_list_units: int = 1
    # API 규정 감사 미완=업로드 강제 비공개(페드루 PO 決定②) — 우리 앱의 등급
    # 자체(고객 자격 아님)라 이 값도 플랫폼 축. True(기본, fail-closed)=감사 미완
    # 가정 — 실 감사 통과 뒤 이 env를 False로 바꾼다(재배포 필요, platform_settings
    # 이관 전까지의 임시 조치임을 명시).
    youtube_api_audit_incomplete: bool = True

    # Rate limiting (E-OA1:S5)
    rate_limit_backend: str = "memory"  # "memory" | "redis"
    # ⚠️ story #2078 핫픽스(2026-07-21, Memorystore 배선 직전 PO가 발견): 이 필드가 원래 여기
    # `str = "redis://localhost:6379/0"`로 별도 선언돼 있었다 — event_broker용 `redis_url`
    # (위 line 98, `str | None = None`)과 이름이 같아 파이썬 클래스 바디에서 나중 선언이 이겼다
    # (Pydantic 필드 shadowing). 실제 `settings.redis_url` 기본값은 이 truthy localhost
    # 문자열이었고, event_broker.py의 "None이면 fail-safe skip" 체크가 여기 가려져 한 번도
    # 안 걸렸다(PR #2363에서 신설한 필드가 죽어있던 상태). 단일 필드로 통합 — event_broker와
    # RedisRateLimiter가 같은 Memorystore 인스턴스 하나를 봐야 맞고, rate_limit_backend="redis"
    # 인데 redis_url이 None이면 aioredis.from_url(None)이 명시적으로 실패하는 게 조용한
    # localhost 오접속보다 낫다.

    # E-AUTH-REBUILD M2 Phase 1(story b07ad526·doc firebase-auth-identity-platform-migration-poc
    # §10.1): Firebase Auth/Identity Platform 이행 플래그. 전부 default off — Phase 1 스키마+검증기
    # 구현은 이 플래그들 뒤에서 dead code로 존재(prod 무영향). LEGACY_AUTH_ISSUE/VERIFY만 on이
    # 기본이라 기존 self-issued JWT 로그인/세션이 그대로 SSOT.
    firebase_auth_accept_id: bool = False        # native/direct 경로에서 Firebase ID token 수락
    firebase_auth_accept_session: bool = False   # Firebase 세션쿠키(__Host-sp_fs) 수락
    firebase_auth_issue_session: bool = False    # 신규 Firebase 세션쿠키 발급
    firebase_auth_reset_cutover: bool = False    # Phase 4 coordinated forced-reset 전이 허용
    firebase_auth_cohort_percent: int = 0        # Phase 5 점진 롤아웃 비율(0~100)
    firebase_auth_mobile_issue: bool = False     # M2 모바일 native bootstrap 발급
    # story 1931(OAuth 핸드오프·doc e-mobile-oauth-native-handoff-contract §4/§7.5(b)):
    # attested native bootstrap(§7.5)과 별개인 경량 OAuth-handoff issue/consume(PKCE) 발급.
    firebase_oauth_handoff_enabled: bool = False
    legacy_auth_issue: bool = True               # 기존 self-issued JWT 로그인/refresh 발급
    legacy_auth_verify: bool = True              # 기존 self-issued JWT 검증(proxy.ts·FastAPI)

    # ⛔P0(신 클래스, #1887과 별개) — proxy.ts singleFlightRefresh는 Cloud Run 인스턴스-로컬
    # in-memory Map이라 멀티인스턴스(session affinity 꺼짐, gcloud 실측 dev max=3) 간 dedupe가
    # 안 된다. 하드리프레시의 병렬 인증요청이 인스턴스 분산되면 같은 refresh_token으로 동시
    # rotate 경합 → 진 쪽은 원자 single-use rotation에 의해 TOKEN_REVOKED 401 → FE가
    # clearAuthCookies() 실행 → 세션은 살아있는데 강제 로그아웃. FE 그레이스 재사용 패턴
    # (REFRESH_GRACE_MS=5000, proxy.ts)을 BE로 옮겨 인스턴스 개수/라우팅과 무관하게 만든다
    # (오르테가·미르코 판단: Redis로 FE 상태공유는 proxy.ts가 edge 런타임이라 과한 인프라 —
    # 배제. DB-only fork-rotation이 근본이면서 인프라 안 키우는 정공법).
    # story #2449(2026-08-04) 갱신 — #2838 즉효패치가 main에 직접 심은 auth_refresh_grace_
    # seconds(기본 30, prod rev 00262 손값 SSOT 반영)를 폐지·단일화. 애초 이 필드는 "제시된
    # (구) RT 자신의 revoked_at 기준 해소 허용창" 하나뿐이었다(다른 경로 미사용, grep 확認) —
    # 「successor-chaining」 설계 검토 중 깊이-무제한 체인 walk 자체가 판정 결과에 영향이 없고
    # (제시 토큰 자신의 revoked_at 하나만 이 창과 비교하면 다단계 walk와 결론이 같다) 오히려
    # 아직 아무도 안 쓴 살아있는 successor를 straggler가 먼저 소비해 정당한 소유자를 다음
    # rotation에서 되레 401내는 하자가 있어(디디 분석·PO 승인 2026-08-04) 「창 넓히기 + winner
    # 경로 승계기록(감사용, 판정엔 미사용)」으로 수렴했다. 창 안이면 오늘처럼 독립적인 새
    # 토큰을 fork(다른 row 무접촉) — 노출창은 여전히 «분» 오더(토큰 수명 30일 아님).
    # N=180초(3분)는 선생님 확定값(2026-08-04, PR #2839 머지 게이트 통과).
    auth_refresh_chain_resolve_window_seconds: int = 180

    # story 5162 — «a refresh token that was already rotated, presented again» is a thief's signature only once its SUCCESSOR has been used (the real holder is on the new one). While the successor was NEVER
    # used, the rotation's answer was lost on its way (the page moved on and the request was cancelled — measured on dev 12-08: the same key rotated twice 1.5 s apart and the window's cookie did not
    # change; real auth.py + real DB: replay at 3 s → 401 TOKEN_REVOKED → the BFF clears both cookies → the sign-in page, on a session that was alive). Such a replay continues the session: the unused
    # successor is spent (rotated) and a new pair takes its place, so the session has ONE live token. No age number of its own: the bound is the successor's own lifetime (it must still be alive —
    # `REFRESH_TOKEN_EXPIRE_DAYS` = 30 in security.py), so a hand that sleeps over a weekend comes back. Not opened by it: a token whose successor was used · an explicit revoke (logout · password change ·
    # switch: `expires_at` is lowered) · a successor that was ended or has expired. False = off (back to the 180 s window alone).
    auth_refresh_lost_answer_continuation: bool = True
    # story 5162 — a spent token (ended by a rotation, not an explicit end) shown again after its successor was USED by a rotation = the reuse the rotation scheme exists to catch: the family ends (every token of
    # that sign-in). Only past the 180 s window (inside it a straggler forks); explicit ends (logout · switch · orphan clean-up · password change) and expired tokens never reach it. False = off.
    auth_refresh_reuse_ends_family: bool = True

    # story 4915 — a rotation race LOSER's fork (and an unused winner of a lost answer) is a live token nothing points at and nobody may ever use: 30 days of life, one more road in for whoever holds it. The next refresh
    # WINNER of the same sign-in (family) ends the live, never-rotated tokens of that family that are OLDER than this age. A younger one may still be the cookie of a SECOND hand, so it is left alone. The age is
    # 24 h because the data says a second hand rests long: of the 4 «both hands went on using their token» pairs in 30 days on dev (PO read, 2026-12-03) the longest rest was 125 minutes,
    # the other three came back within 1 minute — «a live hand refreshes at least hourly» is wrong, a hand that sleeps overnight is the next case. 24 h ends an orphan 30× sooner than the 30 days
    # it lived and leaves a night's rest alone. A lower number needs a measured reason; 0 turns the cleanup off.
    auth_orphan_branch_min_age_seconds: int = 86400

    # story 4778 (AC2b) — how long after a switch (switch-org · switch-project) the refresh token it ended is still answered `TOKEN_SUPERSEDED` (this session moved on and holds a newer token)
    # instead of `TOKEN_REVOKED` (this session is over). The browser's refresh that left with the old token before it saved the switch's new cookie arrives inside this window; it must not be
    # told «dead» (the BFF clears both cookies on that). Short on purpose: the word tells whoever holds a stolen old token one thing — «this session switched within the last N seconds and lives on» —
    # so N is the time a healthy switch answer needs to land (the BFF's own bound is 30 s), not the 180 s of the rotation window.
    auth_refresh_superseded_window_seconds: int = 30

    firebase_project_id: str = ""  # Firebase/Identity Platform GCP 프로젝트 ID(dev/prod 분리)

    # story 132e7204(Phase1-S4): Next.js BFF↔FastAPI 세션쿠키 발급 내부 호출 공유시크릿.
    # cron.py CRON_SECRET과 동일 패턴 — 미설정(로컬 개발) 시 인증 생략.
    firebase_bff_internal_secret: str = ""

    # story #4398: 프런트(BFF)가 정한 사용자 IP(`X-Sprintable-Client-IP`)를 믿을지 가르는 공유 비밀(`X-Sprintable-Edge-Key`).
    # 미설정이면 그 헤더를 안 믿고 Cloud Run 앞단이 붙인 접속 주소(XFF 오른쪽 끝)로 센다 — 배포 순서에 안 막힌다.
    edge_client_ip_secret: str = ""
    # story 4796: Cloud Run 밖(VM)에서 앞문(Caddy)이 X-Forwarded-For를 **덮어써** 접속 주소 한 칸만 두는 배포일 때 켠다(TRUST_FORWARDED_FOR=true).
    # 끄면(기본) K_SERVICE가 있을 때만 XFF를 믿는다 — 앞문 없이 직접 열린 서버에서 꾸민 XFF를 믿지 않으려는 안전 기본값.
    trust_forwarded_for: bool = False
    # story 5153 (AC0 server line 1): the work-space pipe's connect route (`/wp/v1/pipe/{pipe_id}`). OFF by default and NOT registered while off
    # (the route does not exist: a request gets the app's ordinary 404). Pipes are made only by `PipeRegistry.offer` (the session exchange, a later
    # slice) — until that exists nothing can open one, so switching this on opens no door by itself.
    wp_pipe_enabled: bool = False

    # story 4dee942b(Phase1-S5): 네이티브 부트스트랩 — custom token→ID token 교환용 Firebase
    # Web API key(공개 클라이언트 키, ADC와 별개). App Check 검증용 project number(project_id와
    # 다른 값 — doc §9.3/산티아고 §9). App Check 필수 여부 게이트(기본 off — 모바일 클라이언트
    # per-install challenge 메커니즘이 아직 없어 강제 시 발급 자체가 막힘, 별도 모바일 스토리 필요).
    firebase_web_api_key: str = ""
    firebase_project_number: str = ""
    firebase_auth_mobile_app_check_required: bool = False
    # 산티아고 §9 finding 1(2026-07-15): App Check sub(App ID) allowlist — 콤마 구분 문자열.
    # 미승인 앱이 App Check 토큰을 정확 서명해와도 이 목록에 없으면 거부.
    firebase_app_check_allowed_app_ids: str = ""

    # story cbd578d4(C4·산티아고 §7.3): per-install register 엔드포인트가 attestation
    # rpIdHash/AttestationApplicationId 검증에 강제하는 exact 값들. 미설정 시 register는
    # 항상 거부(fail-closed) — dev/prod 실 앱 식별자 프로비저닝 후 채워진다.
    ios_team_id: str = ""
    android_signing_cert_digest_sha256_hex: str = ""
    android_min_version_code: int = 0
    play_integrity_project_number: str = ""
    # §7.3: 사용자당 bounded N개 active installation — 초과 등록은 fresh re-auth(이미 강제,
    # 5분 auth_time freshness)+MFA(user.totp_enabled 전제) 요구.
    device_installation_max_active_per_user: int = 5
    # story #2822 — office_conversion.py(pptx→pdf, #2771)가 소비하는 배포 설정값. 예전엔
    # 이 필드를 안 거치고 os.environ 을 모듈 레벨에서 직접 읽어(둘 다 프로세스 시작 시 1회
    # 스냅샷이라 타이밍은 동일) infra/check_env_drift.py ④축(Settings 커버리지)이 매번
    # report했다. 미설정 시 변환은 ConversionUnavailable(가짜 렌더 금지, 인프라 배치 전엔
    # 그냥 비활성) — 이 필드로 옮겨도 그 fail-closed 시맨틱은 그대로.
    gotenberg_service_url: str = ""

    # story #3064(E-MOBILE·macOS): 네이티브 APNs 발송기 설정 — 전부 미설정이면 발송기가
    # fail-closed(로그만·크래시 없음, gotenberg_service_url과 동일 시맨틱). apns_auth_key_p8은
    # .p8 파일 내용 자체(PEM, 경로 아님 — Cloud Run은 파일시스템 대신 secret env 주입이 표준).
    apns_auth_key_p8: str = ""
    apns_key_id: str = ""
    apns_team_id: str = ""
    apns_bundle_id: str = "com.moonklabs.sprintable.desktop"
    # 민군 entitlements(aps-environment) 확認값 기준 기본 production — sandbox 필요해지면 여기만 뒤집는다.
    apns_use_sandbox: bool = False

    @property
    def apns_configured(self) -> bool:
        return bool(self.apns_auth_key_p8 and self.apns_key_id and self.apns_team_id)

    @property
    def is_ee_enabled(self) -> bool:
        return self.license_consent.lower() == "agreed"

    @property
    def admin_operator_allowlist_set(self) -> frozenset[str]:
        return frozenset(
            e.strip().lower() for e in self.admin_operator_allowlist.split(",") if e.strip()
        )

    @property
    def admin_operator_auth_configured(self) -> bool:
        return bool(self.admin_operator_audience) and bool(self.admin_operator_allowlist_set)

    @property
    def is_prod_deploy(self) -> bool:
        return self.deploy_env.lower() == "prod"

    @property
    def is_really_local(self) -> bool:
        """story #2152(high, 2026-07-23) 근본수정 — story #2071이 도입한 `not K_SERVICE`
        판정은 "우리는 Cloud Run 위에 있다"는 깨진 전제를 깔고 있었다: GCE(story #2142
        realtime-gateway)도 `K_SERVICE`가 없으므로 이 판정에선 GCE prod 노드조차 "진짜
        로컬"이 되어버렸다 — #2071이 막은 구멍이 새 런타임에서 그대로 재현된 것.

        AC2(안전한 실패 방향) 근본수정: "특정 클라우드의 부재 신호"만으로 "로컬"을 추론하는
        방식(K_SERVICE 없음 = 로컬)은 구조적으로 계속 깨진다 — 모르는 런타임이 새로 생길
        때마다 그 런타임의 부재 신호를 목록에 추가해야 하고, 빠뜨리면 다시 열린다. `K_SERVICE`
        존재는 여전히 "Cloud Run 위"라는 확실한 긍정 신호라 그대로 두지만(빠른 경로, 여전히
        유효 — 틀린 적 없다), **그게 없다고 곧장 "로컬"로 넘어가지 않는다** — 그 경우엔
        "로컬이다"를 별도로 긍정 확인할 수 있을 때만 True고, 그 외(GCE 포함, 모르는 런타임
        포함 전부)는 False(로컬 아님 = 게이트 적용)로 떨어뜨린다.

        "로컬이다"의 긍정 신호 둘만 인정한다:
        ①pytest 실행 중(`PYTEST_CURRENT_TEST`, pytest가 매 테스트마다 자동 주입 — 신규 발명
          아님) ②`SPRINTABLE_LOCAL_DEV`가 명시적으로 세팅됨(로컬 uvicorn/자체호스팅
          docker-compose용 — `.env.example`·`docker-compose.yml`에 채워둠, 신규 개발자가
          별도 조치 없이 그대로 동작).

        ⛔이 판정이 못 잡는 것(AC1 명시): `SPRINTABLE_LOCAL_DEV`를 실수로 세팅한 채 배포된
        노드는 여전히 "로컬"로 열린다 — 이건 판정 로직이 아니라 배포 설정 리뷰의 몫이다.
        마찬가지로 자체호스팅 docker-compose를 운영자가 인터넷에 노출하면서도
        `SPRINTABLE_LOCAL_DEV`를 지우지 않으면 그 인스턴스도 "로컬"로 판정된다 — 이건 #2152
        도입 이전에도 동일하게 뚫려 있던(K_SERVICE 부재로) 자체호스팅 한정 기존 한계이지,
        이번 수정이 새로 만든 구멍이 아니다."""
        import os
        if os.environ.get("K_SERVICE"):
            return False
        if os.environ.get("PYTEST_CURRENT_TEST"):
            return True
        return os.environ.get("SPRINTABLE_LOCAL_DEV", "").strip().lower() in {"1", "true", "yes"}

    @property
    def is_embedded(self) -> bool:
        """story #4825 — True only in the desktop app's embedded server: `SPRINTABLE_EMBEDDED` is set AND a bootstrap secret of at least 32
        characters exists AND this is not Cloud Run (`K_SERVICE` is a positive «hosted» signal; it wins). The local-bootstrap route is registered only
        when this is True, so hosted deployments — which never set either variable (pinned by tests/test_4825_local_bootstrap_not_hosted.py) —
        have no such route at all."""
        import os
        if os.environ.get("K_SERVICE"):
            return False
        # exactly "1" — the value the desktop app's supervisor sets and the web server's own check reads (a looser value here would switch on the backend's
        # route and guard while the web server's Host refusal stayed off)
        if os.environ.get("SPRINTABLE_EMBEDDED", "").strip() != "1":
            return False
        return len(self.local_bootstrap_secret) >= 32

    @property
    def is_internal_secret_gate_exempt(self) -> bool:
        """cron.py/auth_firebase_internal.py의 내부 시크릿 fail-open 게이트가 참조하는
        단일 진입점(story #2152 AC4) — `is_really_local`을 app_env 체크 없이 단독으로 쓰는
        호출부가 생기는 것을 코드 구조로 막는다(둘 다 이 프로퍼티 하나만 부르면 되게 만들어,
        "app_env와 AND로 묶는 것"이 관례가 아니라 강제가 되게 한다)."""
        return self.app_env == "development" and self.is_really_local


settings = Settings()
