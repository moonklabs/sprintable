'use client';

// story 5228 (AC2 · the agents of the main computer, read only) — the AGENTS of the person's pairing in one screen that fits a cell of the menu: a list (a face, a name, whether it is connected) and, one press in, one
// agent (its name, role, runtime, whether it is connected and whether it is reachable now). It only READS: the two lines it asks are rows of the allow table (contracts/wp-gateway-allow-v1.json: `GET /api/team-members` ·
// `GET /api/team-members/{id}`), and the server answers a second computer with agents only and in ten cells (no setting, no key, no webhook, no person). There is NO button to change, recruit, retire or give a key
// to an agent here: those stay on the main computer (story 5236 decides if and how a key is ever made from here) — the one line at the top says so, in place of the buttons.
// The cell draws only inside itself: no tab bar, no address, no heading of its own; the rows are the web's ds `ListRow`, the face the ds `Avatar`, the empty / failed states the ds ones.
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Avatar } from '@/components/ds/avatar';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Chip } from '@/components/ds/chip';
import { EmptyState } from '@/components/ds/empty-state';
import { ErrorState } from '@/components/ds/error-state';
import { ListRow } from '@/components/ds/list-row';
import { fetchWithAuth } from '@/lib/db/client';
import { runtimeLabel } from '@/lib/runtime-capabilities';

/** the ten cells the server tells a second computer about an agent (`GATEWAY_AGENT_FIELDS`), read here as far as the screen draws them */
export interface AgentRow {
  id: string;
  name: string | null;
  avatar_url: string | null;
  is_active: boolean;
  agent_role: string | null;
  runtime_type: string | null;
  verified: boolean | null;
  presence_status: 'online' | 'idle' | 'offline' | null;
}
type Load<T> = { state: 'loading' } | { state: 'failed' } | { state: 'gone' } | { state: 'ready'; value: T };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRESENCE = ['online', 'idle', 'offline'] as const;

/** one entry of an answer, or null when it is not an agent the screen can draw (a person's row would never come: the server forces agents — and a row that is not one is left out, not guessed at) */
export function asAgent(x: unknown): AgentRow | null {
  if (typeof x !== 'object' || x === null) return null;
  const r = x as Record<string, unknown>;
  if (typeof r.id !== 'string' || !UUID.test(r.id) || r.type !== 'agent') return null;
  const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
  return {
    id: r.id,
    name: text(r.name),
    avatar_url: text(r.avatar_url),
    is_active: r.is_active !== false,
    agent_role: text(r.agent_role),
    runtime_type: text(r.runtime_type),
    verified: typeof r.verified === 'boolean' ? r.verified : null,
    presence_status: PRESENCE.find((p) => p === r.presence_status) ?? null,
  };
}

function Face({ agent, size, decorative }: { agent: AgentRow; size?: number; /** the name stands in the same line (a list row is one button: the face holds no focus or tooltip of its own) */ decorative?: boolean }) {
  return <Avatar name={agent.name} actorType="agent" avatarUrl={agent.avatar_url} runtimeType={agent.runtime_type} presenceStatus={agent.presence_status} size={size} decorative={decorative} />;
}

/** «connected» · «not connected yet» · «switched off» — one chip, the first that holds (a switched-off agent is not asked about its connection) */
function StateChip({ agent }: { agent: AgentRow }) {
  const t = useTranslations('chats');
  if (!agent.is_active) return <Chip data-testid="paired-agents-off">{t('chatOnlyAgentsOff')}</Chip>;
  if (agent.verified === true) return <Chip tone="done" dot data-testid="paired-agents-connected">{t('chatOnlyAgentsConnected')}</Chip>;
  if (agent.verified === false) return <Chip data-testid="paired-agents-not-connected">{t('chatOnlyAgentsNotConnected')}</Chip>;
  return null;
}

function kindOf(agent: AgentRow): string | undefined {
  return [agent.agent_role, agent.runtime_type ? runtimeLabel(agent.runtime_type) : null].filter(Boolean).join(' · ') || undefined;
}

function AgentOne({ row, onBack }: { row: AgentRow; onBack: () => void }) {
  const t = useTranslations('chats');
  const [now, setNow] = useState<Load<AgentRow>>({ state: 'ready', value: row }); // (what the list said, until the one read answers — a failed read keeps it)
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/team-members/${row.id}`);
        if (res.status === 404) { if (live) setNow({ state: 'gone' }); return; }
        if (!res.ok) return;
        const one = asAgent(((await res.json()) as { data?: unknown }).data);
        if (live && one) setNow({ state: 'ready', value: one });
      } catch { /* the list's own words stay */ }
    })();
    return () => { live = false; };
  }, [row.id]);
  const agent = now.state === 'ready' ? now.value : null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="paired-agents-open">
      <div className="p-2"><Button type="button" variant="secondary" onClick={onBack} data-testid="paired-agents-back">{t('chatOnlyDocsBack')}</Button></div>
      {agent === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4" data-testid="paired-agents-gone"><EmptyState title={t('chatOnlyAgentsGone')} /></div>
      ) : (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4" aria-label={agent.name ?? t('chatOnlyAgentsUnnamed')}>
          <div className="flex items-center gap-3">
            <Face agent={agent} size={64} />
            <div className="min-w-0">
              <h2 className="m-0 truncate text-ds-title text-ds-ink" data-testid="paired-agents-name">{agent.name ?? t('chatOnlyAgentsUnnamed')}</h2>
              <p className="m-0 truncate text-ds-body text-ds-ink-2" data-testid="paired-agents-kind">{kindOf(agent)}</p>
            </div>
          </div>
          <div><StateChip agent={agent} /></div>
          <div data-testid="paired-agents-note"><Banner tone="info">{t('chatOnlyAgentsMainComputer')}</Banner></div>
        </section>
      )}
    </div>
  );
}

export function PairedAgents() {
  const t = useTranslations('chats');
  const [agents, setAgents] = useState<Load<AgentRow[]>>({ state: 'loading' });
  const [open, setOpen] = useState<AgentRow | null>(null);

  const ask = useCallback(async () => {
    setAgents({ state: 'loading' });
    try {
      const res = await fetchWithAuth('/api/team-members?type=agent');
      if (!res.ok) throw new Error(String(res.status));
      const list = ((await res.json()) as { data?: unknown }).data;
      if (!Array.isArray(list)) throw new Error('shape');
      setAgents({ state: 'ready', value: list.map(asAgent).filter((a): a is AgentRow => a !== null) });
    } catch { setAgents({ state: 'failed' }); }
  }, []);
  useEffect(() => { void ask(); }, [ask]);

  if (open) return <AgentOne key={open.id} row={open} onBack={() => setOpen(null)} />;
  if (agents.state === 'loading') return null;
  if (agents.state !== 'ready') {
    return <div className="flex min-h-0 flex-1 items-center justify-center p-4"><ErrorState title={t('chatOnlyAgentsFailed')} onRetry={() => { void ask(); }} data-testid="paired-agents-failed" /></div>;
  }
  return (
    <section aria-label={t('chatOnlyAgentsList')} className="focus-inset flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto" data-testid="paired-agents">
      <div data-testid="paired-agents-note"><Banner tone="info">{t('chatOnlyAgentsMainComputer')}</Banner></div>
      {agents.value.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4" data-testid="paired-agents-empty"><EmptyState title={t('chatOnlyAgentsEmpty')} /></div>
      ) : (
        <ul className="m-0 list-none p-0">
          {agents.value.map((a) => (
            <li key={a.id}>
              <ListRow
                onPress={() => setOpen(a)}
                leading={<Face agent={a} decorative />}
                title={a.name ?? t('chatOnlyAgentsUnnamed')}
                subtitle={kindOf(a)}
                trailing={<StateChip agent={a} />}
                data-testid="paired-agents-row"
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
