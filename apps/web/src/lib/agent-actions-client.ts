import { fetchWithAuth } from '@/lib/db/client';

/**
 * story 5161 — the three calls behind an agent's «내보내기» (the same endpoints the agents screen's row menu uses: switch off / on · read the delete plan · delete).
 * Plain functions with a closed answer, so the window shows each outcome in words and never a raw server message.
 */

/** switch an agent on or off (`PATCH /api/team-members/{id}` `is_active`) — switching off keeps the key, so it can be switched on again */
export async function setAgentActive(agentId: string, active: boolean): Promise<boolean> {
  try {
    const res = await fetchWithAuth(`/api/team-members/${agentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: active }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** the server's delete PLAN (nothing is changed): how many open stories the agent still holds. `null` = not readable (the dialog still asks; the delete still works) */
export async function readRetirePlan(agentId: string): Promise<number | null> {
  try {
    const res = await fetchWithAuth(`/api/agent-retire/${agentId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dry_run: true }) });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { open_stories?: unknown }; open_stories?: unknown };
    const n = body?.data?.open_stories ?? body?.open_stories;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export type RetireOutcome = { ok: true } | { ok: false; busy: boolean };

/** delete the agent — it cannot be undone. `busy` = the server refused because the agent still holds open stories (`AGENT_RETIRE_BUSY`) */
export async function retireAgent(agentId: string): Promise<RetireOutcome> {
  try {
    const res = await fetchWithAuth(`/api/agent-retire/${agentId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dry_run: false }) });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
    return { ok: false, busy: body?.error?.code === 'AGENT_RETIRE_BUSY' };
  } catch {
    return { ok: false, busy: false };
  }
}
