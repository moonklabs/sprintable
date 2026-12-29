'use client';

// story 5228 (AC2 · the agents of the main computer, read only) — the AGENTS of the person's pairing in one screen that fits a cell of the menu: a list (a face, a name, whether it is connected) and, one press in, one
// agent (its name, role, runtime, whether it is connected and whether it is reachable now). The agent's SETTINGS are only READ: the two lines it asks are rows of the allow table (contracts/wp-gateway-allow-v1.json: `GET /api/team-members` ·
// `GET /api/team-members/{id}`), and the server answers a second computer with agents only and in ten cells (no setting, no key, no webhook, no person). There is NO button to change, recruit or retire an agent here: those stay on the main computer
// — the one line says so. The KEYS of one agent are made and ended in `agent-keys.tsx` (story 5236 P3 · the owner's phone says yes to each).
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
import { isSystemPublisher, runtimeLabel } from '@/lib/runtime-capabilities';
import { agentSubtitleParts } from '@/lib/agent-subtitle';
import { PairedAgentKeys } from './agent-keys';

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

/** the connection mark, by the rule of the main computer's agent list (story 5237 — `agent-management-tab.tsx`, the screen a person really sees at /organization/workforce): a switched-off agent is a chip of the main computer's word and nothing else
 * (the list of a second computer holds the ACTIVE agents only — the server filters — so it is a defence for a one-agent read that comes after an agent was switched off); a system sender is never told «not connected» (it is not something to connect — the one
 * agent's screen says so in a sentence); an agent that is not connected is the needs-hand chip with the main computer's word; a CONNECTED agent has NO mark of its own, as in the main computer's row — the face's presence dot is the only dot of the row (a «연결됨»
 * word beside a hollow «offline» dot read as two answers to one question). (`connect-rules-v3-agents.tsx` is a screen no server turns on — it is not this rule.) */
function StateChip({ agent }: { agent: AgentRow }) {
  const ts = useTranslations('settings');
  const ta = useTranslations('agents');
  const off = agent.is_active ? null : <Chip data-testid="paired-agents-off">{ts('agentInactiveBadge')}</Chip>;
  if (isSystemPublisher(agent.runtime_type)) return off;
  if (agent.verified === false) return <>{off}<Chip tone="needs-hand" data-testid="paired-agents-not-connected">{ta('agentNotConnected')}</Chip></>;
  return off;
}

/** «online» · «idle» · «offline» in words (the main computer's rows say it in words; the dot of the face is the same fact, drawn) — an agent whose presence is not told reads «offline» there too */
function usePresenceWord(): (agent: AgentRow) => string {
  const tr = useTranslations('connectRulesV3');
  return (agent) => (agent.presence_status === 'online' ? tr('presenceOnline') : agent.presence_status === 'idle' ? tr('presenceIdle') : tr('presenceOffline'));
}

/** the one agent's header line: the runtime. NOT the `agent_role` cell: the main computer's row and chip say the ORGANIZATION role (`agent.role` — «구성원»), which the ten cells of a second computer do not hold; `agent_role` (a job word such as «developer») is
 * not on the main computer's row at all, so drawing it here would be a piece the main computer never says (and the raw English word the story set out to remove) */
function kindOf(agent: AgentRow): string | undefined {
  return (agent.runtime_type ? runtimeLabel(agent.runtime_type) : null) ?? undefined;
}

/** the row's second line — the main computer's `subtitleOf` (one pure function, `lib/agent-subtitle.ts`) given the pieces this screen holds: only whether it is a system sender. Not in the ten cells the server tells a second computer, so NOT drawn:
 * the organization role (`role` — the cell is not told; `agent_role` is another thing and is not put in its place) · the projects granted · the computer's name · «no model named» · the runtime line (the main computer's list draws them) */
function useSubtitleOf(): (agent: AgentRow) => string {
  const to = useTranslations('organization');
  const ta = useTranslations('agents');
  return (agent) => agentSubtitleParts(
    { systemPublisher: isSystemPublisher(agent.runtime_type) },
    { roleT: to, granted: (count) => ta('manageProjectsGranted', { count }), modelUnset: ta('modelUnsetBadge'), systemNeutral: ta('systemPublisherNeutralDescription') },
  ).map((p) => p.text).join(' · ');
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
  const presenceWord = usePresenceWord();
  const ta = useTranslations('agents');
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
              <p className="m-0 truncate text-ds-small text-ds-ink-3" data-testid="paired-agents-presence">{presenceWord(agent)}</p>
            </div>
          </div>
          <div><StateChip agent={agent} /></div>
          {isSystemPublisher(agent.runtime_type) ? <p className="m-0 text-ds-small text-ds-ink-3" data-testid="paired-agents-system">{ta('systemPublisherNeutralDescription')}</p> : null}
          {isSystemPublisher(agent.runtime_type) ? null : <PairedAgentKeys agentId={agent.id} agentName={agent.name ?? t('chatOnlyAgentsUnnamed')} />}
          <div data-testid="paired-agents-note"><Banner tone="info">{t('chatOnlyAgentsMainComputer')}</Banner></div>
        </section>
      )}
    </div>
  );
}

export function PairedAgents() {
  const t = useTranslations('chats');
  const subtitleOf = useSubtitleOf();
  const presenceWord = usePresenceWord();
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
                // (the face's dot is the row's ONE drawn answer to «reachable now»; a person who hears the row is told it in the same word the one agent's screen shows — not drawn)
                title={<>{a.name ?? t('chatOnlyAgentsUnnamed')}<span className="sr-only" data-testid="paired-agents-presence-sr"> {presenceWord(a)}</span></>}
                subtitle={subtitleOf(a) || undefined}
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
