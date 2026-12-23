'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createReconnectBackoffState } from './sse-reconnect-backoff';
import { isSessionAlive } from './sse-session-guard';
import { isCursorEligibleEventName } from './sse-cursor-eligibility';
import { createSseLivenessTracker, createVisibilityReconnectState } from './sse-visibility-reconnect';

/**
 * story #2078(E-ARCH 0단계) — presence·notification·chat이 각자 EventSource를 열어 탭당 장수
 * 연결이 3개였다(codex 지적: MAX_SSE_CONNECTIONS=100·containerConcurrency=80 모순의 실질
 * 원인 중 하나). 셋 다 같은 엔드포인트(`/api/event-stream?member_id=`)에 붙고 서버 이벤트만
 * named event로 갈릴 뿐이라 — 연결 자체를 하나로 묶고 이름별 구독만 여럿 두면 된다.
 *
 * 이 모듈은 "연결 하나 + named-event 구독 여러 개" 멀티플렉서다. 기존 3개 훅(use-sse-
 * notifications·use-chat-sse·use-team-presence)의 backoff·lastEventId 전략을 그대로
 * 재사용한다(발명 0) — 그 훅들이 각자 열던 EventSource 하나를 이 매니저가 대신 열고, 훅들은
 * `subscribe(eventName, handler)`로 같은 커넥션에 리스너만 얹는다.
 *
 * story #4698 — 이 모듈이 탭에서 이벤트 스트림을 여는 **유일한** 자리다(롤아웃 플래그 · 독립 EventSource 폴백은 지웠다). 크롬은 끝나지 않는 높은
 * 우선순위 요청이 3개 이상이면 낮은 우선순위 요청(대화 탭 청크 · 프리패치)을 15~20초 붙잡는다(4698 에뮬 실측). 새 소비처는 `subscribe*`만 쓰고, 스트림을 여는 코드를
 * 다른 곳에 두면 sse-single-stream.guard.test.ts가 RED로 막는다.
 *
 * ⚠️ 리스크(PO 지적): 이벤트 리스너 누락 — 예를 들어 A훅이 붙기 전에 B훅이 먼저 커넥션을
 * 열고, A훅이 나중에 subscribe해도 그 이벤트명에 대한 리스너가 실제 EventSource에 안 걸려
 * 있으면 이벤트가 조용히 유실된다. 이 매니저는 subscribe 호출 시점에 그 이벤트명이 처음이면
 * 즉시 `es.addEventListener`를 붙이므로(지연 attach), 구독 순서와 무관하게 항상 커버된다 —
 * dispatch 시점에 `subscribersRef`를 다시 조회하므로 attach 이후 등록된 구독자도 받는다.
 */

// story #2095 — 재연결 backoff는 sse-reconnect-backoff.ts(공용, use-chat-sse.ts·
// use-sse-notifications.ts 폴백 경로와 동일 모듈 재사용)로 뽑았다.

type EventHandler = (data: string, eventId?: string) => void;

/**
 * story #4245 — 연결 직후 서버가 다시 보내는 «백필» 이벤트인지(BE events.py 스트림이 백필 행 data에 `is_backfill: true`를 싣는다).
 * 백필은 이 연결 이전에 이미 일어난 일이라, 마운트 때 한 번 조회한 값(배지 수 등)이 이미 반영하고 있다 — 재조회 트리거로 쓰면 기동마다
 * 같은 요청이 한 번 더 나간다. data가 JSON이 아니거나 필드가 없으면 false(실시간 이벤트로 본다 — 재조회를 놓치지 않는 쪽).
 */
export function isBackfillEvent(data: string): boolean {
  try {
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === 'object' && parsed !== null && (parsed as { is_backfill?: unknown }).is_backfill === true;
  } catch {
    return false;
  }
}

export interface SseMultiplexerHandle {
  /** 이름 있는 SSE 이벤트(예: 'chat:message'·'presence'·'notification') 구독. 구독 순서
   * 무관 — 커넥션이 이미 열려있어도 그 순간부터 즉시 받는다. */
  subscribe: (eventName: string, handler: EventHandler) => () => void;
  /** 이름 없는 기본 `message` 이벤트(use-sse-notifications의 es.onmessage에 해당) 구독. */
  subscribeMessage: (handler: EventHandler) => () => void;
  /** 재연결(open이 처음이 아닐 때)마다 호출 — use-chat-sse의 backfill 트리거용. */
  subscribeReconnect: (handler: () => void) => () => void;
  /** story #2144 — 접근자(getter)로 노출한다. `connected`가 평범한 boolean 필드면 그 값이
   * 바뀔 때마다(재연결 사이클마다) 이 핸들 객체 자체가 새로 만들어져야 하고, 그러면 이
   * 핸들을 effect deps에 둔 모든 소비처(presence·chat·notifications)가 재연결 때마다
   * 구독을 해지→재구독한다 — 그 사이 창에 도착한 이벤트가 유실될 수 있다(#2144 근본).
   * getter는 핸들 자체의 참조를 subscribe 함수들처럼 영구 안정적으로 유지하면서도 `.connected`
   * 접근 시점의 최신값은 그대로 읽게 한다 — 소비처 코드(`mux.connected`)는 무변경. 단
   * getter는 리액티브하지 않다(값이 바뀌어도 리렌더를 유발하지 않음) — 연결 상태 변화에
   * 반응해야 하는 소비처는 이 필드를 폴링하지 말고 `subscribeReconnect`를 쓴다.
   */
  connected: boolean;
  /** story #5215 — has THIS member's connection been open at least once? Another member (another organisation) starts again at false. A getter, for the same reason as `connected`. */
  wasConnected: boolean;
  /** story #4263 — 지금 SSE가 **살아 있는가**(OPEN · 최근 수신이 heartbeat 주기 + 여유 안). 4252가 창 포커스 때 재연결을 건너뛰는 판정
   * (`createSseLivenessTracker` · 지금 소스의 활동만 셈)과 **같은 값**이다 — 소비처가 «SSE가 대신하는 자원»의 포커스 재조회를 생략할지 이것으로
   * 가른다(규칙 사본 0). 호출 시점 값(리액티브 아님). 죽었거나 끊겼던 뒤엔 false → 소비처는 재조회를 유지한다(정확성 우선). */
  isAlive: () => boolean;
  /** story #5215 — a person asked for the connection now: the wait for the next try is dropped and one try is made at once. While a try is under way or the stream is open, nothing happens; while the session is being
   * asked about, the try is made as soon as that answer is in. The waits themselves (1 · 3 · 8 · 30 s) stay as they are. */
  connectNow: () => void;
}

export function useSseMultiplexer(memberId: string | undefined): SseMultiplexerHandle {
  const [connected, setConnected] = useState(false);
  const [wasConnected, setWasConnected] = useState(false);

  const namedSubscribersRef = useRef(new Map<string, Set<EventHandler>>());
  const messageSubscribersRef = useRef(new Set<EventHandler>());
  const reconnectSubscribersRef = useRef(new Set<() => void>());
  const attachedEventNamesRef = useRef(new Set<string>());

  const esRef = useRef<EventSource | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastEventIdRef = useRef<string | null>(null);
  const connectNowRef = useRef<() => void>(() => undefined);
  // story #4252 — 이 커넥션이 최근에 무엇이든 받았는지(open · heartbeat · 이벤트). focus 때 살아 있는 커넥션을 끊지 않는 판정용.
  const livenessRef = useRef(createSseLivenessTracker());
  // story #2940 카디르 QA(PR#3388) HIGH — memberId가 진짜로 바뀐 재실행(마운트가
  // 아니라)인지 판별용. 초기값을 memberId로 잡아 마운트 시점엔 항상 "안 바뀜"이 된다.
  const prevMemberIdForResetRef = useRef(memberId);

  const dispatchNamed = useCallback((eventName: string, data: string, eventId?: string) => {
    // story #2162 — presence·conversation.working처럼 DB Event 행이 없는 B계열은 재개 커서로
    // 승격하지 않는다(안 그러면 재연결마다 서버가 시간기준점을 못 잡아 최근 50건을 통째로 재전송).
    if (eventId && isCursorEligibleEventName(eventName)) lastEventIdRef.current = eventId;
    for (const handler of namedSubscribersRef.current.get(eventName) ?? []) handler(data, eventId);
  }, []);

  const attachIfNeeded = useCallback((eventName: string) => {
    if (attachedEventNamesRef.current.has(eventName)) return;
    const es = esRef.current;
    if (!es) return; // 커넥션 열리면 connect()가 지금까지 구독된 이름 전부를 attach한다.
    attachedEventNamesRef.current.add(eventName);
    es.addEventListener(eventName, (e: Event) => {
      const me = e as MessageEvent<string>;
      // story #4252(까디르 QA HIGH) — 활동은 **지금 소스**의 것만 센다. 재연결로 tracker를 reset한 뒤 옛 소스 큐에 남은 이벤트가
      // 새(좀비일 수 있는) 소스를 «살아 있음»으로 되살리지 않게.
      if (esRef.current === es) livenessRef.current.markActivity();
      dispatchNamed(eventName, me.data, me.lastEventId || undefined);
    });
  }, [dispatchNamed]);

  const subscribe = useCallback((eventName: string, handler: EventHandler) => {
    if (!namedSubscribersRef.current.has(eventName)) namedSubscribersRef.current.set(eventName, new Set());
    namedSubscribersRef.current.get(eventName)!.add(handler);
    attachIfNeeded(eventName);
    return () => { namedSubscribersRef.current.get(eventName)?.delete(handler); };
  }, [attachIfNeeded]);

  const subscribeMessage = useCallback((handler: EventHandler) => {
    messageSubscribersRef.current.add(handler);
    return () => { messageSubscribersRef.current.delete(handler); };
  }, []);

  const subscribeReconnect = useCallback((handler: () => void) => {
    reconnectSubscribersRef.current.add(handler);
    return () => { reconnectSubscribersRef.current.delete(handler); };
  }, []);

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;

    // story #2940 카디르 QA(PR#3388) HIGH — memberId가 실제로 바뀐 재실행이면(org 전환) 옛
    // org에서 받은 마지막 event id를 버린다. 안 버리면 새 org 커넥션 URL에 옛 org의
    // last_event_id가 그대로 실리고, BE(events.py)가 org/member 스코프 없이 그 id의
    // 생성시각만으로 백필 기준시각을 잡아 — 새 org의 더 이른 시각 이벤트가 조용히
    // 백필에서 빠진다("재연결 안 됨"이 "잘못된 커서로 일부 누락"으로 증상만 이동). 최초
    // 마운트에선 리셋하지 않는다(불필요한 전량 백필 방지).
    if (prevMemberIdForResetRef.current !== memberId) lastEventIdRef.current = null;
    prevMemberIdForResetRef.current = memberId;

    // story #4797 — memberId가 없으면(조직 없는 사용자 · 로딩 중 · 로그아웃 직후) 스트림을 열지 않는다. 예전엔 member_id만 빼고 열었고 BE가 400
    // («member_id query parameter required»)으로 거절해, EventSource backoff 재시도가 시간당 ~54번 되풀이됐다. 값이 생기면 deps(memberId)로 이
    // effect가 다시 돌아 바로 연다 · 값이 사라지면(로그아웃 · 조직 전환) 위 cleanup이 열린 스트림을 닫고 여기서 다시 안 연다.
    if (!memberId) return;

    let closed = false;
    const backoff = createReconnectBackoffState();
    // story #2987 — 가시성 복귀로 강제 재연결할 때는 backoff.isReconnect()(과거 onError
    // 이력 여부)가 아니라 이 플래그로 reconnectSubscribers(=chat-view의 backfill fetch 등)를
    // 확실히 태운다. onError를 거치지 않은 강제 재연결이라 backoff 내부 상태는 그대로 두고
    // (실패 카운트·healthy-cycle 판정 오염 방지) 이 자리에서만 별도로 신호한다.
    let pendingForcedReconnect = false;
    let askingSession = false;
    let questions = 0; // (only the newest question's answer counts: an older «still there» must not connect while a newer one is asked)
    let askedNow = false; // (story #5215: pressed while the session was being asked about)

    const connect = () => {
      if (closed) return;
      // story #5215 — whoever connects (the wait's end · the page or the window back · a person) ends the wait: a timer left behind would end this stream later and open another.
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
      esRef.current?.close();

      const url = new URL('/api/event-stream', window.location.origin);
      url.searchParams.set('member_id', memberId); // story #4797 — 위에서 비어 있으면 이미 돌아갔다: member_id 없는 연결은 없다
      if (lastEventIdRef.current) url.searchParams.set('last_event_id', lastEventIdRef.current);

      const es = new EventSource(url.toString(), { withCredentials: true });
      esRef.current = es;
      livenessRef.current.reset();
      // story #4252 — BE가 쉬는 동안 30초마다 보내는 heartbeat을 생존 신호로 받는다(구독자 없음 · 판정 전용).
      es.addEventListener('heartbeat', () => { if (esRef.current === es) livenessRef.current.markActivity(); });
      // 새 커넥션이므로 지금까지 구독된 이름을 전부 다시 attach(지연 attach 캐시 초기화).
      attachedEventNamesRef.current = new Set();
      for (const eventName of namedSubscribersRef.current.keys()) attachIfNeeded(eventName);

      es.onopen = () => {
        if (esRef.current === es) livenessRef.current.markActivity(); // 지금 소스만(#4252 · 위 이름 있는 이벤트와 같은 가드)
        const isReconnect = backoff.isReconnect() || pendingForcedReconnect;
        pendingForcedReconnect = false;
        backoff.onOpen();
        setConnected(true);
        setWasConnected(true);
        if (isReconnect) for (const handler of reconnectSubscribersRef.current) handler();
      };

      es.onmessage = (e: MessageEvent<string>) => {
        if (esRef.current === es) livenessRef.current.markActivity(); // 지금 소스만(#4252)
        if (e.lastEventId) lastEventIdRef.current = e.lastEventId;
        for (const handler of messageSubscribersRef.current) handler(e.data, e.lastEventId || undefined);
      };

      es.onerror = () => {
        setConnected(false);
        // story #2160 — CLOSED는 브라우저가 이미 "복구 불가"로 판정한 것(non-2xx 등, 자동재연결
        // 없음). 세션이 죽은 것인지 업스트림 일시 오류인지 여기선 못 가르므로 세션부터 확認한다.
        const wasFatal = es.readyState === EventSource.CLOSED;
        es.close();
        if (esRef.current === es) esRef.current = null;
        if (closed) return;
        const scheduleRetry = () => {
          // story #4797(codex) — 이 effect가 이미 정리됐으면(memberId가 비거나 바뀜) 재시도를 걸지 않는다: 세션 확認(`isSessionAlive`)은 비동기라 cleanup 뒤에 끝날 수 있고,
          // retryTimerRef는 effect 실행들이 같이 쓰므로 낡은 타이머가 새 스트림의 재시도(`if (retryTimerRef.current) return`)를 막아 SSE가 끊긴 채 남는다.
          // story #5215 — 세션을 확認하는 사이에 새 스트림이 섰으면(창 복귀 등) 타이머를 걸지 않는다: 그 스트림이 끊기면 제 onerror가 건다.
          if (closed || retryTimerRef.current || esRef.current) return;
          const delay = backoff.onError();
          if (askedNow) { askedNow = false; connect(); return; } // (one press, one try)
          retryTimerRef.current = setTimeout(connect, delay);
        };
        if (wasFatal) {
          // 세션이 죽었으면 재시도하지 않는다(fetchWithAuth가 SessionExpiredDialog를 이미 띄웠다).
          askingSession = true;
          questions += 1;
          const question = questions;
          void isSessionAlive().then((alive) => {
            if (question !== questions) return;
            askingSession = false;
            if (alive) scheduleRetry();
            askedNow = false;
          });
          return;
        }
        scheduleRetry();
      };
    };

    connectNowRef.current = () => { // (no wait and no question = open, or a try is under way: nothing to do)
      if (askingSession) askedNow = true;
      else if (retryTimerRef.current) connect();
    };

    connect();

    // story #2987 — 앱이 백그라운드로 갔다 돌아와도 커넥션이 실제로 살아있는지 아무도 확認
    // 안 하던 것(선생님 실사용 지적 "나갔다 들어와야 갱신됨"의 근본원인). readyState는 좀비
    // 커넥션(브라우저가 아직 끊김을 감지 못한 상태)을 못 잡으므로, 숨겨진 시간이 임계값
    // 이상이면 readyState를 안 보고 무조건 강제 재연결한다(sse-visibility-reconnect.ts).
    const visibilityState = createVisibilityReconnectState();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        visibilityState.onHidden();
        return;
      }
      if (visibilityState.onVisible()) {
        pendingForcedReconnect = true;
        connect();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // story #3081(선생님 P0 지시) — visibilitychange 하나만으론 "창은 계속 visible인 채
    // OS 포커스만 오간" 복귀를 못 잡는다(sse-visibility-reconnect.ts 모듈 docstring 참고 —
    // onVisible()은 hidden 이력이 없으면 구조적으로 항상 false). window.focus를 독립
    // 신호로 추가 — hidden 이력과 무관하게 강제 재연결하되 짧은 throttle로 중복 억제.
    // story #4252 — 단, OPEN이면서 최근(heartbeat 주기 + 여유 안)에 받은 게 있으면 살아 있는 커넥션이라 그대로 둔다.
    const handleWindowFocus = () => {
      if (visibilityState.onFocusRegained(livenessRef.current.isAlive(esRef.current?.readyState))) {
        pendingForcedReconnect = true;
        connect();
      }
    };
    window.addEventListener('focus', handleWindowFocus);

    return () => {
      closed = true;
      connectNowRef.current = () => undefined;
      setConnected(false);
      setWasConnected(false);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
      // 카디르 QA(PR#3388) MEDIUM — clearTimeout만으론 stale ref가 남아, 재마운트(예: memberId
      // 전환) 직후 대기 중이던 백오프 재시도의 scheduleRetry()가 `if (retryTimerRef.current)
      // return` 가드에 stale 값으로 걸려 재시도를 건너뛸 수 있었다. null로 명시 리셋.
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      esRef.current?.close();
      esRef.current = null;
    };
  // story #2940(실사고 재현·codex 발견) — org 전환으로 memberId가 바뀌어도 이 effect가
  // 재실행되지 않아(구 deps=[]) 커넥션이 옛 member_id로 남아있었다(그 땐 ref로 최신값만 읽었는데 ref 쓰기는
  // effect를 재실행시키지 않는다 — story #4797에서 ref는 걷었다: connect()는 이 effect의 memberId를 직접 읽는다).
  // memberId를 deps에 편입해 값이 실제로 바뀔 때만(문자열 값
  // 비교라 참조 흔들림에 안 낚임) 재구독을 강제한다 — 그 외 참조 안정적인 항목(attachIfNeeded
  // 등)은 여전히 의도적으로 제외라 disable 유지.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId]);

  // story #2144 — connectedRef는 매 렌더 최신 connected를 반영(렌더 중 ref 대입은 다음
  // 커밋 전에 끝나 안전 — React 규칙상 자기 자신이 렌더링 중인 컴포넌트의 ref를 렌더 중
  // 쓰는 것만 문제고, 이건 그냥 최신값 미러링).
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  const wasConnectedRef = useRef(wasConnected);
  wasConnectedRef.current = wasConnected;

  // 핸들 자체의 참조는 subscribe/subscribeMessage/subscribeReconnect가 이미 영구
  // 안정적이므로(useCallback, 의존성 불변) 이 useMemo도 최초 1회 이후 재계산되지 않는다 —
  // `connected`가 몇 번을 토글해도 핸들 참조는 그대로라, 이 핸들을 effect deps에 둔
  // 소비처가 재연결마다 구독을 해지·재구독하는 일이 없다.
  const isAlive = useCallback(() => livenessRef.current.isAlive(esRef.current?.readyState), []);
  const connectNow = useCallback(() => connectNowRef.current(), []);
  return useMemo(() => ({
    subscribe,
    subscribeMessage,
    subscribeReconnect,
    get connected() { return connectedRef.current; },
    get wasConnected() { return wasConnectedRef.current; },
    isAlive,
    connectNow,
  }), [subscribe, subscribeMessage, subscribeReconnect, isAlive, connectNow]);
}
