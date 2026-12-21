/**
 * story 5161 (AC4) — a hire that starts in the desktop app leaves the page (the browser hands over to the app); coming back by the address `?hire=1` reopens the agents window on «에이전트 추가».
 * What the person had chosen comes back with it: one small snapshot kept in the tab's session storage (never the key — the key is shown once and is never written anywhere).
 */

const STORAGE_KEY = 'sprintable.recruit.resume.5161';
/** a snapshot older than this is a different sitting — it is dropped, not restored */
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

export interface RecruitResumeSnapshot {
  /** the project the hire was made in — a snapshot of another project is never restored */
  projectId: string;
  step: 1 | 2 | 3 | 4 | 5;
  selectedRoleSlug: string | null;
  equipSkip: boolean;
  runtime: string;
  scopeMode: 'org' | 'projects';
  scopeProjectIds: string[];
  /** the hire went through but the start did not — pressing the hero again only starts (never a second hire) */
  hired: { agentId: string; name: string } | null;
  savedAt: number;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveRecruitResume(snapshot: Omit<RecruitResumeSnapshot, 'savedAt'>, now: number = Date.now()): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(STORAGE_KEY, JSON.stringify({ ...snapshot, savedAt: now }));
  } catch {
    /* no memory: the window still reopens, with the choices empty */
  }
}

export function loadRecruitResume(projectId: string, now: number = Date.now()): RecruitResumeSnapshot | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<RecruitResumeSnapshot> | null;
    if (!v || typeof v !== 'object') return null;
    if (v.projectId !== projectId) return null;
    if (typeof v.savedAt !== 'number' || now - v.savedAt > MAX_AGE_MS || v.savedAt > now + 60_000) return null;
    if (v.step !== 1 && v.step !== 2 && v.step !== 3 && v.step !== 4 && v.step !== 5) return null;
    if (typeof v.runtime !== 'string' || (v.scopeMode !== 'org' && v.scopeMode !== 'projects')) return null;
    if (!Array.isArray(v.scopeProjectIds) || !v.scopeProjectIds.every((id) => typeof id === 'string')) return null;
    const hired = v.hired && typeof v.hired.agentId === 'string' && typeof v.hired.name === 'string' ? { agentId: v.hired.agentId, name: v.hired.name } : null;
    return {
      projectId: v.projectId,
      step: v.step,
      selectedRoleSlug: typeof v.selectedRoleSlug === 'string' ? v.selectedRoleSlug : null,
      equipSkip: v.equipSkip === true,
      runtime: v.runtime,
      scopeMode: v.scopeMode,
      scopeProjectIds: v.scopeProjectIds,
      hired,
      savedAt: v.savedAt,
    };
  } catch {
    return null;
  }
}

export function clearRecruitResume(): void {
  const s = storage();
  if (!s) return;
  try {
    s.removeItem(STORAGE_KEY);
  } catch {
    /* nothing to clear */
  }
}
