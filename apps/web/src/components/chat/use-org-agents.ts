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
 * story 5161 — the organisation's agents, read ONCE for the chat list: the head button's number and the window's list are the same answer (a number that disagrees with the list is the bug).
 * Same read as the agents screen (`/api/team-members?type=agent&include_inactive=true`). A late answer from before an organisation switch never lands on the new organisation (a request counter).
 */
export function useOrgAgents(): { agents: OrgAgentRow[]; state: OrgAgentsState; refresh: () => Promise<void> } {
  const { orgId } = useDashboardContext();
  const [agents, setAgents] = useState<OrgAgentRow[]>([]);
  const [state, setState] = useState<OrgAgentsState>('loading');
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await fetchWithAuth('/api/team-members?type=agent&include_inactive=true');
      if (mine !== seq.current) return;
      if (!res.ok) {
        setState((s) => (s === 'ready' ? s : 'error')); // a re-read that fails keeps the list already on screen
        return;
      }
      const json = (await res.json()) as { data?: OrgAgentRow[] };
      if (mine !== seq.current) return;
      setAgents(json.data ?? []);
      setState('ready');
    } catch {
      if (mine !== seq.current) return;
      setState((s) => (s === 'ready' ? s : 'error'));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => { void refresh(); });
    return () => { seq.current += 1; };
  }, [refresh, orgId]);

  return { agents, state, refresh };
}
