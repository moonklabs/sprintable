'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { fetchWithAuth } from '@/lib/db/client';

/** the part of an organisation agent the chat list's agents window reads (the server's team-member row) */
export interface OrgAgentRow {
  id: string;
  name: string;
  role: string;
  is_active: boolean;
  runtime_type?: string | null;
  verified?: boolean | null;
  project_id?: string | null;
}

export type OrgAgentsState = 'loading' | 'ready' | 'error';

/**
 * One read for the current organisation, kept with the organisation it was read for: a late answer from before an organisation switch never
 * lands on the new one (a request counter), and after a switch the old organisation's answer is never shown as the new one's.
 * `enabled` false: nothing is read (what was read stays).
 */
function useOrgRead<T>(url: string, parse: (json: unknown) => T, empty: T, enabled: boolean): { value: T; state: OrgAgentsState; refresh: () => Promise<void> } {
  const { orgId } = useDashboardContext();
  const [data, setData] = useState<{ org: string | undefined; value: T; state: OrgAgentsState }>({ org: orgId, value: empty, state: 'loading' });
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    const failed = () => setData((d) => (d.org === orgId && d.state === 'ready' ? d : { org: orgId, value: empty, state: 'error' })); // a re-read that fails keeps what is on screen
    try {
      const res = await fetchWithAuth(url);
      if (mine !== seq.current) return;
      if (!res.ok) { failed(); return; }
      const value = parse(await res.json());
      if (mine !== seq.current) return;
      setData({ org: orgId, value, state: 'ready' });
    } catch {
      if (mine !== seq.current) return;
      failed();
    }
  }, [orgId, url, parse, empty]);

  useEffect(() => {
    if (!enabled) return;
    queueMicrotask(() => { void refresh(); });
    return () => { seq.current += 1; };
  }, [refresh, orgId, enabled]);

  const current = data.org === orgId;
  return { value: current ? data.value : empty, state: current ? data.state : 'loading', refresh };
}

const NO_AGENTS: OrgAgentRow[] = [];
const parseAgents = (json: unknown) => (json as { data?: OrgAgentRow[] }).data ?? NO_AGENTS;
const parseCount = (json: unknown) => (json as { data?: { active?: number } }).data?.active ?? 0;

/**
 * story 5161 — the organisation's agents for the chat list's agents window. Same read as the agents screen (`/api/team-members?type=agent&include_inactive=true`).
 * Read only while `enabled` (the window is open): with 1,000 agents the whole list cost the backend 21–26 ms, and the chat list read it on every open only for the head button's number.
 */
export function useOrgAgents(enabled = true): { agents: OrgAgentRow[]; state: OrgAgentsState; refresh: () => Promise<void> } {
  const { value, state, refresh } = useOrgRead('/api/team-members?type=agent&include_inactive=true', parseAgents, NO_AGENTS, enabled);
  return { agents: value, state, refresh };
}

/** The head button's number before the window has read the list: switched-on agents, counted by the server under the window's own rule (`/api/team-members/agent-count`). */
export function useOrgAgentCount(): { active: number; state: OrgAgentsState } {
  const { value, state } = useOrgRead('/api/team-members/agent-count', parseCount, 0, true);
  return { active: value, state };
}
