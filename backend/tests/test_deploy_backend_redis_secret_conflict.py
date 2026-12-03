"""story #2141(E-ARCH, 2026-07-23): cloudbuild.yaml deploy-backend REDIS_URL env/secret 충돌 방지.

Cloud Build 스텝은 DRY_RUN 모드가 없어(gcloud CLI 스크립트와 다름) deploy_realtime_gce.sh류
DRY_RUN 검증을 그대로 못 쓴다 — 대신 ENV_VARS 조립 로직을 cloudbuild.yaml에서 그대로 추출해
독립 실행하고 dev/prod의 REDIS_URL 포함 여부를 검증한다(오르테가 확定 산출물).

⛔story #2421/#2423 배포 실패 핫픽스(2026-07-23, 2건 연속) — 1차: 이 파일의 첫 버전은 추출한
스크립트를 곧바로 bash로 실행해 통과했지만, 실 Cloud Build에는 여기 없는 층이 하나 더 있다:
args 문자열 전체가 먼저 Cloud Build 자신의 substitution 파서를 거친다. 달러중괄호로 셸 변수를
참조하면 Cloud Build가 "유효한 substitution이 아니다"로 build submit 자체를 거부한다(bash가
실행되기도 전) — 셸에서 직접 돌리면 정상 동작하는 것과 완전히 다른 실패 모드라 그 층을 건너뛴
첫 테스트는 이 결함을 못 잡았다.

2차(더 지독한 재발) — 1차 수정 직후 정적 가드 테스트를 추가했는데, 그 테스트가 "주석 줄은
스캔에서 제외"라는 규칙을 넣었다(자기 자신의 설명 주석이 예시로 문제의 표기를 언급하는 것까지
코드로 오인해 실패하는 것을 막으려던 의도). 그런데 실제 Cloud Build 파서는 args 문자열 전체를
그냥 문자열로 훑을 뿐 bash 주석 여부를 전혀 가리지 않는다 — 그래서 그 사고를 "설명하는" 주석
문장 자신이 예시로 그 표기를 그대로 써서 실제로 build submit을 다시 거부시켰다(계측기가 실제
Cloud Build보다 관대했던 것 — 테스트가 모델링한 계층과 실제 계층이 어긋난 전형적인 형태).
⇒ 주석 제외 규칙을 제거했다 — Cloud Build가 안 가리니 테스트도 안 가려야 한다.

`_apply_cloudbuild_escaping()`이 `$$`→`$` 치환 층을 재현하고,
`test_deploy_backend_no_unescaped_shell_vars_in_cloudbuild_substitution_syntax`가(주석 포함
전문 스캔으로) 회귀를 원천 차단한다(추출한 스크립트를 실행하지 않고 정적으로 스캔 — 셸
계층과 무관).

story #3118(Sign in with Apple, PO 확定 2026-08-26) — deploy-backend에 Apple OAuth 식별자
3종(APPLE_SERVICES_ID·APPLE_KEY_ID·APPLE_TEAM_ID, plain env)+개인키 1종(APPLE_PRIVATE_KEY,
Secret Manager `APPLE_SIWA_PRIVATE_KEY`, dev/prod 공용) 추가. Services ID/Key ID는 공개돼도
무해한 식별자(시크릿 아님) — Team ID는 기존 `_APPLE_TEAM_ID`(AASA 라우트, deploy-frontend)를
그대로 재사용한다(같은 값, 새 substitution 아님). 셋 다 cloudbuild.yaml 인라인 주석은 story
#3031 바이트 한도(아래) 여유가 빠듯해 짧게만 남기고, 전체 맥락은 이 docstring이 SSOT다.

## deploy-backend 인라인 주석 아카이브 (story #3124, 2026-08-26)

story #3031(2026-08-24) 실사고 — deploy-realtime 스텝이 UTF-8 바이트 한도(10,000, "max: 10000"
Cloud Build 에러 그대로)를 넘겨 dev 배포가 2연속 실패했다. deploy-backend는 그 사고 이후에도
매 story마다 인라인 주석이 계속 자라 9,829/10,000(98.3%, 여유 171B)까지 차, 다음 env 1~2개
추가만으로도 재발하는 구조였다(미르코·카디르 2026-08-26 이중 확認). story #3527(#3118)이 신규
추가분은 짧게 남겼지만 **기존** 주석은 그대로였다 — 이 스토리가 그 기존 서사를 전부 여기로
옮기고 cloudbuild.yaml엔 story 번호+한 줄 포인터만 남긴다(값/로직은 전혀 안 건드림, 순수 주석
재배치). 원문(요약 없이 옮김):

- **story #2005**: 요청 타임아웃 명시화(`_BACKEND_TIMEOUT`) — 이전엔 이 플래그 자체가 없어 Cloud
  Run 인프라 기본값에 암묵 의존했다.
- **--allow-unauthenticated 필수**: frontend가 `NEXT_PUBLIC_FASTAPI_URL`로 backend를 직접
  호출(public 필수). 없으면 `gcloud run deploy`가 기존 IAM을 preserve(non-deterministic)해
  신규/리셋 시 allUsers invoker 유실로 403(2026-06-21 prod promotion 사건).
- **OB-1**: 에이전트 onboarding generator가 읽는 backend-direct URL을 런타임 env로 주입.
- **--update-env-vars(additive) 필수**: 기존 backend env(DATABASE_URL 등) 보존. `--set-env-vars`
  금지(전체 wipe).
- **story #2442(P0)**: `DB_POOL_SIZE`/`DB_MAX_OVERFLOW`가 env별 substitution(`_DB_POOL_SIZE`/
  `_DB_MAX_OVERFLOW`, GHA per-env override, `_BACKEND_MAX_INSTANCES`와 동일 배선 패턴)이 됨 —
  dev는 #2040 검증값(3/1) 그대로, prod는 P0 완화값(20/10) durable화. rollout 산식:
  `2×maxScale×(pool+overflow+pg_pubsub raw 1) ≤ DB max_conn` — 값 바꿀 때 cloud-build.yml의
  maxScale·db_pool_size/db_max_overflow output과 짝으로 검토.
- **story #2078(E-ARCH 1단계)**: `PG_LISTEN_ENABLED` durable화(dev=false·prod=true, GHA per-env).
- **story #2078/#2123 정정**: `EVENT_BROKER_REDIS_CONSUME_ENABLED`/`_DISPATCH_ENABLED` durable화
  — "api는 SSE 미서빙" 전제가 틀렸음이 드러나 값을 true로 정정(에이전트 SSE가
  `agent_onboarding_config.py` 설계상 backend-dev를 직접 서빙). 키 이름도 story #2135에서 정정
  (구 `REDIS_CONSUME_ENABLED`는 Settings 필드와 안 맞아 무시되던 키) — 구 키는
  `--remove-env-vars`로 명시 제거(안 지우면 두 키 공존, additive 함정).
- **story #2123 S0-b**: `FANOUT_WAKE_REDIS_ENABLED`(dev만 true, prod는 손대지 않음).
- **story #2141(2026-07-23, prod Redis Memorystore 전환)**: `REDIS_URL`을 이 스텝이 예전엔
  dev/prod 공용으로 plain env 넘겼다 — prod는 Secret Manager 바인딩(`REDIS_URL_PROD`, AUTH
  필요)으로 전환하는데, 같은 배포에 plain `REDIS_URL` 키까지 넘기면 Cloud Run이 "env와 secret이
  동명 키"로 배포 자체를 거부한다(값 유무 무관 — 키 존재 자체가 충돌). dev는 AUTH 없는 plain
  Memorystore라 시크릿 바인딩 자체가 없으므로 기존처럼 plain으로 넘긴다. prod는 여기서
  `REDIS_URL`을 절대 안 넘김 — 시크릿 바인딩(별도 1회 gcloud, PO lane)이 `--set-secrets` 없는 이
  스텝에 preserve된다(`DATABASE_URL_PROD` 등 기존 15개와 동일 컨벤션).
- **⛔story #2423 배포 실패 핫픽스(2026-07-23, 오르테가군 진단, 2차)**: Cloud Build는 bash 스텝
  안이라도 args 문자열 전체(주석 포함 — bash에겐 주석이지만 Cloud Build 파서는 주석/코드를
  구분하지 않고 그냥 문자열로 훑는다)를 자기 substitution 파서로 먼저 훑는다. 셸 변수 ENV_VARS는
  유효한 built-in/사용자 substitution이 아니라서, 달러중괄호 표기로 참조하면(설명 예시로 적어도
  마찬가지) build submit 자체가 INVALID_ARGUMENT로 거부된다(부분 배포 없이 안전하게 막힘 — 1차
  사고와 동일 에러, 이번엔 그 사고를 설명하던 주석 문장 자체가 같은 표기를 그대로 써서
  재현했다). 이후 이 파일 어디서도 ENV_VARS를 달러중괄호로 예시조차 적지 않는다 — 셸 변수
  실참조는 달러 두 개로 이스케이프한 표기만 쓴다(진짜 substitution인 DEPLOY_ENV 등은 달러 한 개
  표기 그대로 유지 — Cloud Build가 실제로 채워야 하는 값이라 안전하다).
- **story #2777**: `ADMIN_OPERATOR_AUDIENCE`/`ALLOWLIST`도 REDIS_URL과 동일 원칙: dev만 싣는다.
  prod는 이 두 env var 자체가 없어(`require_admin_operator`가 `auth_configured` 부재를
  fail-closed 503으로 처리) 대표 승인 前 prod 결제 개입 전면금지 태세와 정합.
- **story #3117(2026-08-26, prod 실사고 후속)**: `GCS_AVATARS_BUCKET`은 REDIS_URL/
  ADMIN_OPERATOR_*와 달리 dev/prod 양쪽 다 명시 값으로 싣는다(prod 버킷 `gs://sprintable-avatars-
  prod` PO 프로비저닝 완료 — story #2887의 "prod엔 키 자체가 없어야 안전" 유보 전제가 사라짐,
  그 유보가 실사용 503으로 터진 게 이 스토리).
- **카디르 QA(2026-08-19)**: office-converter 자체가 dev 전용 하드게이트인데(deploy-office-
  converter 스텝) 이 배선엔 REDIS_URL/ADMIN_OPERATOR_*와 같은 `_DEPLOY_ENV != prod` 게이트가
  빠져 있었다. `_GOTENBERG_SERVICE_URL` 기본값이 빈 문자열이라 무해했지만, prod substitution에
  값이 실수로 채워지는 단 한 번의 수동 bootstrap 오조작만으로 prod backend가 dev
  office-converter로 테넌트 pptx를 흘리는 구조가 된다 — 값의 유무가 아니라 prod에서는 이 키
  자체가 없어야 안전(story #2141 REDIS_URL과 동일 원칙). dev만 싣는다.
- **story #2445 Phase1(2026-08-03)**: dev만 `DATABASE_URL`/`DATABASE_URL_DIRECT`를 PgBouncer
  경유 시크릿으로 재바인딩(`--update-secrets`=additive, 기존 다른 시크릿 preserve — REDIS_URL_
  PROD 등과 동일 컨벤션). prod는 이 플래그 자체를 안 넘겨 현재 `DATABASE_URL_PROD` 바인딩
  무변경. 시크릿 자체(`DATABASE_URL_DEV_PGBOUNCER`/`DATABASE_URL_DIRECT_DEV`)는 PO가 생성.
- **story #3110 1보(2026-08-26, 보안 위생)**: `DATABASE_URL_DIRECT`는 postgres 수퍼유저 DSN
  (`DATABASE_URL_DIRECT_DEV`)이었다(`pg_pubsub.py` LISTEN/NOTIFY 전용 소비 — 애초에 수퍼유저가
  필요 없는 경로). sprintable 앱 유저는 이미 public 197테이블 전부에 GRANT 보유(#3110 실측,
  postgres 116/197보다도 넓음) — 신규 시크릿 `DATABASE_URL_DIRECT_DEV_SPRINTABLE`(PO 발급·PO
  실왕복 검증: current_user=sprintable·SELECT OK)로 전환. `DATABASE_URL`(PgBouncer 경유)은 이번
  스코프 밖 — 유저 스왑이 PgBouncer userlist 갱신과 짝이라(안 맞추면 dev 서빙 인증 실패) #3110
  2보로 분리.
- **story #2445 Phase1(2026-08-04)**: prod cutover — `DATABASE_URL`→PgBouncer VIP
  (`DATABASE_URL_PROD_PGBOUNCER`, =10.178.0.111:6432), `DATABASE_URL_DIRECT`→직결
  (`DATABASE_URL_PROD`). `_BACKEND_DB_PGBOUNCER`=true와 짝. 시크릿은 PO 생성·backend-prod SA
  (`cloudrun-runtime-prod`)에 secretAccessor 부여됨. + `DATABASE_URL_READ`(#2451 §6 읽기 라우팅,
  rev 00266 라이브 flip): read replica DSN(PgBouncer sprintable_read 풀 경유). 지금까지 라이브
  「수동 바인딩」이라 배포 SSOT 어디에도 선언이 없어 env-drift-guard 축①이 매일 빨강이었다
  (additive `--update-secrets`라 값은 보존됐으나 미선언=fragile: `--set-secrets` 리팩터·서비스
  재생성 時 조용히 소실→reads가 primary로 새 병목 악화). 여기 편입해 durable화.

## deploy-backend 인라인 주석 2차 아카이브 (story #3433, 2026-09-04)

story #3124 이후에도 매 story마다 인라인 주석이 다시 자라(story #3118·620beefc 등) 89%
(8,988B)까지 재소진됐다 — 원인이 된 서사를 다시 여기로 옮기고 cloudbuild.yaml엔 story
번호+한 줄 포인터만 남긴다(값/로직 무변경, 순수 주석 재배치 — #3124와 동일 스코프). 원문
(요약 없이 옮김):

- **story #2141**: `REDIS_URL`은 prod에서 Secret Manager 바인딩과 동명 키 충돌 방지로 여기서
  안 넘긴다(위 본문 ⛔#2423 핫픽스 서사와 동일 사고).
- **⛔story #2423(2026-07-23, 배포 실패 핫픽스)**: 셸 변수는 반드시 `$$`로 이스케이프 —
  단일 `$`는 Cloud Build 자신의 substitution 파서가 args 전체를 먼저 훑어 build submit
  자체를 INVALID_ARGUMENT로 거부한다(설명 예시로 적어도 마찬가지 — 위 본문 §2차 사고
  서사 참고).
- **story #3418(카디르 실측 2026-09-04)**: `RATE_LIMIT_BACKEND=redis`를 `REDIS_URL`과 같은
  dev 분기에 묶는다(`rate_limiter.py::get_rate_limiter`가 이 값 있어야 `RedisRateLimiter`로
  감 — `REDIS_URL`만 있고 이게 없으면 기본값 memory라 인스턴스별로 계속 갈라진다). prod는
  PO가 선생님 결재 뒤 별도로.
- **story #2777**: `ADMIN_OPERATOR_AUDIENCE`/`ALLOWLIST`는 prod에 키 자체가 없어야 안전
  (`require_admin_operator`가 fail-closed 503, 대표승인 前 prod 결제개입 전면금지 태세와
  정합).
- **story #3117**: `GCS_AVATARS_BUCKET`은 `REDIS_URL`/`ADMIN_OPERATOR_*`와 달리 dev/prod
  둘 다 싣는다(prod 버킷 프로비저닝 완료로 #2887의 「prod엔 키 자체가 없어야 안전」 유보
  해소).
- **story 620beefc(페드루 리뷰 B5)**: `GCS_CHANNEL_MEDIA_BUCKET`은 `ADMIN_OPERATOR_*`와
  동형(avatar #2887 원래 형태, #3117 이전) — prod 버킷 미프로비저닝이라 prod엔 이 키
  자체가 없어야 안전(미설정 시 `channel_post_images.py::ChannelImageStorageNotConfiguredError`
  →503 fail-closed).
- **story 5b27b32f**: `SANDBOX_CHANNEL_ENABLED`는 `RATE_LIMIT_BACKEND`와 동형(리터럴,
  substitution 불요) — prod는 키 자체가 없어야 안전(`channel_adapters.py` env 게이트가
  그래서 미등재 → sandbox 어댑터 자체가 등록 안 됨, AC5 fail-closed 가드가 그래도
  등재됐을 경우까지 이중 방어).
- **story #2141 원칙 재사용(카디르 QA 2026-08-19)**: `GOTENBERG_SERVICE_URL`도 prod엔 키
  자체가 없어야 안전(dev 전용 office-converter 하드게이트).
- **story #3279(지원v1·후속)**: 운영자 회신 배달(backend→support-gateway) 착지 URL
  (`SUPPORT_GATEWAY_OPERATOR_REPLY_URL`). support-gateway 자체가 아직 dev 전용
  프로비저닝(`_NEXT_PUBLIC_SUPPORT_GATEWAY_URL`이 prod엔 빈 문자열)이라 같은 조건으로
  게이트 — 빈 값이면 아예 안 싣는다(GOTENBERG_SERVICE_URL과 동일 원칙, 안 실으면 코드
  쪽 `settings.support_gateway_operator_reply_url=""`가 fail-closed로 배달을 정직하게
  skip한다 — `operator_reply_delivery.py`). `SUPPORT_GATEWAY_TOKEN_SECRET`은 이미 이
  스텝의 `SECRETS_FLAG`(dev 분기)에 바인딩돼 있어 별도 시크릿 추가 불요(같은 대칭키
  재사용 — aud로만 구조적 분리, `escalation_delivery.py` 반대 방향과 동형).
- **story #183fe7a5(지원v1·후속)**: 게이트 해소(approve/reject)→gateway
  `SupportEscalation.status` 동기화 착지 URL(`SUPPORT_GATEWAY_ESCALATION_RESOLUTION_URL`).
  위 operator-reply URL과 완전히 같은 게이팅 원칙(dev 전용, 빈 값이면 안 싣는다 —
  GOTENBERG_SERVICE_URL 선례 재사용) 재사용 — 같은 `SUPPORT_GATEWAY_TOKEN_SECRET`, aud만
  다름(`escalation_resolution_delivery.py` 모듈 docstring 참고).
- **story #2445/#3110/#3118(SECRETS_FLAG)**: `DATABASE_URL`(PgBouncer, dev/prod 둘 다
  sprintable 앱유저)·`DATABASE_URL_DIRECT`(dev=sprintable 앱유저·prod=postgres 직결)·
  `DATABASE_URL_READ`(prod만)·`APPLE_PRIVATE_KEY` 시크릿 바인딩. dev pgbouncer 경유분은
  #3110 2보(userlist에 sprintable 유저 등재+`DATABASE_URL_DEV_PGBOUNCER_SPRINTABLE` 시크릿
  신설, PO 집행)로 sprintable 유저 전환 완료 — dev 서빙이 postgres 수퍼유저 DSN을 쓰는
  자리가 이제 0개.
- **story #f2a27d2a(지원v1·1경계) flip PR**: `SUPPORT_GATEWAY_TOKEN_SECRET`을 **dev
  분기에만** 추가한다. prod용 시크릿(`SUPPORT_GATEWAY_TOKEN_SECRET_PROD`)은 아직 Secret
  Manager에 없다(prod 자원 미프로비저닝) — prod `SECRETS_FLAG`에 넣으면 이미 live인 backend
  prod 배포 자체가 "secret not found"로 깨진다. backend 코드 쪽은 이미 이 값 미설정 시
  fail-closed 503(`support_gateway_token.py`)이라 시크릿을 아예 안 실어도 안전 — prod가
  그 상태다.
- **story f56bd418(#3390, Phase1·인프라)**: `CHANNEL_CREDENTIAL_ENCRYPTION_KEY`·
  `CHANNEL_OAUTH_STATE_SECRET`(story #3373 채널 연결 골격, `config.py`의
  `channel_credential_encryption_key`·`channel_oauth_state_secret`)을 **dev 분기에만**
  추가한다. prod는 별도 결정(prod 시크릿 미생성 — `SUPPORT_GATEWAY_TOKEN_SECRET`과 동일
  선례: 값 미설정 시 fail-closed라 시크릿을 아예 안 실어도 안전, prod `SECRETS_FLAG`에
  넣으면 존재하지 않는 시크릿으로 배포 자체가 깨진다).
- **story e4fc29fa(조각③c/④, 카디르 QA 실측 2026-09-04)**: `WORDPRESS_TEST_STUB_ENABLED`·
  `WEBHOOK_TEST_STUB_ENABLED`는 `SANDBOX_CHANNEL_ENABLED`와 동형(리터럴, dev만) — 이
  배선이 없으면 `dev_wordpress_stub.py`/`dev_webhook_stub.py` 라우터가 등재 안 돼
  (`app/main.py` 조건부 `include_router`) ③c/④/⑤ 라이브 QA가 통째로 못 돈다.
  `WEBHOOK_TEST_STUB_SECRET`은 여기 안 실음(yaml 평문 secret 금지 관례 — 스텁 파일
  기본값으로 동작, 런북 2bbafa37에 그 경로 명시).
- **Apple OAuth 식별자(story #4332 압축 때 cloudbuild.yaml에서 옮김)**: `ENV_VARS`에 싣는 Apple OAuth 값은 식별자(비밀
  아님)뿐이고, 개인키는 `SECRETS_FLAG`(--update-secrets)로만 싣는다.
- **story #4332(PO 판정 2026-09-25)**: `DB_TIMING_LOG_ENABLED=true`는 **dev에서만**(리터럴) — 요청마다 «풀 체크아웃
  대기 · SQL 수 · SQL 합계 ms» 로그 한 줄(`app/core/request_db_timing.py`). 폴링 경로(designated-pending-count 등)
  때문에 양이 커 다른 환경은 미설정 = 기본 끔. 응답 헤더엔 싣지 않는다(존재 여부 누출 · PR 4697 CI). 배포 설정도
  코드라 PR로(PO) — 수동 env 주입 아님.
- **story #4398 ④ 관측 걷음(PO 판정 2026-09-29 00:18Z)**: `XFF_PROBE_ENABLED`(XFF 칸 수 · 맨 오른쪽 · 소켓 주소 임시 관측 · PR 4798)는
  «프런트 요청 1277건 전부 hops 2 · 오른쪽 끝 Cloudflare · run.app 직통은 hops 1 · 접속 주소»로 판정이 끝나 코드를 걷었다. 배포 43이
  dev에 넣은 값은 `--update-env-vars`가 추가형이라 그대로 남으므로 **모든 환경에서 명시 제거**(백엔드 REMOVE_ENV_VARS · 프런트
  `--remove-env-vars`). 읽는 코드가 없어 남아도 무해하지만 «꺼진 스위치가 켜진 채 남은 설정»을 두지 않는다. 다음 배포 정리 때 이 이름을
  제거 목록에서도 뺀다.
- **story #4398 RM_SECRETS(PO 결정 2026-09-29)**: `EDGE_CLIENT_IP_SECRET`은 dev만 `SECRETS_FLAG`(`--update-secrets`)로 붙이고
  prod는 `RM_SECRETS`=`--remove-secrets=EDGE_CLIENT_IP_SECRET`로 명시 제거(«밖은 명시 제거» 규칙 — 손으로 붙인 값도 다음 배포가 뗀다).
  SECRETS_FLAG 블록 밖 별도 변수인 이유: infra/check_secrets_flag_env_symmetry.py · cloudbuild_secret_refs.py가 `--update-secrets=` 한
  따옴표 안을 KEY=VALUE 목록으로 읽는다. 붙은 적 없는 키 제거는 gcloud가 건너뛴다(command_lib/run/config_changes.py `_PruneMapping`:
  `if var_or_path in mapping: del mapping[var_or_path]`) · `--update-secrets`와 `--remove-secrets`는 같이 쓸 수 있다(flags.py
  MapFlagsNoFile: «Only --update-{0} and --remove-{0} can be used together … --remove-{0} will be applied first»). dev엔 remove를 넣지
  않는다(같은 키 update와 겹치지 않게). prod 승격 때 _PROD 시크릿을 SECRETS_FLAG prod 갈래에 넣으면서 이 remove를 걷는다.
- **story 4790(INFRA-DIET ⑤ · AC2) prod 읽기 복제본 바인딩 걷음**: prod 백엔드의 `DATABASE_URL_READ`(읽기 전용 복제본 DSN, 약 30개 라우트의
  `get_read_db`가 쓰는 `read_engine`)를 SECRETS_FLAG prod 갈래에서 뺐다. `--update-secrets`는 덧붙이기라 목록에서 빼는 것만으론 살아 있는 서비스의
  바인딩이 남으므로 `RM_SECRETS`에도 `DATABASE_URL_READ`를 올렸다(`--remove-secrets=EDGE_CLIENT_IP_SECRET,DATABASE_URL_READ`). 값이 비면 읽기 엔진이
  primary를 재사용하고(backend/app/core/database.py `read_engine`) 종료 때 dispose도 건너뛴다(main.py) — 서비스가 죽지 않고 읽기 부하가 primary로
  간다(primary CPU p95 11.3%, 2026-10-26 PO 측정). **만료됨(2026-10-26, story 4790 후속):** 2026-10-26 prod 배포로 prod · dev의 모든 서비스 · 작업에서 이 바인딩이 0인 것을 PO가 읽은 뒤 `RM_SECRETS`의 이 항을 걷었다(manifest의 이름도 같이).
  infra/check_secrets_flag_env_symmetry.py의 prod 전용 예외(DATABASE_URL_READ)도 같이 걷었다 — 이 키를 prod에 되살리면 근거 없는 비대칭으로 빨개진다.

## deploy-realtime 인라인 주석 아카이브 (story #3433, 2026-09-04)

deploy-backend와 같은 이유로 deploy-realtime도 86%(8,640B)까지 자랐다 — 같은 처방
(서사 외부화, 값/로직 무변경). 원문(요약 없이 옮김):

- **⛔fail-fast(오르테가군 PO 2026-07-23)**: `_REALTIME_URL` 기본값을 dev URL에서 빈
  문자열로 내렸다(substitutions 주석 — prod 프론트가 dev realtime을 가리킬 여지 제거).
  frontend 쪽은 빈 값이 곧 "FASTAPI_URL로 폴백"이라 안전하지만, **여기서는 빈 값이
  안전하지 않다** — `FASTAPI_URL=${_REALTIME_URL}`이 빈 문자열로 나가면 realtime-dev의
  self URL이 지워진다. 조용히 깨지는 대신 여기서 멈춘다. 자동 경로(GHA dev 분기)는
  항상 명시값을 넘기므로 이 가드에 걸릴 일이 없다 — 걸린다면 substitution 없이 수동
  `gcloud builds submit`한 경우이고, 그건 정말로 멈춰야 하는 상황이다.
- **story #3079(2026-08-25) 근본수정**: #3031이 여기 심었던 git-diff 기반 path-filter는
  Cloud Build 워크스페이스에 `.git`이 없어(로컬소스 tarball 업로드, `.gcloudignore`
  미비로 gcloud 기본 규칙이 `.git` 항상 제외) 단 한 번도 실제로 스킵하지 못했다 — 매번
  "판별 불가" fail-safe로 떨어져 상시 배포였다(실 로그로 확定). 판정을 Cloud Build 밖
  (GHA, 실 `.git` 보유 — cloud-build.yml "Resolve realtime deploy path-filter" 스텝)
  으로 옮기고 결과만 이 substitution으로 받는다.
- **⚠️story #2078 긴급수정(2026-07-21)**: `PG_LISTEN_ENABLED`가 여기 true로 하드코딩돼
  있었다 — PO가 라이브에서 손으로 false로 전환(LISTEN 제거·Redis 단독 dispatch 확認
  완료)했는데, 이 스텝이 명시적으로 true를 다시 밀어넣어 **다음 배포마다 LISTEN이
  부활**하는 시한폭탄이었다("손 값은 배포가 덮는다" 규율의 역방향 재발 — 이번엔 배포가
  고침을 지우는 쪽). realtime은 이제 LISTEN이 구조적으로 불필요(Redis가 authoritative
  dispatch) — false로 durable 고정. `EVENT_BROKER_REDIS_CONSUME_ENABLED=true`도 명시.
- **⚠️#2123 정정(2026-07-23)**: "api는 구독 불필요"라 여기 적었었으나 틀렸다 — 에이전트
  SSE가 backend-dev를 직접 서빙해(`agent_onboarding_config.py` 설계) api도 이제
  consume+dispatch=true다(deploy-backend 스텝 참조). 브라우저(여기, realtime-dev)와
  에이전트(backend-dev)가 서로 다른 프로세스-로컬 큐만 보므로 중복배달은 없다.
- **⚠️story #2135(2026-07-23)**: 이 키 이름이 여태 `REDIS_CONSUME_ENABLED`였다 —
  Settings 필드(`event_broker_redis_consume_enabled`)와 안 맞아 pydantic이 조용히
  무시했다(여기서는 필드 기본값이 우연히 True라 결과만 의도와 같았음). 실제 필드가
  기대하는 키로 정정 — 구 키는 `--remove-env-vars`로 명시 제거.
- **⛔story cd10e123 긴급수정(2026-07-21, codex 리서치 검증 중 적발)**: `REDIS_URL`·
  `EVENT_BROKER_REDIS_DUAL_PUBLISH_ENABLED`·`EVENT_BROKER_REDIS_DISPATCH_ENABLED` 셋
  다 여태 여기 없는 순수 수동 Cloud Run env였다 — realtime은 이미 LISTEN이 꺼져있고
  Redis가 유일한 dispatch 경로라, 이 서비스가 재배포/재생성될 때 이 셋이 기본값
  (false/None)으로 되돌아가면 두 전송경로 동시 무효화(실시간 전면정지)가 된다. 이
  스텝은 이미 dev 전용 가드 안이라 true를 직접 명시해도 안전(`PG_LISTEN_ENABLED=false`
  와 동일 컨벤션) — `REDIS_URL`만 변수(연결문자열은 환경별로 다르므로).
- **story #2178(2026-07-24, 까심 #2158 회귀검증에서 적발 → PO가 전수로 넓힘)**:
  deploy-backend는 12키를 넘기는데 이 스텝은 8키뿐이라 backend·realtime 두 서비스가
  다른 플래그 세트로 돌고 있었다 — 그 차이 자체가 어디에도 선언된 적이 없어 "켰다"고
  믿는 사고가 반복됐다(#2158 `SSE_TRANSIENT_REPLAY_ENABLED`가 정확히 그 사고:
  `record()`는 backend-dev에서 돌아 정상이었는데, 실제 브라우저 SSE를 서빙하는 건 이
  realtime-dev라 `replay()`가 이 서비스에서 한 번도 안 돌고 있었다). 5종 전수 판정
  (코드 경로 실증, 값보다 "왜 다른지" 선언이 본체):
  - ⭐`SSE_TRANSIENT_REPLAY_ENABLED` 진짜 누락 — replay 대상 연결이 실제로 여기
    (realtime-dev의 `agent_event_stream`)에 있다. 즉시 배선.
  - ⭐`SSE_LEASE_REDIS_ENABLED` 진짜 누락 — `events.py`의 `sse_lease.acquire/refresh/
    release`가 바로 이 파일의 `agent_event_stream` 안에서 직접 호출된다(연결 시점·30초
    하트비트마다·해제 시). realtime-dev가 다인스턴스(`_REALTIME_MIN/MAX_INSTANCES`=2~8)
    라 이게 꺼져 있으면 #2121이 고치려던 전역 429/503 캡이 인스턴스별로 쪼개져 그 결함이
    이 서비스에서 그대로 재현된다. 즉시 배선.
  - `PRESENCE_REDIS_ENABLED` 의도적 off(무해) — `chat_presence`는 이 파일(`events.py`)
    어디에도 import/호출이 없다. 쓰기·읽기 전부 `conversations.py`/`team_presence.py`
    (REST 라우트)에만 있어 backend-dev에서만 실행된다.
  - `PRESENCE_ONLINE_REDIS_ENABLED` 의도적 off(무해) — 30초 SSE-틱 hot-path 기록은
    `agent_gateway.py`의 `/agent/stream`(에이전트 전용, backend-dev가 직접 서빙)에만
    있다. 이 파일의 `agent_event_stream`(브라우저 전용)엔 presence_online 참조가
    전혀 없다.
  - `FANOUT_WAKE_REDIS_ENABLED` 의도적 off(무해) — `wake_agent()`는 REST 뮤테이션
    라우트에서만 호출되고, 대상 큐(`_agent_connections`)도 에이전트 키인데 에이전트는
    backend-dev에만 붙는다 — realtime-dev엔 그 큐 자체가 존재한 적이 없다.

  위 두 건(누락)만 배선하고 나머지 셋은 의도적으로 그대로 둔다 — 한 덩어리로 "다 켜자"
  하지 않는다(PO 지시).
  - ⚠️이 판정이 딛고 선 전제(오르테가군 PR 리뷰 지적, 2026-07-24) — 위 세 건의 "의도적
    off" 판정은 **"realtime-dev에는 브라우저만 붙는다"**는 현재 라우팅 전제 위에 서
    있다. 이 서비스는 backend와 **같은 풀 이미지**를 돌리므로 `/agent/stream`
    (`agent_gateway.py`) 라우트 자체는 살아 있다 — 지금은 에이전트가 항상 backend-dev
    로 붙도록 배선돼 있어(`agent_onboarding_config.py::resolve_backend_direct_url`)
    무해할 뿐이다. **그 라우팅이 바뀌어 에이전트가 realtime-dev에도 붙게 되면 이 판정
    전체를 재검토할 것** — 오늘 이 사달(#2178)의 근본원인이 정확히 "전제가 어디에도
    안 적혀 있었던 것"이라, 판정 근거뿐 아니라 판정이 무너지는 조건까지 여기 남긴다.
- **story #2442(P0)**: 이 스텝은 위에서 이미 dev 아니면 skip하므로 prod 값(20/10)은
  여기 닿지 않는다(`_DEPLOY_ENV=prod`면 함수 진입 전에 exit 0). 그래도 하드코딩
  `DB_POOL_SIZE=3,DB_MAX_OVERFLOW=1`을 그대로 뒀었다(PO forensic 적발 — 3곳 하드코딩
  중 하나) — SSOT 원칙상 "우연히 같은 값"과 "명시로 같은 값"은 다르다. deploy-backend와
  동일한 substitution으로 교체(dev 기본값 3/1 그대로 — 값 변경 아님, 배선만 정정).

## deploy-backend 인라인 주석 3차 아카이브 (story 4786, 2026-10-26)

deploy-backend가 5,995B(60% 임계 6,000B에 5B 여유 — 합친 뒤 5,911B)까지 차 있어(story 4790의 `,DATABASE_URL_READ` 한 토막만 더해도 넘는다), 맨 위 두 줄 포인터를 한 줄로 합쳤다(값/로직 무변경 — 순수 주석 압축).
합치기 전 원문: `# ⚠️--update-env-vars(additive) 필수·--set-env-vars 금지 · --allow-unauthenticated 필수. 사유 · 이력(env 키별)은` /
`# test_deploy_backend_redis_secret_conflict.py 「deploy-backend 인라인 주석 아카이브」.` (사유는 위 #3124 · #3433 절).
"""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

import pytest
import yaml

_REPO_ROOT = Path(__file__).resolve().parents[2]
_CLOUDBUILD_YAML = _REPO_ROOT / "cloudbuild.yaml"

# cloudbuild.yaml 최상위 substitutions: 블록에 선언된 키 + GCP 내장 substitution.
# story #2421 핫픽스 테스트가 이 목록 밖의 `${...}` 참조를 전부 "이스케이프 안 된 셸 변수"로 간주한다.
_DECLARED_SUBSTITUTIONS = {
    "_AR_REGION", "_AR_REPO", "_DEPLOY_ENV", "_FASTAPI_URL",
    # story #3583-BE(GA4 «고객 소유» 연결) — GA4 OAuth 콜백 redirect_uri 구성용.
    # deploy-backend ENV_VARS가 이제 이 값을 직접 참조(_FASTAPI_URL과 값은 같지만 prod에서
    # GHA가 빈 값으로 override해야 해 별도 substitution으로 둔다).
    "_BACKEND_URL",
    "_BACKEND_MIN_INSTANCES",
    "_BACKEND_MAX_INSTANCES", "_DB_POOL_SIZE", "_DB_MAX_OVERFLOW", "_BACKEND_DB_PGBOUNCER", "_BACKEND_TIMEOUT", "_REALTIME_MIN_INSTANCES",
    "_REALTIME_MAX_INSTANCES", "_REALTIME_TIMEOUT", "_REALTIME_URL", "_FRONTEND_TIMEOUT",
    "_BACKEND_PG_LISTEN_ENABLED", "_BACKEND_REDIS_CONSUME_ENABLED",
    "_BACKEND_REDIS_DISPATCH_ENABLED", "_BACKEND_REDIS_DUAL_PUBLISH_ENABLED", "_REDIS_URL",
    "_BACKEND_FANOUT_WAKE_REDIS_ENABLED",
    "_BACKEND_PRESENCE_REDIS_ENABLED", "_BACKEND_PRESENCE_ONLINE_REDIS_ENABLED",
    "_BACKEND_SSE_LEASE_REDIS_ENABLED", "_BACKEND_SSE_TRANSIENT_REPLAY_ENABLED",
    "_FRONTEND_MIN_INSTANCES", "_FRONTEND_MAX_INSTANCES", "_LICENSE_CONSENT",
    # story 4786 (E-INFRA-DIET) — extra `gcloud run deploy` flags for the CPU allocation (dev `--cpu-throttling`, prod empty); backend + frontend deploy steps.
    "_CPU_FLAGS",
    # story 4786 — the prod fail-closed guard step reads it (first step).
    "_MINS_EXPLICIT",
    # story 4786 — the dev realtime stack switch (deploy-realtime · deploy-realtime-gce).
    # story 4790 — the prod size flags (empty = not sent).
    "_BACKEND_RESOURCES", "_FRONTEND_RESOURCES",
    # story aec3ec09([P1 후속] OAuth 핸드오프 활성화) — LICENSE_CONSENT와 동일 배선 클래스.
    "_FIREBASE_OAUTH_HANDOFF_ENABLED",
    "_NEXT_PUBLIC_APP_URL", "_ADMIN_OPERATOR_AUDIENCE", "_ADMIN_OPERATOR_ALLOWLIST",
    # story #2771 — office-converter(Gotenberg) URL, deploy-office-converter 스텝과 짝.
    "_GOTENBERG_SERVICE_URL", "_OFFICE_CONVERTER_MAX_INSTANCES",
    # story 5128 — the pinned digest of the office-converter image the copy-office-converter-image step puts in our Artifact Registry (and the deploy reads from there).
    "_OFFICE_CONVERTER_IMAGE_DIGEST",
    # story #2887 — avatar 전용 GCS 버킷, deploy-backend dev 분기(ADMIN_OPERATOR_*와 동일 패턴).
    "_GCS_AVATARS_BUCKET",
    # story 620beefc(Threads 이미지 발행) — 채널 미디어 전용 GCS 버킷, deploy-backend dev
    # 분기(ADMIN_OPERATOR_*와 동일 패턴 — prod 버킷 미프로비저닝이라 avatar #3117 이전
    # 형태 그대로 dev 전용).
    "_GCS_CHANNEL_MEDIA_BUCKET",
    # story 4798 — dev 첨부 버킷(dev만 이름을 붙이고 prod는 코드 기본값 그대로) · deploy-backend / deploy-frontend dev 분기 + CORS 스텝.
    "_GCS_MEMO_ATTACHMENTS_BUCKET",
    # story #3079 — realtime path-filter 판정을 GHA에서 계산해 넘기는 skip 플래그(GCE·Cloud Run).
    "_REALTIME_GCE_SKIP", "_REALTIME_CLOUDRUN_SKIP",
    # story 4796 — dev runs on the VM: exactly "true" makes deploy-backend / deploy-frontend / the migrate steps skip (cloud-build.yml sets it for dev).
    "_CLOUD_RUN_APP_SKIP",
    # story #3118(Sign in with Apple) — deploy-backend(bash entrypoint)가 이제 이 3개를
    # 직접 참조한다. _APPLE_TEAM_ID는 이전엔 deploy-frontend(순수 gcloud args 리스트 —
    # 이 가드가 스캔하는 4개 bash 스텝 밖)에서만 쓰여 이 목록에 없어도 무해했으나, backend
    # 쪽으로도 재사용하며 처음 걸린다.
    "_APPLE_SERVICES_ID", "_APPLE_KEY_ID", "_APPLE_TEAM_ID",
    # story #3263(지원v1·5에스컬레이션) — 메일 «고객센터» fiction 정정, 위젯 prod 승격과
    # 같은 커밋으로 묶는 env 분기. deploy-backend ENV_VARS가 이제 이 값을 직접 참조.
    "_SUPPORT_CONTACT_SURFACE_WIDGET",
    # story #3263(같은 스토리 AC1/2) — 에스컬레이션 게이트/DM 배선(requester·approver
    # team_members.id·moonklabs org/project slug). deploy-backend ENV_VARS가 이제 이 4개를
    # 직접 참조.
    "_SUPPORT_ESCALATION_REQUESTER_MEMBER_ID", "_SUPPORT_ESCALATION_APPROVER_MEMBER_ID",
    "_SUPPORT_ESCALATION_TARGET_ORG_SLUG", "_SUPPORT_ESCALATION_TARGET_PROJECT_SLUG",
    # story #4341 — 운영 알림 받는 곳(운영 대화 id). deploy-backend ENV_VARS가 직접 참조.
    "_OPS_ALERT_CONVERSATION_ID",
    # story #4397 — push by person across orgs (settings.push_devices_by_user). deploy-backend ENV_VARS가 직접 참조.
    "_PUSH_DEVICES_BY_USER",
    # story #3279(지원v1·후속) — 운영자 회신 배달 착지 URL. _NEXT_PUBLIC_SUPPORT_GATEWAY_URL은
    # 이전엔 deploy-frontend(순수 gcloud args 리스트 — 이 가드가 스캔하는 4개 bash 스텝 밖)
    # 에서만 쓰여 이 목록에 없어도 무해했으나(_APPLE_TEAM_ID와 동형 선례), deploy-backend
    # 쪽으로도 재사용하며 처음 걸린다.
    "_NEXT_PUBLIC_SUPPORT_GATEWAY_URL",
    # story 194acb63(Phase0 결함·S8 후속) — 발행 글 공개 URL의 랜딩 베이스(dev/prod 동일값,
    # 별개 마케팅 사이트 도메인). deploy-backend ENV_VARS가 이제 이 값을 직접 참조.
    "_PUBLIC_SITE_BASE_URL",
    "PROJECT_ID", "PROJECT_NUMBER", "BUILD_ID", "COMMIT_SHA", "SHORT_SHA",
    "REPO_NAME", "BRANCH_NAME", "TAG_NAME", "REVISION_ID", "LOCATION",
}


# Cloud Build의 substitution 파서가 실제로 훑는 대상 = entrypoint: bash 스텝의 args 블록
# 스칼라 문자열뿐이다(오르테가 실측, 2026-07-23) — YAML 레벨 주석(이 스칼라 밖)은 YAML
# 파서가 먼저 걷어내 Cloud Build가 아예 보지 못한다. 그래서 가드 스캔 스코프를 파일 전체가
# 아니라 이 스텝들로 좁힌다 — 넓히면 순수 YAML 주석(예: 다른 스텝을 설명하는 프로즈 안의
# `${ENV}` 언급)에 오탐이 나서 안전한 주석을 억지로 고치게 만든다. bash entrypoint 스텝이
# 새로 생기면 이 목록에 추가할 것(오르테가 지시 — deploy-realtime도 같은 함정 자리라 포함).
# story #2771 후속(2026-08-19) — deploy-office-converter도 실 substitution(${_DEPLOY_ENV} 등)을
# 쓰는 bash entrypoint라 포함.
_BASH_ENTRYPOINT_STEP_IDS = (
    "deploy-backend", "deploy-realtime", "deploy-office-converter", "apply-gcs-attachments-cors",
    # story 620beefc — 신규 bash entrypoint 스텝(위 docstring 지시: 새로 생기면 이 목록에
    # 추가할 것). ${_DEPLOY_ENV}/${_GCS_CHANNEL_MEDIA_BUCKET} 둘 다 이미 _DECLARED_
    # SUBSTITUTIONS에 있어 스캔 대상에 넣어도 오탐 없음(사전 확認).
    "apply-gcs-channel-media-cors",
    # story 4786 — the prod fail-closed guard (first step).
    "guard-prod-mins",
)


def _extract_step_script(step_id: str) -> str:
    """cloudbuild.yaml의 지정 스텝 bash 스크립트 본문을 그대로 추출(원문 그대로 — $$ 이스케이프 미처리)."""
    doc = yaml.safe_load(_CLOUDBUILD_YAML.read_text())
    step = next(s for s in doc["steps"] if s["id"] == step_id)
    assert step["entrypoint"] == "bash", f"{step_id}가 더 이상 bash entrypoint가 아님 — 이 테스트 갱신 필요"
    # args: ["-c", "<script>"]
    return step["args"][1]


def _extract_deploy_backend_script() -> str:
    return _extract_step_script("deploy-backend")


def _apply_cloudbuild_escaping(script: str) -> str:
    """Cloud Build가 args 문자열을 bash에 넘기기 前 수행하는 `$$` → `$` 치환을 재현.

    story #2421 교훈 — 이 전처리 없이 원문을 바로 bash에 넘기면 `$$`(bash에서 PID로 해석)가
    남아 실제 배포와 다르게 동작한다. 이 함수가 그 간극을 메운다.
    """
    return script.replace("$$", "$")


def _backend_step_env(
    deploy_env: str, redis_url: str = "", gotenberg_url: str = "", support_gateway_url: str = "", **overrides: str,
) -> dict[str, str]:
    """the substitutions deploy-backend reads, as environment variables (set -u kills the script on a missing one); `overrides` replace single values"""
    return {
        **os.environ,
        "_DEPLOY_ENV": deploy_env,
        "_CLOUD_RUN_APP_SKIP": "false",
        "_FASTAPI_URL": "https://example.run.app",
        # story #3583-BE — set -u라 미설정이면 스크립트가 죽는다(_FASTAPI_URL과 동일 이유).
        "_BACKEND_URL": "https://example.run.app",
        "_DB_POOL_SIZE": "3",
        "_DB_MAX_OVERFLOW": "1",
        "_BACKEND_DB_PGBOUNCER": "false",
        "_BACKEND_PG_LISTEN_ENABLED": "true",
        "_BACKEND_REDIS_CONSUME_ENABLED": "false",
        "_BACKEND_REDIS_DISPATCH_ENABLED": "false",
        "_BACKEND_REDIS_DUAL_PUBLISH_ENABLED": "false",
        "_BACKEND_FANOUT_WAKE_REDIS_ENABLED": "false",
        "_BACKEND_PRESENCE_REDIS_ENABLED": "false",
        "_BACKEND_PRESENCE_ONLINE_REDIS_ENABLED": "false",
        "_BACKEND_SSE_LEASE_REDIS_ENABLED": "false",
        "_BACKEND_SSE_TRANSIENT_REPLAY_ENABLED": "false",
        "_REDIS_URL": redis_url,
        "_LICENSE_CONSENT": "agreed",
        # story aec3ec09 — set -u라 미설정이면 스크립트가 죽는다(LICENSE_CONSENT와 동일 이유).
        "_FIREBASE_OAUTH_HANDOFF_ENABLED": "false",
        "_NEXT_PUBLIC_APP_URL": "https://example.run.app",
        "_ADMIN_OPERATOR_AUDIENCE": "https://example-audience.run.app",
        "_ADMIN_OPERATOR_ALLOWLIST": "operator@example.iam.gserviceaccount.com",
        # story #2887 — set -u라 미설정이면 스크립트가 죽는다(ADMIN_OPERATOR_*와 동일 이유).
        "_GCS_AVATARS_BUCKET": "sprintable-avatars-dev",
        # story 620beefc — set -u라 미설정이면 스크립트가 죽는다(GCS_AVATARS_BUCKET과 동일 이유).
        "_GCS_CHANNEL_MEDIA_BUCKET": "sprintable-channel-media-dev",
        # story 4798 — set -u라 미설정이면 스크립트가 죽는다(같은 이유).
        "_GCS_MEMO_ATTACHMENTS_BUCKET": "sprintable-memo-attachments-dev",
        # story #2771 — 기본 빈 문자열(substitutions 기본값과 정합, set -u라 미설정이면 스크립트가
        # 죽는다 — 여기 없으면 이 테스트 전체가 붕괴).
        "_GOTENBERG_SERVICE_URL": gotenberg_url,
        # story #3118 — set -u라 미설정이면 스크립트가 죽는다(GOTENBERG_SERVICE_URL과 동일 이유).
        # 값은 cloudbuild.yaml substitutions 기본값과 정합(비밀 아님, dev/prod 동일).
        "_APPLE_SERVICES_ID": "ai.sprintable.web",
        "_APPLE_KEY_ID": "DF2G3UV649",
        "_APPLE_TEAM_ID": "JN798BC4KC",
        # story #3263 — set -u라 미설정이면 스크립트가 죽는다(APPLE_TEAM_ID 등과 동일 이유).
        # 값은 cloudbuild.yaml substitutions 기본값과 정합(prod 현재값 — 위젯 미승격 상태).
        "_SUPPORT_CONTACT_SURFACE_WIDGET": "false",
        # story #3263(같은 스토리 AC1/2) — 값은 cloudbuild.yaml substitutions 기본값과 정합
        # (빈 문자열 — PO가 dev 배선 시 채움).
        "_SUPPORT_ESCALATION_REQUESTER_MEMBER_ID": "",
        "_SUPPORT_ESCALATION_APPROVER_MEMBER_ID": "",
        "_SUPPORT_ESCALATION_TARGET_ORG_SLUG": "moonklabs",
        "_SUPPORT_ESCALATION_TARGET_PROJECT_SLUG": "sprintable",
        # story #4341 — cloudbuild.yaml substitutions 기본값(빈 문자열 = 미설정)과 정합.
        "_OPS_ALERT_CONVERSATION_ID": "",
        # story #3279 — GOTENBERG_SERVICE_URL과 동일 이유(set -u라 미설정이면 스크립트가
        # 죽는다). 기본 빈 문자열(substitutions 기본값과 정합 — gateway 자체가 아직
        # dev 전용 프로비저닝이라 prod엔 이 값이 없다).
        "_NEXT_PUBLIC_SUPPORT_GATEWAY_URL": support_gateway_url,
        # story 194acb63 — set -u라 미설정이면 스크립트가 죽는다(다른 신규 substitution들과
        # 동일 이유). 값은 cloudbuild.yaml substitutions 기본값과 정합(dev/prod 동일,
        # 시크릿 아님).
        "_PUBLIC_SITE_BASE_URL": "https://sprintable.ai",
        # story #4336 — deploy-backend ENV_VARS가 `--timeout`과 같은 값을 BACKEND_REQUEST_TIMEOUT_SECONDS로 싣는다(set -u).
        "_BACKEND_TIMEOUT": "1800" if deploy_env == "prod" else "3600",
        # story #4397 — GHA sets prod 'false' · dev 'true' (set -u).
        "_PUSH_DEVICES_BY_USER": "false" if deploy_env == "prod" else "true",
    
        **overrides,
    }


def _run_env_vars_assembly(
    deploy_env: str, redis_url: str, gotenberg_url: str = "", support_gateway_url: str = "", var: str = "ENV_VARS",
) -> str:
    """실제 gcloud 호출부만 잘라내고 ENV_VARS 조립 로직까지만 실행 — 실제 배포 없이 결과 문자열만 얻는다."""
    script = _apply_cloudbuild_escaping(_extract_deploy_backend_script())
    # 실제 gcloud run deploy 호출 라인 이후는 잘라내고 ENV_VARS를 echo하도록 붙인다.
    # ⚠️"gcloud run deploy"만으로 찾으면 그 문구를 언급하는 주석(설명 문장)에 먼저 매치된다 —
    # 실제 호출부에만 있는 서비스명까지 포함해 정확히 그 라인을 찾는다.
    marker = "gcloud run deploy sprintable-backend"
    idx = script.index(marker)
    assembly_only = script[:idx] + f'\necho "RESULT_ENV_VARS=${{{var}}}"\n'

    env = _backend_step_env(deploy_env, redis_url, gotenberg_url, support_gateway_url)
    proc = subprocess.run(
        ["bash", "-c", assembly_only],
        capture_output=True, text=True, env=env, check=True,
    )
    for line in proc.stdout.splitlines():
        if line.startswith("RESULT_ENV_VARS="):
            return line[len("RESULT_ENV_VARS="):]
    raise AssertionError(f"ENV_VARS not found in output: {proc.stdout!r}")


def _run_backend_deploy_argv(deploy_env: str, **overrides: str) -> list[str]:
    """the whole deploy-backend step with only gcloud intercepted — the argument list `gcloud run deploy` would receive (story 4786: the minimum and the CPU flag must arrive)"""
    script = _apply_cloudbuild_escaping(_extract_deploy_backend_script())
    env = _backend_step_env(deploy_env, "", **overrides)
    env.update({"PROJECT_ID": "p", "COMMIT_SHA": "c", "_AR_REGION": "asia-northeast3", "_AR_REPO": "r", "_BACKEND_MIN_INSTANCES": "2", "_BACKEND_MAX_INSTANCES": "8", "_CPU_FLAGS": "", "_BACKEND_RESOURCES": ""} | overrides)
    stub = 'gcloud() { printf "ARG=%s\\n" "$@"; }\n'
    proc = subprocess.run(["bash", "-c", stub + script], capture_output=True, text=True, env=env, check=True)
    return [line[len("ARG="):] for line in proc.stdout.splitlines() if line.startswith("ARG=")]


def test_deploy_backend_no_unescaped_shell_vars_in_cloudbuild_substitution_syntax():
    """⭐story #2421/#2423 회귀 방지 핵심 AC — Cloud Build가 build submit 자체를 거부하는 층을 정적으로 잡는다.

    달러중괄호 형태로 스크립트에 등장하는 이름이 cloudbuild.yaml의 substitutions: 선언 또는
    GCP 내장 변수 목록에 없다면, 그건 이스케이프(달러 두 개) 안 된 셸 변수 참조 — 실 Cloud
    Build가 "key ... is not a valid built-in substitution"로 build를 거부한다(부분 배포 없이
    막히지만, dev 파이프라인 전체가 멈춘다 — #2421 실 사고).

    ⛔#2423 재발 교훈 — **주석 줄을 제외하지 않는다.** Cloud Build의 substitution 파서는 args
    문자열 전체를 그냥 문자열로 훑고 bash 주석 여부를 전혀 가리지 않는다. 이전 버전이 주석을
    스캔에서 뺐다가 "이 사고를 설명하는 주석 자신이 그 표기를 예시로 써서 사고를 재현"하는
    것을 놓쳤다 — 그 재발이 이 규칙을 없앤 이유다. 새 주석을 쓸 때도 달러중괄호로 미선언
    이름을 언급하면(설명 목적이라도) 이 테스트가 실패해야 정상이다.

    스캔 범위는 파일 전체가 아니라 `_BASH_ENTRYPOINT_STEP_IDS`의 args 블록 스칼라로 한정한다
    (오르테가 확認, 2026-07-23) — Cloud Build는 그 스칼라 문자열만 보고, YAML 레벨 주석(스텝
    args 밖의 프로즈)은 YAML 파서가 먼저 걷어내 Cloud Build가 아예 못 본다. 파일 전체로
    넓히면 그런 순수 YAML 주석에 오탐이 나서(실측: 다른 스텝을 설명하는 주석이 예시로
    `${ENV}` 를 언급하는 자리) 안전한 문장을 억지로 고치게 된다.
    """
    for step_id in _BASH_ENTRYPOINT_STEP_IDS:
        script = _extract_step_script(step_id)
        # `$$`(이스케이프)로 시작하는 자리는 실제 셸 변수 참조라 스킵 — `$$` 다음 글자부터 다시 스캔.
        # 정규식으로 `$$` 뒤에 오는 참조는 애초에 매치 대상에서 제외(단일 `$`만 substitution 후보).
        # 주석 포함 스크립트 원문 전체를 스캔한다(주석 제외 금지 — 위 docstring 참조).
        unescaped = re.findall(r"(?<!\$)\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?", script)
        unknown = sorted(set(unescaped) - _DECLARED_SUBSTITUTIONS)
        assert not unknown, (
            f"cloudbuild.yaml {step_id} 스텝에 이스케이프 안 된(달러 두 개 누락) 셸 변수로 "
            f"보이는 미선언 substitution 참조 발견(주석 포함 전문 스캔): {unknown} — 셸 변수라면 "
            f"달러 두 개로 이스케이프할 것. 설명 주석이라도 달러중괄호로 이 이름들을 언급하지 말 것."
        )


_CLOUDBUILD_STEP_ARG_BYTE_LIMIT = 10_000


def test_bash_entrypoint_steps_under_cloudbuild_arg_byte_limit():
    """⭐story #3031 핫픽스(2026-08-24) — Cloud Build 실사고: `deploy-realtime` 스텝이
    "invalid .steps field: build step 11 arg 1 too long (max: 10000)"로 dev develop
    배포를 2연속 실패시켰다(4d8014ab3·2406e6f89).

    함정의 본체: 그 스텝은 **문자 수로는 7,590자**(다른 스텝들과 비슷한 규모)였는데
    **UTF-8 바이트로는 11,459바이트**였다 — 한글 완성형 1글자가 UTF-8에서 3바이트라,
    한글 주석이 많은 스텝은 "문자 수 감각"으로 안전해 보여도 실제 한도(Cloud Build는
    **바이트** 기준)를 조용히 넘길 수 있다. 리뷰에서 육안으로 "길다"는 못 느끼면서
    바이트 한도를 넘기는 이 클래스는 다시 재발할 수 있다 — 그래서 문자 수가 아니라
    **`.encode('utf-8')` 길이**로 정적 고정한다(에디터 표시 글자수를 믿지 않는다).

    ⛔PO 리뷰 지적(2026-08-24, PR#3455 1라운드) — 최초 버전은 `_BASH_ENTRYPOINT_STEP_IDS`
    (substitution-escape 가드용 4개 목록, 위)만 순회해 apply-gcs-avatars-cors·
    update-migrate-job·deploy-mcp·deploy-realtime-gce 4개 스텝이 가드 밖이었다 — 이
    함정은 "한글 주석이 자라는 어느 bash 스텝에서든" 재발하는 클래스라 목록 상수(용도가
    다른 가드와 공유하는 고정 집합)로는 원천적으로 사각을 만든다. 그래서 이 가드만큼은
    `entrypoint == "bash"`인 스텝 **전부**를 cloudbuild.yaml에서 동적으로 순회한다(신규
    bash 스텝이 나중에 추가돼도 목록 갱신 없이 자동 커버 — `_BASH_ENTRYPOINT_STEP_IDS`는
    $$ substitution 가드 용도로만 그대로 둔다, 그쪽은 실 substitution 참조가 있는
    스텝만 의도적으로 좁힌 것이라 별개 스코프).

    ⛔이 값(10,000)은 story #3031 사고 당시 GitHub 에러 메시지("max: 10000")를 그대로
    반영한 것 — Cloud Build 쪽 실제 한도가 바뀌면(추정: 인프라 변경 없이는 안 바뀜) 이
    상수도 같이 갱신할 것.
    """
    doc = yaml.safe_load(_CLOUDBUILD_YAML.read_text())
    bash_steps = [s for s in doc["steps"] if s.get("entrypoint") == "bash"]
    assert bash_steps, "cloudbuild.yaml에 bash entrypoint 스텝이 0개 — 이 가드 자체가 무의미해짐(파일 구조 변경 의심)"
    for step in bash_steps:
        script = step["args"][1]
        byte_len = len(script.encode("utf-8"))
        assert byte_len < _CLOUDBUILD_STEP_ARG_BYTE_LIMIT, (
            f"cloudbuild.yaml {step['id']} 스텝 args가 UTF-8 {byte_len}바이트로 Cloud Build "
            f"한도({_CLOUDBUILD_STEP_ARG_BYTE_LIMIT})를 넘김(문자 수={len(script)} — 문자 "
            "수만으로는 안 걸리는 게 story #3031 사고의 정확한 함정). 긴 한글 주석은 "
            "관련 테스트 파일 docstring 등 외부로 옮기고 스텝엔 짧은 포인터만 남길 것."
        )


# story #3124(2026-08-26) — deploy-backend가 9,829/10,000(98.3%, 여유 171B)까지 자라 다음
# env 1~2개 추가만으로도 #3031급 사고가 재발하는 구조였다. 위 test_bash_entrypoint_steps_
# under_cloudbuild_arg_byte_limit()의 <10,000 하드 컷은 "이미 넘은 뒤"에만 CI를 빨갛게
# 한다 — submit 시점까지 아무도 재지 않는 사각과 본질적으로 같은 모양(닥쳐서야 아는 것).
# 90%(9,000B)를 넘는 순간 CI를 미리 빨갛게 해 "다음 PR이 그냥 넘겨버리는" 걸 막는다.
#
# story #3433(2026-09-04, 페드루 PO 決定) — 90% 임계를 통과했던 deploy-backend(89%)·
# deploy-realtime(86%)이 그새 다시 임계 밑에서 자라 있었다(story #3118·620beefc·
# 5b27b32f 등 매 story의 "1~2줄"이 누적) — 90%는 "이미 벼랑 끝"에서야 걸려 예방 효과가
# 없었다. 60%로 낮춰 훨씬 이른 시점에 CI를 빨갛게 한다(이 스토리에서 deploy-backend
# 51%·deploy-realtime 17%까지 낮춘 뒤에도 여전히 통과하는 값 — 임계를 낮추는 것 자체가
# 목적이라 실제로 걸리는 지점이어야 의미가 있다).
_CLOUDBUILD_STEP_ARG_BYTE_WARN_RATIO = 0.6


def test_bash_entrypoint_steps_have_byte_headroom():
    """⭐story #3124(90% 최초 도입)·#3433(2026-09-04, 60%로 하향) — 바이트 한도의 60%
    (6,000B)를 넘는 bash 스텝이 있으면 실패. 하드 한도(10,000B, 위 테스트)와 별개 축 —
    그 테스트는 "이미 넘었다"만 잡고, 이 테스트는 "곧 넘긴다"를 미리 잡는다(구조적 여유
    확保가 이 스토리의 핵심 AC, 그 여유가 실제로 있는지를 이 테스트가 영구히 재확인한다).

    ⛔story #3433 재발 교훈 — 90% 임계였을 때 deploy-backend·deploy-realtime 둘 다 이미
    한 번씩 통과했던(story #3124·이 스토리 직전 상태) 뒤에도 story마다 쌓인 짧은 인라인
    주석 1~2줄이 다시 89%·86%까지 재소진시켰다 — "통과했으니 안전"이 아니라 "임계에
    얼마나 가까운가"가 계속 재측정돼야 한다는 뜻. 60%는 이 스토리가 deploy-backend를
    51%·deploy-realtime을 17%까지 낮춘 뒤 기준으로 고른 값(둘 다 통과하되, 다음 몇 story의
    짧은 추가 정도로는 다시 안 걸리는 여유)."""
    doc = yaml.safe_load(_CLOUDBUILD_YAML.read_text())
    bash_steps = [s for s in doc["steps"] if s.get("entrypoint") == "bash"]
    warn_threshold = int(_CLOUDBUILD_STEP_ARG_BYTE_LIMIT * _CLOUDBUILD_STEP_ARG_BYTE_WARN_RATIO)
    over_threshold = []
    for step in bash_steps:
        byte_len = len(step["args"][1].encode("utf-8"))
        if byte_len >= warn_threshold:
            over_threshold.append(
                f"{step['id']}: {byte_len}B/{_CLOUDBUILD_STEP_ARG_BYTE_LIMIT}B "
                f"({byte_len * 100 // _CLOUDBUILD_STEP_ARG_BYTE_LIMIT}%, 임계 "
                f"{int(_CLOUDBUILD_STEP_ARG_BYTE_WARN_RATIO * 100)}%) — 처방: 서사 주석을 "
                f"이 파일의 '{step['id']} 인라인 주석 아카이브' 절(없으면 새로 만들 것)로 "
                "옮기고 cloudbuild.yaml엔 story번호+한줄 포인터만 남길 것(deploy-backend/"
                "deploy-realtime이 story #3124/#3433에서 이 패턴을 이미 적용)."
            )
    assert not over_threshold, (
        f"bash 스텝이 바이트 한도의 {int(_CLOUDBUILD_STEP_ARG_BYTE_WARN_RATIO * 100)}%"
        f"({warn_threshold}B)를 넘었다 — 다음 env/secret 1~2개 추가로 #3031급 submit 실패가 "
        f"재발할 수 있는 구조:\n" + "\n".join(f"  - {line}" for line in over_threshold)
    )


def test_deploy_backend_is_bash_entrypoint():
    """story #2141 정정 — env 조건분기를 위해 gcloud 단순 args에서 bash로 전환됐다."""
    doc = yaml.safe_load(_CLOUDBUILD_YAML.read_text())
    step = next(s for s in doc["steps"] if s["id"] == "deploy-backend")
    assert step["entrypoint"] == "bash"
    assert "set -euo pipefail" in step["args"][1], "실패 시 배포가 조용히 반쪽 되지 않도록 하는 안전장치 누락"


def test_deploy_backend_dev_includes_plain_redis_url():
    """dev: AUTH 없는 plain Memorystore — 시크릿 바인딩이 없으므로 기존처럼 plain env로 넘긴다."""
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379")
    assert "REDIS_URL=redis://10.164.120.243:6379" in result


def test_deploy_backend_prod_excludes_plain_redis_url():
    """⭐#2141 핵심 AC — prod는 REDIS_URL을 절대 plain env로 안 넘긴다(Secret Manager 바인딩과
    동명 충돌 방지, 값의 유무와 무관하게 키 자체가 없어야 한다)."""
    result = _run_env_vars_assembly("prod", "")
    assert "REDIS_URL" not in result


def test_deploy_backend_dev_includes_rate_limit_backend_redis():
    """story #3418(카디르 실측 2026-09-04) — dev는 REDIS_URL과 같은 분기로
    RATE_LIMIT_BACKEND=redis도 싣는다(REDIS_URL만 있고 이게 없으면 rate_limiter.py::
    get_rate_limiter가 기본값 memory로 계속 남는다)."""
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379")
    assert "RATE_LIMIT_BACKEND=redis" in result


def test_deploy_backend_prod_excludes_rate_limit_backend():
    """AC1 — prod는 선생님 결재 전까지 손대지 않는다(REDIS_URL과 동일 게이트에 묶었으니
    자동으로 같이 빠진다 — 그 사실을 이 테스트가 고정)."""
    result = _run_env_vars_assembly("prod", "")
    assert "RATE_LIMIT_BACKEND" not in result


def test_deploy_backend_dev_includes_admin_operator_env_vars():
    """story #2777 — dev는 ADMIN_OPERATOR_AUDIENCE/ALLOWLIST를 plain env로 넘긴다."""
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379")
    assert "ADMIN_OPERATOR_AUDIENCE=https://example-audience.run.app" in result
    assert "ADMIN_OPERATOR_ALLOWLIST=operator@example.iam.gserviceaccount.com" in result


def test_deploy_backend_prod_excludes_admin_operator_env_vars():
    """⭐story #2777 핵심 AC — prod는 ADMIN_OPERATOR_AUDIENCE/ALLOWLIST를 절대 안 싣는다(⛔대표
    승인 前 prod 결제 개입 전면금지 태세 — require_admin_operator가 미설정을 fail-closed 503으로
    처리해, 이 두 키가 없으면 그 엔드포인트 자체가 prod에서 항상 503)."""
    result = _run_env_vars_assembly("prod", "")
    assert "ADMIN_OPERATOR_AUDIENCE" not in result
    assert "ADMIN_OPERATOR_ALLOWLIST" not in result


def test_deploy_backend_dev_includes_sandbox_channel_enabled():
    """story 5b27b32f — dev는 SANDBOX_CHANNEL_ENABLED=true를 RATE_LIMIT_BACKEND와 동일하게
    리터럴 plain env로 넘긴다(channel_adapters.py의 env 게이트가 이 값 있어야 sandbox
    어댑터를 CHANNEL_ADAPTERS에 등재)."""
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379")
    assert "SANDBOX_CHANNEL_ENABLED=true" in result


def test_deploy_backend_prod_excludes_sandbox_channel_enabled():
    """⭐story 5b27b32f AC5 핵심 전제 — prod는 이 키 자체가 없어야 안전(RATE_LIMIT_BACKEND와
    동일 게이트). 이 키가 prod에 실리면 sandbox 어댑터가 CHANNEL_ADAPTERS에 등재돼
    assert_sandbox_channel_not_registered_in_prod()가 기동 자체를 죽인다 — 이 테스트가
    그 전제(prod엔 애초에 이 키가 없다)를 여기서 먼저 고정한다."""
    result = _run_env_vars_assembly("prod", "")
    assert "SANDBOX_CHANNEL_ENABLED" not in result


def test_deploy_backend_dev_and_prod_both_include_public_site_base_url():
    """story 194acb63 — PUBLIC_SITE_BASE_URL은 REDIS_URL/ADMIN_OPERATOR_*와 달리 dev·prod
    분기 없이 베이스 문자열에 무조건 실린다(별개 마케팅 사이트 도메인, dev/prod 백엔드 어느
    쪽이든 같은 랜딩이 공개 API를 읽는다 — 이 스토리의 계약)."""
    dev_result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379")
    prod_result = _run_env_vars_assembly("prod", "")
    assert "PUBLIC_SITE_BASE_URL=https://sprintable.ai" in dev_result
    assert "PUBLIC_SITE_BASE_URL=https://sprintable.ai" in prod_result


def test_deploy_backend_dev_includes_avatars_bucket_env_var():
    """story #2887 — dev는 GCS_AVATARS_BUCKET을 plain env로 넘긴다(ADMIN_OPERATOR_*와 동일 배선)."""
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379")
    assert "GCS_AVATARS_BUCKET=sprintable-avatars-dev" in result


def test_deploy_backend_prod_includes_avatars_bucket_env_var():
    """⭐story #3117(2026-08-26, prod 실사고 후속) — prod 버킷(gs://sprintable-avatars-prod)을
    PO가 프로비저닝 완료해 REDIS_URL/ADMIN_OPERATOR_*와 같던 "prod엔 키 자체가 없어야 안전"
    유보가 풀렸다. 그 유보가 실사용 503(AVATAR_UPLOAD_NOT_CONFIGURED)으로 터진 게 이 스토리라
    이제 prod는 substitution이 아닌 prod 전용 리터럴 버킷명을 싣는다(dev와 다른 값 — 취급
    혼동 방지 위해 하드코딩 확인)."""
    result = _run_env_vars_assembly("prod", "")
    assert "GCS_AVATARS_BUCKET=sprintable-avatars-prod" in result


def test_deploy_backend_dev_includes_channel_media_bucket_env_var():
    """story 620beefc — dev는 GCS_CHANNEL_MEDIA_BUCKET을 plain env로 넘긴다
    (ADMIN_OPERATOR_*와 동일 배선 — avatar #3117 이전 형태, prod 버킷 미프로비저닝)."""
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379")
    assert "GCS_CHANNEL_MEDIA_BUCKET=sprintable-channel-media-dev" in result


def test_deploy_backend_prod_excludes_channel_media_bucket_env_var():
    """story 620beefc — GCS_AVATARS_BUCKET과 달리(#3117로 prod 버킷 프로비저닝 완료) 채널
    미디어 버킷은 아직 prod가 없다 — ADMIN_OPERATOR_*/GOTENBERG_SERVICE_URL과 동일 원칙으로
    prod엔 이 키 자체가 없어야 안전(channel_post_images.py::
    ChannelImageStorageNotConfiguredError→503 fail-closed)."""
    result = _run_env_vars_assembly("prod", "")
    assert "GCS_CHANNEL_MEDIA_BUCKET" not in result


def test_deploy_backend_includes_gotenberg_service_url_when_set():
    """story #2771 — 부트스트랩 후(_GOTENBERG_SERVICE_URL 채워짐) env var가 실린다."""
    result = _run_env_vars_assembly(
        "dev", "redis://10.164.120.243:6379", gotenberg_url="https://office-converter-dev.example.run.app"
    )
    assert "GOTENBERG_SERVICE_URL=https://office-converter-dev.example.run.app" in result


def test_deploy_backend_excludes_gotenberg_service_url_when_unset():
    """⭐story #2771 부트스트랩 전 상태 — 빈 값이면 키 자체를 안 싣는다(office_conversion.py가
    미설정을 503 fail-closed로 처리하므로 이게 안전한 기본 상태)."""
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379", gotenberg_url="")
    assert "GOTENBERG_SERVICE_URL" not in result


def test_deploy_backend_prod_excludes_gotenberg_service_url_even_when_set():
    """⭐QA catch(카디르군, 2026-08-19) 회귀 방지 — office-converter는 dev 전용 하드게이트
    (deploy-office-converter 스텝)인데 이 배선에 REDIS_URL/ADMIN_OPERATOR_*와 같은 prod
    게이트가 없었다. **값이 채워져 있어도** prod에서는 이 키 자체가 없어야 한다(#2141 원칙과
    동일 — 값 유무가 아니라 키 존재 자체가 신호). substitution에 실수로 값이 남아 있는
    상태를 흉내내 검증(빈 값 fallback에 기대지 않음)."""
    result = _run_env_vars_assembly(
        "prod", "", gotenberg_url="https://office-converter-dev.example.run.app"
    )
    assert "GOTENBERG_SERVICE_URL" not in result


def test_deploy_backend_includes_support_gateway_operator_reply_url_when_set():
    """story #3279 — support-gateway가 프로비저닝된 뒤(_NEXT_PUBLIC_SUPPORT_GATEWAY_URL
    채워짐) 운영자 회신 착지 URL이 실린다(기존 값에 경로만 이어붙임)."""
    result = _run_env_vars_assembly(
        "dev", "redis://10.164.120.243:6379", support_gateway_url="https://support-gateway-dev.example.run.app"
    )
    assert (
        "SUPPORT_GATEWAY_OPERATOR_REPLY_URL="
        "https://support-gateway-dev.example.run.app/api/v1/internal/operator-replies"
    ) in result


def test_deploy_backend_excludes_support_gateway_operator_reply_url_when_unset():
    """빈 값이면 키 자체를 안 싣는다(operator_reply_delivery.py가 미설정을 fail-closed로
    처리하므로 이게 안전한 기본 상태 — GOTENBERG_SERVICE_URL과 동일 원칙)."""
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379", support_gateway_url="")
    assert "SUPPORT_GATEWAY_OPERATOR_REPLY_URL" not in result


def test_deploy_backend_prod_excludes_support_gateway_operator_reply_url_even_when_set():
    """GOTENBERG_SERVICE_URL의 prod 게이트 회귀(카디르 QA 2026-08-19)와 동일 클래스를
    처음부터 막는다 — 값이 채워져 있어도 prod에서는 키 자체가 없어야 한다(support-gateway
    자체가 아직 dev 전용 프로비저닝)."""
    result = _run_env_vars_assembly(
        "prod", "", support_gateway_url="https://support-gateway-dev.example.run.app"
    )
    assert "SUPPORT_GATEWAY_OPERATOR_REPLY_URL" not in result


def test_deploy_backend_includes_support_gateway_escalation_resolution_url_when_set():
    """story #183fe7a5 — operator-reply URL과 같은 게이트(위 세 테스트와 동형 트리플릿)."""
    result = _run_env_vars_assembly(
        "dev", "redis://10.164.120.243:6379", support_gateway_url="https://support-gateway-dev.example.run.app"
    )
    assert (
        "SUPPORT_GATEWAY_ESCALATION_RESOLUTION_URL="
        "https://support-gateway-dev.example.run.app/api/v1/internal/escalation-resolution"
    ) in result


def test_deploy_backend_excludes_support_gateway_escalation_resolution_url_when_unset():
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379", support_gateway_url="")
    assert "SUPPORT_GATEWAY_ESCALATION_RESOLUTION_URL" not in result


def test_deploy_backend_prod_excludes_support_gateway_escalation_resolution_url_even_when_set():
    result = _run_env_vars_assembly(
        "prod", "", support_gateway_url="https://support-gateway-dev.example.run.app"
    )
    assert "SUPPORT_GATEWAY_ESCALATION_RESOLUTION_URL" not in result


def test_deploy_backend_dev_env_vars_unchanged_by_prod_branch():
    """dev 경로 무회귀 — prod 분기 추가가 dev의 다른 필드에 영향을 주지 않는다."""
    result = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379")
    assert result == (
        "FASTAPI_URL=https://example.run.app,BACKEND_URL=https://example.run.app,"
        "DB_POOL_SIZE=3,DB_MAX_OVERFLOW=1,"
        "DB_PGBOUNCER=false,"
        "PG_LISTEN_ENABLED=true,EVENT_BROKER_REDIS_CONSUME_ENABLED=false,"
        "EVENT_BROKER_REDIS_DISPATCH_ENABLED=false,EVENT_BROKER_REDIS_DUAL_PUBLISH_ENABLED=false,"
        "FANOUT_WAKE_REDIS_ENABLED=false,PRESENCE_REDIS_ENABLED=false,"
        "PRESENCE_ONLINE_REDIS_ENABLED=false,SSE_LEASE_REDIS_ENABLED=false,"
        "SSE_TRANSIENT_REPLAY_ENABLED=false,LICENSE_CONSENT=agreed,"
        "NEXT_PUBLIC_APP_URL=https://example.run.app,DEPLOY_ENV=dev,"
        "FIREBASE_OAUTH_HANDOFF_ENABLED=false,"
        # story #3118 — 베이스 ENV_VARS 조립 문자열의 맨 끝(FIREBASE_OAUTH_HANDOFF_ENABLED
        # 다음)에 이어붙는다 — REDIS_URL/ADMIN_OPERATOR_*/GCS_AVATARS_BUCKET은 그 뒤에
        # 조건부로 append되는 후속 라인이라 실제 순서상 APPLE_*·SUPPORT_CONTACT_SURFACE_
        # WIDGET(story #3263 AC3)·SUPPORT_ESCALATION_*(같은 스토리 AC1/2, 베이스 문자열
        # 맨 끝에 순서대로 추가)가 먼저 온다.
        "APPLE_SERVICES_ID=ai.sprintable.web,APPLE_KEY_ID=DF2G3UV649,APPLE_TEAM_ID=JN798BC4KC,"
        "SUPPORT_CONTACT_SURFACE_WIDGET=false,"
        "SUPPORT_ESCALATION_REQUESTER_MEMBER_ID=,SUPPORT_ESCALATION_APPROVER_MEMBER_ID=,"
        "SUPPORT_ESCALATION_TARGET_ORG_SLUG=moonklabs,SUPPORT_ESCALATION_TARGET_PROJECT_SLUG=sprintable,"
        # story 194acb63 — 베이스 문자열 맨 끝(SUPPORT_ESCALATION_TARGET_PROJECT_SLUG 다음)에
        # 이어붙는다 — REDIS_URL 등 조건부 append는 그 뒤.
        "PUBLIC_SITE_BASE_URL=https://sprintable.ai,"
        # story #4341 — 베이스 문자열 맨 끝(PUBLIC_SITE_BASE_URL 다음). 빈 값 = 운영 알림 미설정(not_configured).
        "OPS_ALERT_CONVERSATION_ID=,"
        "BACKEND_REQUEST_TIMEOUT_SECONDS=3600,"  # story #4336 — `--timeout`과 같은 값(워커 틱 예산)
        "PUSH_DEVICES_BY_USER=true,"  # story #4397 — dev: push by person across orgs
        "REDIS_URL=redis://10.164.120.243:6379,RATE_LIMIT_BACKEND=redis,"
        "ADMIN_OPERATOR_AUDIENCE=https://example-audience.run.app,"
        "ADMIN_OPERATOR_ALLOWLIST=operator@example.iam.gserviceaccount.com,"
        "GCS_AVATARS_BUCKET=sprintable-avatars-dev,"
        # story 620beefc — GCS_AVATARS_BUCKET 조건부 append 바로 뒤에 이어붙는다(cloudbuild.yaml
        # 삽입 순서 그대로).
        "GCS_CHANNEL_MEDIA_BUCKET=sprintable-channel-media-dev,"
        "GCS_MEMO_ATTACHMENTS_BUCKET=sprintable-memo-attachments-dev,"  # story 4798
        # story 5b27b32f — GCS_CHANNEL_MEDIA_BUCKET 조건부 append 바로 뒤(cloudbuild.yaml
        # 삽입 순서 그대로).
        "SANDBOX_CHANNEL_ENABLED=true,"
        # story #4332 — SANDBOX_CHANNEL_ENABLED 조건부 append 바로 뒤(cloudbuild.yaml 삽입 순서 그대로 · dev만).
        "DB_TIMING_LOG_ENABLED=true,"
        # story 4796 — same dev-only block, right after DB_TIMING_LOG_ENABLED (the one switch's value; RUNBOOK §9).
        "PUBLIC_API_URL=https://example.run.app,"
        # story e4fc29fa — SANDBOX_CHANNEL_ENABLED 조건부 append 바로 뒤(cloudbuild.yaml
        # 삽입 순서 그대로).
        "WORDPRESS_TEST_STUB_ENABLED=true,WEBHOOK_TEST_STUB_ENABLED=true"
    )


def test_deploy_backend_removes_db_timing_flag_outside_dev():
    """까디르 4697 ④ — `--update-env-vars`는 추가형이라 dev 아닌 서비스에 손으로 넣은 DB_TIMING_LOG_ENABLED가 남을 수 있다 → 명시 제거.
    dev는 켜고(제거 목록에 없음) · prod는 제거 목록에 있다 · 옛 REDIS_CONSUME_ENABLED 제거는 두 쪽 다 그대로. 같은 키를 켜면서 지우지 않는다."""
    dev_remove = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379", var="REMOVE_ENV_VARS").split(",")
    prod_remove = _run_env_vars_assembly("prod", "", var="REMOVE_ENV_VARS").split(",")
    assert dev_remove == ["REDIS_CONSUME_ENABLED", "XFF_PROBE_ENABLED"]
    assert prod_remove == ["REDIS_CONSUME_ENABLED", "XFF_PROBE_ENABLED", "DB_TIMING_LOG_ENABLED", "PUBLIC_API_URL"]  # story 4796: prod states nothing, so a hand-set value is removed
    dev_env = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379")
    assert "DB_TIMING_LOG_ENABLED=true" in dev_env.split(",")
    assert "DB_TIMING_LOG_ENABLED" not in _run_env_vars_assembly("prod", "")


def test_deploy_removes_xff_probe_flag_everywhere_after_observation():
    """story #4398 — 임시 관측(XFF_PROBE_ENABLED) 코드를 걷은 뒤, 배포 43이 dev에 넣은 값은 `--update-env-vars`가 추가형이라 남는다 →
    백엔드 · 프런트 둘 다 **모든 환경에서** 명시 제거(dev 포함). 켜는 쪽(ENV_VARS)에는 어디에도 없다."""
    for deploy_env, redis in (("dev", "redis://10.164.120.243:6379"), ("prod", "")):
        assert "XFF_PROBE_ENABLED" in _run_env_vars_assembly(deploy_env, redis, var="REMOVE_ENV_VARS").split(",")
        assert "XFF_PROBE_ENABLED" not in _run_env_vars_assembly(deploy_env, redis)
    cloudbuild = (Path(__file__).resolve().parents[2] / "cloudbuild.yaml").read_text()
    frontend = cloudbuild[cloudbuild.index("gcloud run deploy sprintable-frontend"):]
    frontend = frontend[: frontend.index("--quiet")]
    assert "--remove-env-vars=XFF_PROBE_ENABLED" in frontend, frontend
    assert "XFF_PROBE_ENABLED=true" not in cloudbuild


def _run_frontend_deploy_argv(deploy_env: str, cpu_flags: str = "", resources: str = "") -> list[str]:
    """deploy-frontend 스텝을 gcloud만 가로채 실행 — `gcloud run deploy`가 실제로 받는 인자 목록(따옴표 · 단어 나눔 적용 뒤)."""
    script = _apply_cloudbuild_escaping(_extract_step_script("deploy-frontend"))
    stub = 'gcloud() { printf "ARG=%s\\n" "$@"; }\n'
    env = {
        **os.environ,
        "_DEPLOY_ENV": deploy_env, "_CLOUD_RUN_APP_SKIP": "false", "_REALTIME_URL": "https://rt.example", "_APPLE_TEAM_ID": "JN798BC4KC",
        "_MOBILE_APP_LINK_ORIGIN": "https://m.example", "_NEXT_PUBLIC_APP_URL": "https://app.example",
        "_AR_REGION": "asia-northeast3", "PROJECT_ID": "p", "_AR_REPO": "r", "COMMIT_SHA": "c",
        "_FRONTEND_TIMEOUT": "300", "_FRONTEND_MIN_INSTANCES": "1", "_FRONTEND_MAX_INSTANCES": "2", "_CPU_FLAGS": cpu_flags, "_FRONTEND_RESOURCES": resources,
        "_GCS_MEMO_ATTACHMENTS_BUCKET": "sprintable-memo-attachments-dev",  # story 4798
    }
    proc = subprocess.run(["bash", "-c", stub + script], capture_output=True, text=True, env=env, check=True)
    return [line[len("ARG="):] for line in proc.stdout.splitlines() if line.startswith("ARG=")]


def test_deploy_edge_client_ip_secret_attached_on_dev_and_removed_on_prod():
    """story #4398(PO 2026-09-29) — EDGE_CLIENT_IP_SECRET은 dev만 `--update-secrets`로 붙이고, prod는 프런트 · 백엔드 둘 다
    `--remove-secrets`로 명시 제거(«밖은 명시 제거» 규칙 · 손으로 붙인 값도 다음 배포가 뗀다). dev엔 remove가 없다(같은 키 update와
    겹치지 않게). 붙은 적 없는 키 제거는 gcloud `_PruneMapping`(`if var_or_path in mapping: del`)이 건너뛴다."""
    remove = "--remove-secrets=EDGE_CLIENT_IP_SECRET"
    fe_dev, fe_prod = _run_frontend_deploy_argv("dev"), _run_frontend_deploy_argv("prod")
    fe_dev_updates = [e for arg in fe_dev if arg.startswith("--update-secrets=") for e in arg.removeprefix("--update-secrets=").split(",")]  # (story 4798: the list also carries the environment's signing secret)
    assert "EDGE_CLIENT_IP_SECRET=EDGE_CLIENT_IP_SECRET_DEV:latest" in fe_dev_updates, fe_dev
    assert not [a for a in fe_dev if a.startswith("--remove-secrets")], fe_dev
    assert remove in fe_prod, fe_prod
    assert not [a for a in fe_prod if "EDGE_CLIENT_IP_SECRET_DEV" in a], fe_prod

    dev_flag = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379", var="SECRETS_FLAG")
    assert "EDGE_CLIENT_IP_SECRET=EDGE_CLIENT_IP_SECRET_DEV:latest" in dev_flag.split(",")
    assert _run_env_vars_assembly("dev", "redis://10.164.120.243:6379", var="RM_SECRETS") == ""
    assert "EDGE_CLIENT_IP_SECRET" not in _run_env_vars_assembly("prod", "", var="SECRETS_FLAG")
    # story 4790 — 읽기 복제본 바인딩(DATABASE_URL_READ)의 명시 제거는 만료되어 걷었다: prod는 EDGE_CLIENT_IP_SECRET만 명시 제거한다.
    assert _run_env_vars_assembly("prod", "", var="RM_SECRETS") == remove
    script = _extract_deploy_backend_script()
    call = script[script.index("gcloud run deploy sprintable-backend"):]
    assert "$${RM_SECRETS}" in call[: call.index("--quiet")], call


def test_deploy_prod_read_replica_secret_is_in_neither_update_nor_remove():
    """story 4790(INFRA-DIET ⑤ · AC2) — prod 읽기 복제본의 `DATABASE_URL_READ`: 바인딩을 걷은 PR의 `--remove-secrets` 항은 prod 배포로 서비스에서 걷힌 것이 확인된 뒤 만료되어
    걷었다. 이제 이름은 `--update-secrets`에도 `--remove-secrets`에도 없다(어느 쪽이든 되살리면 이 시험이 빨개진다). 읽기 엔진은 값이 비면 primary를 쓴다(database.py `read_engine`)."""
    prod_flag = _run_env_vars_assembly("prod", "", var="SECRETS_FLAG")
    assert not [e for e in prod_flag.removeprefix("--update-secrets=").split(",") if e.startswith("DATABASE_URL_READ=")], prod_flag
    assert "DATABASE_URL_READ" not in _run_env_vars_assembly("prod", "", var="RM_SECRETS").removeprefix("--remove-secrets=").split(",")
    assert "EDGE_CLIENT_IP_SECRET" in _run_env_vars_assembly("prod", "", var="RM_SECRETS").removeprefix("--remove-secrets=").split(",")  # the other explicit removal stays
    # dev는 처음부터 이 키가 없었고 remove도 없다(dev 복제본 인프라 없음).
    dev_flag = _run_env_vars_assembly("dev", "redis://10.164.120.243:6379", var="SECRETS_FLAG")
    assert "DATABASE_URL_READ" not in dev_flag
    assert _run_env_vars_assembly("dev", "redis://10.164.120.243:6379", var="RM_SECRETS") == ""


def test_deploy_backend_gcloud_uses_assembled_remove_list():
    """제거 목록은 위에서 조립한 변수 하나로 넘긴다(고정 문자열로 되돌리면 dev 아닌 쪽 제거가 사라진다)."""
    script = _extract_deploy_backend_script()
    call = script[script.index("gcloud run deploy sprintable-backend"):]
    call = call[: call.index("--quiet")]
    assert "--remove-env-vars=$${REMOVE_ENV_VARS}" in call, call



@pytest.mark.parametrize("deploy_env, timeout", [("dev", "3600"), ("prod", "1800")])
def test_deploy_backend_passes_its_own_request_timeout_to_the_app(deploy_env, timeout):
    """story #4336 — 발행 워커의 틱 예산이 이 서비스의 Cloud Run 요청 시한을 넘지 않게, 배포가 `--timeout`과 같은 `_BACKEND_TIMEOUT`을
    `BACKEND_REQUEST_TIMEOUT_SECONDS`로 싣는다(dev · prod 둘 다)."""
    env_vars = _run_env_vars_assembly(deploy_env, redis_url="redis://example:6379")
    assert f"BACKEND_REQUEST_TIMEOUT_SECONDS={timeout}" in env_vars.split(",")
