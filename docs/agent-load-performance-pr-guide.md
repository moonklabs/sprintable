# 에이전트용 가이드 — `feat/agent-load-performance` PR (동시 접속 성능개선)

이 PR을 리뷰하거나 배포하거나 되돌리는 에이전트가 읽는 문서다. 수치와 원인은 `docs/scale-test-100-people-2000-agents-log.md`, `docs/agent-activity-ui-slowdown-2026-12.md`에 있다.

## 1. 무엇이 바뀌었나

결과가 같은 성능 수정이 대부분이다. 아래 표는 결과가 **같지 않은** 것만 모았다. 리뷰할 때는 이것부터 확인한다.

| # | 바뀐 점 | 코드 | 깨질 수 있는 곳 |
|---|---|---|---|
| 1 | `presence` · `onboarding.rail_signal` · `attention.changed`를 에이전트 스트림에 보내지 않는다 (`push_to_org_members(member_ids=None)`) | `backend/app/routers/events.py` | 저장소 밖에서 이 신호를 읽는 에이전트. 저장소 안(MCP · 데스크톱 · 플러그인)에는 이 신호를 읽는 곳이 없다 |
| 2 | `presence`는 조직마다, `conversation.working`은 방마다 1초에 최대 1회. 마지막 상태는 반드시 간다 | `events.py`의 합치기, 정형 검증 `backend/scripts/verify/coalesced_schedules.py` (스킬 `verify-presence-coalescing`) | 중간 상태를 하나하나 세는 클라이언트 |
| 3 | presence 프레임에 바뀐 내용이 붙는다(필드 추가). 웹은 목록을 다시 받지 않고 고친다 | `apps/web/src/components/presence/use-team-presence.ts` | 없음. 필드를 추가했을 뿐이다 |
| 4 | 로그인 후 문서가 활성화 체크리스트를 최대 1초 기다린다. 넘기면 «모름»으로 두고 브라우저가 다시 묻는다 | `apps/web/src/app/(authenticated)/layout.tsx` `ACTIVATION_SSR_WAIT_MS` | 체크리스트가 1초를 넘기는 환경에서는 배너가 한 박자 늦게 뜬다 |
| 5 | SSE «전달됨» 표시를 0.5초마다 모아 쓴다. 기록을 잃은 이벤트는 다시 보내지고, 클라이언트가 중복을 거른다 | `events.py` `_DeliveredStamps` | «전달됨»을 즉시 읽는 코드 |
| 6 | 사람 스트림의 구성원 확인 결과를 1초 동안 재사용한다(WebSocket 쓰기 경로는 매번 확인) | `events.py` | 조직에서 빠진 사람이 최대 1초 더 프레임을 받는다 |
| 7 | 에이전트 받은편지함에서 두 프로젝트에 속한 사람의 이벤트가 두 번 오지 않는다(버그 수정) | `backend/app/routers/agent_gateway.py` `_fetch_events` | 없음 |
| 8 | 채팅 목록 «에이전트 N»은 `GET /team-members/agent-count`로 숫자를 받고, 목록은 창을 열 때 읽는다 | `apps/web/src/components/chat/use-org-agents.ts`, `agents-entry.tsx` | 에이전트가 1,000명을 넘는 조직: 숫자는 실제 수, 목록은 `limit=1000`에서 잘린다(전부터 있던 상한) |

추가만 한 것(기존 호출은 그대로):
- `GET /team-members?id=<uuid>&id=…`: 최대 200개. 넘으면 422.
- `GET /team-members/agent-count`: `{ "active": N }`.

## 2. DB 마이그레이션 — 0514 하나

`backend/alembic/versions/0514_bell_hidden_rule_indexes.py`가 인덱스 2개를 만든다. 데이터는 쓰지도 지우지도 않고, 테이블 정의도 바꾸지 않는다.

| 인덱스 | 테이블 | 정의 |
|---|---|---|
| `ix_conversation_messages_conv_sender` | `conversation_messages` | `(conversation_id, sender_id)` |
| `ix_events_mention_recipient_source` | `events` | `(recipient_id, source_entity_id) WHERE event_type = 'conversation:mention'` |

주의할 점:
- 이 저장소의 마이그레이션은 `CONCURRENTLY`를 쓰지 못한다(0509 · 0511 참고). 그래서 인덱스를 만드는 동안 SHARE 잠금이 걸리고, 그동안 **메시지와 알림 쓰기가 기다린다**. 행이 수십만이면 수 초다.
- `SET LOCAL lock_timeout = '10s'`를 건다. 잠금을 10초 안에 못 잡으면 마이그레이션이 실패하고, 배포를 다시 돌리면 된다(`if_not_exists`라 다시 돌려도 안전하다).
- 쓰기 대기를 아예 없애려면 배포 **전에** 운영 DB에서 아래 두 문장을 사람이 직접 실행한다. 그러면 마이그레이션은 인덱스가 이미 있어서 아무것도 하지 않는다.
  ```sql
  CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_conversation_messages_conv_sender ON conversation_messages (conversation_id, sender_id);
  CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_events_mention_recipient_source ON events (recipient_id, source_entity_id) WHERE event_type = 'conversation:mention';
  ```
  운영 DB에서 실행하는 일이라 에이전트가 직접 하지 않고 사람(인프라 담당)에게 넘긴다.
- 옛 리비전 코드가 0514 스키마 위에서 돌아도 문제없다. 인덱스 이름을 참조하는 코드가 없다.
- 되돌리기: `alembic downgrade 0513`은 두 인덱스만 지운다.
- 확인 방법:
  ```sql
  SELECT indexname FROM pg_indexes WHERE indexname IN ('ix_conversation_messages_conv_sender', 'ix_events_mention_recipient_source');
  ```
  두 줄이 나오면 된다.

운영 설정(uvicorn 워커 수, SSE 상한, DB 풀)은 바꾸지 않았다. `backend/scripts/loadtest/compose.*.yml`은 부하 시험 전용이고 배포에 쓰이지 않는다.

## 3. 검증

기존 테스트의 기대값을 바꾼 곳은 두 군데다. 나머지는 새로 추가했거나, 확인하는 위치만 옮긴 것이다.
- `test_2139_presence_recipient_source_realdb.py`: «에이전트도 presence를 받는다»를 «받지 않는다»로 바꿨다(위 표 1번).
- `test_4774_person_stream_recheck.py`, `test_4774_open_connections_recheck_realdb.py`: «구성원 확인을 매번 한다»를 «1초 동안 재사용하고, 1초가 지나면 다시 확인해 제거를 본다»로 바꿨다(위 표 6번). 4774는 조직에서 빠진 사람의 연결을 끊는 스토리다.

- 백엔드: `-m "not destructive_schema"`로 돌린다. 이 PR이 추가한 실 DB 테스트:
  - `test_team_members_id_filter_realdb.py`
  - `test_team_members_agent_count_realdb.py`
  - `test_bell_hidden_rule_work_per_line_realdb.py`
- 웹: `src/components/chat`, `src/components/presence`의 vitest.
- 부하 판정: 스킬 `verify-sprintable-perf`(`backend/scripts/loadtest/laptop/`), 판정 규칙은 로그 문서의 각 절에 측정 전에 적어 두었다.
- 손으로 비교: `backend/scripts/loadtest/laptop/lan_pair.sh up <tagA> <tagB>` 다음 `load`. 두 버전을 같은 부하로 나란히 띄운다.

## 4. 되돌리기

- 코드: PR을 revert한다. 0514를 남겨 둬도 옛 코드는 그대로 동작한다.
- 위 표 1번만 문제가 되면 `push_to_org_members`에서 에이전트를 빼는 조건 하나만 되돌린다. 커밋 `a1a430170`.
