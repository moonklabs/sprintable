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
  // the answer is kept with the organisation it was read for: after a switch the old organisation's agents are never shown as the new one's
  const [data, setData] = useState<{ org: string | undefined; agents: OrgAgentRow[]; state: OrgAgentsState }>({ org: orgId, agents: [], state: 'loading' });
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await fetchWithAuth('/api/team-members?type=agent&include_inactive=true');
      if (mine !== seq.current) return;
      if (!res.ok) {
        setData((d) => (d.org === orgId && d.state === 'ready' ? d : { org: orgId, agents: [], state: 'error' })); // a re-read that fails keeps the list already on screen
        return;
      }
      const json = (await res.json()) as { data?: OrgAgentRow[] };
      if (mine !== seq.current) return;
      setData({ org: orgId, agents: json.data ?? [], state: 'ready' });
    } catch {
      if (mine !== seq.current) return;
      setData((d) => (d.org === orgId && d.state === 'ready' ? d : { org: orgId, agents: [], state: 'error' }));
    }
  }, [orgId]);

  useEffect(() => {
    queueMicrotask(() => { void refresh(); });
    return () => { seq.current += 1; };
  }, [refresh, orgId]);

  const current = data.org === orgId;
  return { agents: current ? data.agents : [], state: current ? data.state : 'loading', refresh };
}
