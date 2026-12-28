// story 5237 (AC2) — the SECOND LINE of an agent's row, as ONE pure function that both screens call: the main computer's agent list (`agent-management-tab.tsx`) and the agents screen of a second computer /
// a phone (`paired-chat/agents-screen.tsx`). The paired screen used to copy the rule by hand and drifted (an English raw role, a «온라인» word the main computer never says). Now the pieces and their order live
// here once: role · projects granted · computer · model not named · the system-publisher sentence · runtime line. A piece the caller does not hold (the second computer is told ten cells of an agent and no more)
// is left OUT by giving it as `undefined` — the row then simply has no such piece; nothing is guessed.
import { agentRoleLabel } from '@/lib/org-role-label';

export type AgentSubtitleKey = 'role' | 'granted' | 'device' | 'modelUnset' | 'system' | 'runtime';
export interface AgentSubtitlePart { key: AgentSubtitleKey; text: string }

/** what the caller holds about the agent — a piece that is not held stays `undefined` (or null) and is not drawn */
export interface AgentSubtitleInput {
  /** the agent's role cell (an org role, a default job key, or any other text — `agentRoleLabel` says which) */
  role?: string | null;
  /** how many projects the agent is granted (the main computer reads it; a second computer is not told) */
  grantedCount?: number;
  /** the computer the agent runs on (hidden where the caller says so by leaving it out) */
  deviceName?: string | null;
  /** true = no model named, the runtime's default runs */
  modelUnset?: boolean | null;
  systemPublisher?: boolean;
  /** the runtime line (`formatAgentRuntimeLine`) */
  runtimeLine?: string | null;
}

export interface AgentSubtitleWords {
  /** the one role translator the screen has (`useTranslations('organization')`) */
  roleT: (key: string) => string;
  granted: (count: number) => string;
  modelUnset: string;
  systemNeutral: string;
}

export function agentSubtitleParts(agent: AgentSubtitleInput, words: AgentSubtitleWords): AgentSubtitlePart[] {
  const parts: AgentSubtitlePart[] = [];
  const roleText = agentRoleLabel(agent.role, words.roleT);
  if (roleText) parts.push({ key: 'role', text: roleText });
  if (typeof agent.grantedCount === 'number') parts.push({ key: 'granted', text: words.granted(agent.grantedCount) });
  if (agent.deviceName) parts.push({ key: 'device', text: agent.deviceName });
  if (agent.modelUnset === true) parts.push({ key: 'modelUnset', text: words.modelUnset });
  if (agent.systemPublisher === true) parts.push({ key: 'system', text: words.systemNeutral });
  if (agent.runtimeLine) parts.push({ key: 'runtime', text: agent.runtimeLine });
  return parts;
}
