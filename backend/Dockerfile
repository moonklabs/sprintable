# story #2640(P0 실사고, 2026-08-13 21:05): docker.io 익명 pull이 429로 Cloud Build를
# 죽였다(build beb26450) — mirror.gcr.io로 전환해 그 rate-limit 표면 자체를 없앤다.
# Docker daemon registry-mirror 설정이 아니라 FROM에 직접 참조하는 방식(Cloud Build 표준
# `gcr.io/cloud-builders/docker` 스텝은 daemon.json을 못 건드림) — 실측(2026-08-14, 디디):
# 흔치 않은 태그도 온디맨드 fetch-through 성공, 존재하지 않는 태그는 정상 404("not found") —
# 캐시 미스가 조용히 깨지는 새 실패 모드가 아님을 확認. ghcr.io(uv 바이너리, 아래)는
# docker.io가 아니라 이번 스코프 밖(story AC가 docker.io만 대상).
FROM mirror.gcr.io/library/python:3.12-slim

WORKDIR /app

# uv 설치
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

# 의존성 설치 (레이어 캐싱)
# story 19754b93(E-RECRUIT S15): uv.lock 미COPY라 이미지가 실제로 lock-pin 안 됐음(까심 S13 QA
# 실측 — alembic 1.18.5 vs uv.lock 1.18.4 드리프트). --frozen: lock 재계산 없이 uv.lock 그대로만
# 설치(pyproject.toml과 lock이 어긋나면 조용히 재resolve 대신 build 자체를 실패시켜 드리프트를
# 빌드 타임에 잡는다).
COPY pyproject.toml uv.lock .
RUN uv sync --no-dev --frozen

# 소스 복사
COPY app/ app/
COPY ee/ ee/
# E-MCP-HTTP S2: sprintable_mcp 패키지 동봉 — 동일 backend 이미지를 command override(`python -m
# sprintable_mcp`·TRANSPORT=http)로 sprintable-mcp-dev Cloud Run 서비스로도 구동(별 빌드 0). backend
# pyproject 가 mcp+uvicorn 보유라 deps 충족.
COPY sprintable_mcp/ sprintable_mcp/
COPY alembic.ini .
COPY alembic/ alembic/
COPY bootstrap.py .
# 런타임 잡 스크립트 동봉: scripts/jobs/(`python -m scripts.jobs.<name>`·namespace 패키지·신규 잡 자동 포함)
# + scripts/migrate.sh(표준 sprintable-migrate{,-dev} 잡 command=`/app/scripts/migrate.sh`·env guard+CWD 보정+
# `exec alembic upgrade head`). ⚠️migrate.sh 는 #1666서 `COPY scripts/`→`scripts/jobs/`로 좁히며 이미지서
# 누락돼 마이그 잡 exec 실패했음(provision_migrate_job.sh 는 옛 경로 참조=계약 드리프트) — 명시 COPY 로 복원.
# deploy/setup/provision .sh·RUNBOOK 등 비-런타임은 scripts/ 루트에 남겨 제외 유지(recon-surface 최소).
COPY scripts/jobs/ scripts/jobs/
COPY scripts/migrate.sh scripts/migrate.sh
# git mode 100755 라 COPY 가 +x 보존하나, critical infra 라 명시(belt-and-suspenders·잡 직접 exec).
RUN chmod +x scripts/migrate.sh

# non-root 사용자 생성 + /app 소유권 변경 (uv .venv 포함)
RUN useradd --create-home --shell /bin/bash appuser \
    && chown -R appuser:appuser /app

ENV PATH="/app/.venv/bin:$PATH"

# story #4513: what this image is — the commit (cloudbuild --build-arg APP_COMMIT_SHA=${COMMIT_SHA}) and the build time. The
# layer uses the build-arg, so a new commit always rebuilds it (--cache-from never hands back an old time). Read by the
# health endpoint (app/core/build_info.py); «unknown» when built without the arg.
ARG APP_COMMIT_SHA=unknown
RUN date -u +%Y-%m-%dT%H:%M:%SZ > /app/.build_time && echo "build ${APP_COMMIT_SHA}"
ENV APP_COMMIT_SHA=${APP_COMMIT_SHA}

USER appuser

EXPOSE 8000

# story #2060(SID f2fe1c5e #2040 AC5 후속): timeout_graceful_shutdown 기본값이 uvicorn 0.46.0에서
# None(무기한)이다(server.py:271-300 — 활성 커넥션이 다 끝나야 lifespan.shutdown()을 부른다). 이
# 서비스는 장수명 SSE 스트림(text/event-stream)을 서빙하므로 클라이언트가 SIGTERM 시점에 안
# 끊겨 있으면 pg_pubsub LISTEN 정리(main.py lifespan finally)가 영영 안 불리고 Cloud Run의
# SIGKILL(terminationGracePeriodSeconds 기본 10초, dev/prod 둘 다 미설정=기본값 — 오르테가군
# gcloud 실측 2026-07-20)에 그대로 죽는다 — 오늘 실측된 67분짜리 좀비 LISTEN 연결의 근본원인.
# 5초: 드레인 5초 + 정리(밀리초 단위) 5초 여유 — 10초 한도 안에서 안전 마진(8초는 정리에 2초만
# 남아 아슬아슬해 기각).
# story 5153 (work-space pipe, before WP_PIPE_ENABLED is turned on): the WebSocket size limits are ONE setting for every WebSocket route of this process
# (the chat hub and the pipe). uvicorn's defaults — 16 MiB per message, 32 queued — measured on a local stand-in server (Mac · loopback · the pipe route +
# registry, no database; backend/scripts/wp_ws_limits_measure.py): 16 sockets of one address, each sending a frame of the maximum size, made it hold
# +555 MiB, against this container's 800 MiB (deploy/vm/compose.yml mem_limit; what the real app holds besides is not measured). With the values
# below the same 16 sockets held +17 MiB. 512 KiB is 1.33 × the biggest line a normal client writes (393,290 B: a 128 KiB message content of 4-byte
# characters, written by a client that escapes them as \uXXXX, with a conversation_id; a line padded or escaped beyond that is refused on purpose) and
# 8 × the pipe's biggest message (65,540 B); queue 8 is 2 × the smallest queue (4) that kept a burst of 50 chat lines as fast as the default.
# Compression (--ws-per-message-deflate) stays at uvicorn's default (on) for every route EXCEPT the pipe's: `--ws app.core.ws_protocol:PipeAwareWebSocketProtocol` makes
# the pipe route refuse the extension (PO ruling 12-09: it carries only encrypted bytes, and Android's OkHttp offers compression on every upgrade, which the app cannot turn off).
# tests/test_5153_ws_limits_start_command.py reads THIS line and runs it. Other ways this app is started do NOT carry these flags: docker-compose.yml
# (local development), the E2E job in .github/workflows/ci.yml, and backend/scripts/deploy_realtime_gce.sh (retired by story 4786).
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-graceful-shutdown", "5", "--ws", "app.core.ws_protocol:PipeAwareWebSocketProtocol", "--ws-max-size", "524288", "--ws-max-queue", "8"]
