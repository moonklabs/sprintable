import { isSystemPublisher } from '@/lib/runtime-capabilities';

/**
 * story 5122 — WHO sees the row's switch-on/off and the row's «지우기»: ONE line, called by both (never two conditions that can drift). The server's rule is the same for both (an agent's creator
 * or an organisation admin — `assert_agent_owner_mutable`); the screens show them to the admin.
 * story 5161 — moved out of the agent management tab so the chat list's agents window reads the SAME rule (the tab re-exports both; nothing that imported them from there changes).
 */
export function canManageAgentActivation(isAdmin: boolean): boolean {
  return isAdmin;
}

/** story 5122 — «지우기» is offered only on an agent that is switched OFF (the person's own order: deactivate, then delete) and is not the server's own publisher */
export function canRetireAgent(agent: { is_active: boolean; runtime_type?: string | null }, isAdmin: boolean): boolean {
  return canManageAgentActivation(isAdmin) && !agent.is_active && !isSystemPublisher(agent.runtime_type);
}
