'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PresenceStatus } from '@/components/chat/presence-dot';
import { useSseMultiplexerContext } from '@/components/realtime-provider';
import { fetchWithAuth } from '@/lib/db/client';

// 2505d27d: #1356 `GET /api/v2/team-presence` 응답 계약(검증 완료·mismatch 0).
export interface TeamPresenceItem {
  member_id: string;
  name: string;
  avatar_url?: string | null;
  agent_role?: string | null;
  runtime_type?: string | null;
  presence_status?: PresenceStatus | null;
  working: boolean;
  active_story?: { id: string; title: string; status: string } | null;
  // story 4675 (F2) — the computer the agent is bound to now (null = no live desktop key) · the same injection as /team-members
  device_name?: string | null;
  desktop_setup_id?: string | null;
}

/**
 * 2505d27d: 팀 presence — ScrollShell(전역)에서 FAB working-count 배지 + 패널에 공급.
 * R2(da9d1781): 3s 폴 제거 → `presence` SSE 이벤트로 refetch(폴→push·~20req/min→0). 초기 1회 +
 * 이벤트 + 탭 visible 복귀 catch-up(hidden 중 누락 이벤트 보정). presence 이벤트 payload 는 trigger({})라
 * 스냅샷은 refetch 로 확보(BE 계약). `document.hidden` 이면 fetch 0(낭비 가드 유지).
 *
 * story #2078 — RealtimeProvider의 공유 커넥션에 'presence' 이벤트만 구독한다(독립 EventSource를 안 여는).
 * story #4698 — 독립 연결 폴백은 지웠다: Provider 밖이면 스트림 없이 초기 스냅샷 + 탭 복귀 refetch만 한다.
 *
 * story #2139 — 폴백 정책 결정(PO): 주기 폴링은 재도입하지 않는다(#2074 인스턴스 기아 교훈 —
 * 그래서 애초에 걷어낸 것). 대신 **재연결 시 1회 강제 refetch**를 추가한다 — 새 메커니즘이
 * 아니라 `use-chat-sse.ts`가 이미 쓰는 `subscribeReconnect`/`isReconnect` 패턴의 재사용이고,
 * "실시간이 죽으면 조용히 낡는" 구멍의 대부분이 연결이 끊겼다 재연결되는 구간이라 비용 대비
 * 효과가 크다(참고: `sse-reconnect-backoff.ts` 문서 — Cloud Run 60s 요청 타임아웃 때문에
 * 이 재연결 자체가 정상 운영 중 계속 반복되는 예정된 이벤트라, 부수적으로 수십초~1분 단위
 * 백스톱처럼도 작동한다). ⚠️남는 리스크: **연결은 살아있는데 특정 named 이벤트만 안 오는
 * 경우**는 이 폴백으로 못 잡는다(#2139가 정확히 이 형태 — heartbeat·연결 전부 정상인데
 * presence만 0건 관측됨). 그건 폴백이 아니라 배달 경로 자체를 일원화하는 것(#2132)이 답이다.
 *
 * ⚠️2026-07-23 — #2132가 오늘 배달 경로를 살리면서(BE PR#2448) presence가 "처음으로 실제로
 * 오기 시작"한다. PO 실측: 프론트 Cloud Run이 60s마다 강제로 연결을 끊어 전 접속자가 60초
 * 주기로 재연결하고, 재연결 1건마다 BE가 emit_presence 1건을 org 전원에게 push한다 — 즉 접속자
 * M명이면 클라이언트 1개가 분당 최대 M건의 'presence' 이벤트를 받을 수 있다(M명이 각자 60초
 * 주기로 재연결하며 그 각각이 전원에게 push되므로). 아래 세 가드가 이걸 감당한다:
 * ① 디바운스(300ms) — presence 이벤트는 payload 없는 경량 트리거라(trigger({})) 여러 건을
 *   한 번의 refetch로 접어도 정보 손실이 0이다. 300ms는 근접 도착한 이벤트를 한 틱으로 묶기엔
 *   충분하고, 사람이 체감하기엔 여전히 즉시로 느껴지는 값(NN/g 기준 "0.1~1s는 지연 안 느껴짐"
 *   범위 내 — 실제 변경이 뜨는 데 최대 0.3초 더 걸리는 것뿐이라 UX 저하가 아니다).
 * ② in-flight 가드 — 요청이 이미 진행 중이면 새로 안 쏘고, 끝난 뒤 "한 번 더" 필요했는지만
 *   표시해 요청 종료 즉시 재실행한다(그냥 무시하면 그 사이 도착한 최신 변경을 놓친다).
 * ③ 레이스 가드(제일 중요) — 요청마다 단조증가 시퀀스를 붙여, 응답이 왔을 때 그 요청이 여전히
 *   최신 요청인지 확認 후에만 state에 반영한다. 없으면 늦게 도착한 stale 응답이 최신 스냅샷을
 *   덮어써 **틀린 화면을 그리는** 사고가 난다(①②는 비용 문제, ③은 정확성 문제라 성격이 다르다).
 */
const PRESENCE_EVENT_DEBOUNCE_MS = 300;

/** what a `presence` frame says changed: org-wide facts of one member (the server's `emit_presence(changes=…)`) */
type PresenceChange = { member_id: string; presence_status?: PresenceStatus | null; working?: boolean };

/** the frame's `changes`, or null when it carries none (an old server · a caller that cannot say what changed): then the tab asks for the whole list */
export function presenceChangesOf(data: string): PresenceChange[] | null {
  try {
    const changes = (JSON.parse(data) as { changes?: unknown })?.changes;
    if (!Array.isArray(changes) || changes.length === 0) return null;
    return changes.every((c) => c && typeof c === 'object' && typeof (c as PresenceChange).member_id === 'string') ? (changes as PresenceChange[]) : null;
  } catch {
    return null;
  }
}

/** the snapshot with the changes applied — null when a change names someone the snapshot does not hold (an agent added since): only the whole list can say who that is */
export function withPresenceChanges(items: TeamPresenceItem[], changes: PresenceChange[]): TeamPresenceItem[] | null {
  let out = items;
  for (const c of changes) {
    const i = out.findIndex((it) => it.member_id === c.member_id);
    if (i < 0) return null;
    const next = { ...out[i]!, ...('presence_status' in c ? { presence_status: c.presence_status } : {}), ...(typeof c.working === 'boolean' ? { working: c.working } : {}) };
    if (out === items) out = items.slice();
    out[i] = next;
  }
  return out;
}

export function useTeamPresence(active: boolean, orgId?: string): TeamPresenceItem[] {
  const [items, setItems] = useState<TeamPresenceItem[]>([]);
  // the list this hook last handed out (snapshot or patched): a frame's changes are applied to it at once, so whether it holds the members they name is known now, not at the next render
  const shownRef = useRef<TeamPresenceItem[]>([]);
  const mux = useSseMultiplexerContext();

  // story 5031 — the snapshot belongs to ONE organization (the ask `/api/team-presence` carries no organization in its URL: it rides on the session / the fetch interceptor's X-Org-Id), and the shell that holds this hook is NOT remounted by an
  // organization switch (the top bar and the working-count badge are outside the page body's key). When the shell's organization really changes the old number is dropped IN THE RENDER (no frame shows the old organization's count) and the effect
  // below asks again; an organization first known late (it was empty at mount) is only recorded — not a switch.
  const [snapshotOrgId, setSnapshotOrgId] = useState(orgId);
  if (orgId && orgId !== snapshotOrgId) {
    setSnapshotOrgId(orgId);
    if (snapshotOrgId) setItems([]);
  }
  const lastOrgIdRef = useRef(orgId);

  const seqRef = useRef(0);
  // story 5031 — every ask belongs to a GENERATION (= one organization's stretch). The guards below only ever compare asks of the SAME generation: an ask of an organization we have left can neither block the new organization's ask
  // (the in-flight guard), nor have its answer applied, nor touch the new organization's bookkeeping when it ends (its `finally`). The generation is bumped in a layout effect — synchronously in the commit that shows the new
  // organization, before any answer of the old one can be handled and also while the tab is hidden (no ask is started then, so a sequence number alone would not move).
  const genRef = useRef(0);
  const inFlightGenRef = useRef<number | null>(null); // the generation of the ask in flight (null = none)
  const pendingRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // story #2139 — in-flight 가드(②) + 레이스 가드(③). 실제 네트워크 호출은 여기서만 한다.
  const fetchPresence = useCallback(async () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    const gen = genRef.current;
    if (inFlightGenRef.current === gen) { pendingRef.current = true; return; }
    inFlightGenRef.current = gen;
    const mySeq = ++seqRef.current;
    try {
      const res = await fetchWithAuth('/api/team-presence');
      if (!res.ok) return;
      const json = (await res.json()) as TeamPresenceItem[] | { data?: TeamPresenceItem[] };
      // 이 응답을 보낸 뒤에 더 최신 요청이 나갔다면(seqRef가 더 커졌다면) stale이므로 버린다.
      if (seqRef.current === mySeq && genRef.current === gen) {
        shownRef.current = Array.isArray(json) ? json : (json.data ?? []);
        setItems(shownRef.current);
      }
    } catch {
      /* non-critical */
    } finally {
      // an ask of a generation we have left must not clear the in-flight mark or start the follow-up of the NEW generation
      if (genRef.current === gen) {
        inFlightGenRef.current = null;
        if (pendingRef.current) {
          pendingRef.current = false;
          void fetchPresence();
        }
      }
    }
  }, []);

  // story #2139 — 디바운스(①). 'presence' 이벤트가 짧은 창에 몰려 도착해도 refetch는 한 번만
  // 나가게 접는다. 마운트/탭복귀/재연결 트리거는 각자 단발성 신호라 디바운스 없이 즉시 부른다 —
  // in-flight·레이스 가드는 fetchPresence 내부에서 호출자와 무관하게 항상 적용된다.
  const scheduleFetchPresence = useCallback(() => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void fetchPresence();
    }, PRESENCE_EVENT_DEBOUNCE_MS);
  }, [fetchPresence]);

  // story 5031 — an organization switch starts a new generation (see `genRef`): the ask in flight is the OLD organization's, its answer is dropped and it does not block the new ask. A late-known organization (empty at mount) is not a switch.
  useLayoutEffect(() => {
    if (orgId && lastOrgIdRef.current && orgId !== lastOrgIdRef.current) {
      genRef.current += 1;
      shownRef.current = []; // the old organization's list is not patched
      pendingRef.current = false;
    }
    if (orgId) lastOrgIdRef.current = orgId;
  }, [orgId]);

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    void fetchPresence(); // 초기 스냅샷
    const onVisible = () => { if (!document.hidden) void fetchPresence(); }; // hidden 중 누락 보정
    document.addEventListener('visibilitychange', onVisible);

    if (!mux) {
      // Provider 밖 — 스트림 없음(story #4698). 초기 스냅샷과 탭 복귀 refetch만.
      return () => document.removeEventListener('visibilitychange', onVisible);
    }
    // A frame that names what changed is applied to the snapshot here — no ask. Asking the whole list again on every frame was one request per frame per open tab
    // (20 agents + 100 people on one server: 51 of the people's 63 requests/s — docs/agent-activity-ui-slowdown-2026-12.md). The whole list is still asked on mount,
    // on reconnect, on a return to the tab, for a frame without changes, and for a member the snapshot does not hold.
    const unsubPresence = mux.subscribe('presence', (data) => {
      const changes = presenceChangesOf(data);
      if (!changes) { scheduleFetchPresence(); return; }
      // an ask in flight may answer with a list read before this change: ask once more after it (the in-flight guard's follow-up)
      if (inFlightGenRef.current === genRef.current) pendingRef.current = true;
      const next = withPresenceChanges(shownRef.current, changes);
      if (!next) { scheduleFetchPresence(); return; }
      shownRef.current = next;
      setItems(next);
    });
    // story #2139 — 공유 커넥션이 끊겼다 재연결되면 그 구간에 놓쳤을 변경을 강제 refetch로 흡수.
    const unsubReconnect = mux.subscribeReconnect(() => { void fetchPresence(); });
    return () => {
      unsubPresence();
      unsubReconnect();
      document.removeEventListener('visibilitychange', onVisible);
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [active, fetchPresence, scheduleFetchPresence, mux, orgId]);

  return items;
}
