// story #4427(E-DESKTOP P2 — 첫 실행 설정) — 웹 설정 페이지(/desktop/setup)의 순수 규칙.
// 데스크톱 앱이 설정 코드와 «이 컴퓨터에서 찾은 에이전트» 목록을 주소로 넘겨 이 페이지를 연다(데스크톱 전용 화면 X —
// 이 페이지는 웹 페이지다). 사람은 기본값이 채워진 채 열린 페이지에서 «시작» 한 번만 누른다(유나 시안 v3 · PO 07:14Z 기본값 규칙):
// - 레시피 = 목록 첫째(추천 딱지 없음 — 정의에 추천 값이 없다).
// - 역할 주체: role_actor_kinds[role] = human → 새 에이전트 없이 «시작»을 누른 사람 · agent · either · 선언 없음 → 이 컴퓨터의
//   에이전트(either는 «나»로 바꿀 수 있다). 기본 에이전트 = 찾은 것 중 고정 순서 첫째(Claude Code → Codex).
// - 채널 연결 · 연산 커넥터 stage는 «나중에 연결»(여기서 고르지 않는다 · 4424 할 일 6).
// - 작업 폴더는 제안일 뿐 — 최종 판단은 데스크톱 로컬 층(홈 안 · `..` 없음 …)이 한다(PO 08:15Z).
/** A role's kind from the server (4831): human → the person confirming · agent → one of this computer's agents · either → an agent,
 * or «나». The same union the recipe preset uses. */
import { ENABLED_DESKTOP_RUNTIME_IDS, NO_SIGN_IN_RUNTIME_IDS, RUNTIME_CAPABILITY_WORD, type EnabledDesktopRuntimeId } from '@/lib/desktop-runtimes';

export type RoleActorKind = 'human' | 'agent' | 'either';

/** 데스크톱 앱이 찾는 런타임 — 고정 순서(기본값은 이 순서의 첫째). 셸 runtimes.ts와 같은 id. */
export const DESKTOP_RUNTIMES = ENABLED_DESKTOP_RUNTIME_IDS; // story 5008 (A1): the one list is lib/desktop-runtimes.ts
export type DesktopRuntime = EnabledDesktopRuntimeId;

/** 설정 코드(BE 4424: 43자 base64url). 모양이 틀리면 «코드 없음»과 같게 본다. */
const CODE_RE = /^[A-Za-z0-9_-]{43}$/;

/** `setup` = 설정 id(setup-codes 201) — 이 흐름의 이벤트 session_id. 모양이 틀리면 없음으로. */
export interface SetupQuery { code: string; runtimes: DesktopRuntime[]; setupId: string | null; /** 찾았지만 이 컴퓨터에서 도구를 못 붙이는 것(⑥ · 회사 관리 MCP) — runtimes의 부분집합. */ blocked: DesktopRuntime[]; /** story 4494: 이 컴퓨터에 깔렸지만 바닥보다 낮은 판뿐인 런타임(쓸 수 없음) — runtimes에 없는 것만. */ old?: OldRuntime[];
  /** story #4576 (PO 04:24Z): the app said `caps=move` — it can take a move's exchange (agents with no recipe role). Absent = an app
   *  from before: the page offers «옮기기» turned off with why. Only present when true (the parsed shape stays as before otherwise). */
  canMove?: true;
  /** story 4680 (D2): `agent=<member id>` — the agent the recruiter just made (the app's startHere({agentId}) put it in the fragment);
   *  the page chooses it for the first agent row once the «이미 있는 에이전트» list has it. Only a uuid-shaped value; absent otherwise. */
  agent?: string;
  /** story 4711: the app said `caps=solo` — it can take the first setup in three steps (one new agent for a picked folder).
   *  Absent = an app from before: the page is today's recipe setup. Only present when true. */
  canSolo?: true;
  /** story 4832: the app said `caps=workdir` — it answers the move progress page's per-agent [작업 폴더 고르기] link (`intent=workdir`). Absent = an app from before: the
   *  page keeps «창 아래 알림에서 고르기» and shows NO link (an older app would read the link as «start a setup»). Only present when true. */
  canWorkdir?: true;
  /** story 5009 (A2): the runtime words the app said in `caps=` (`rt-opencode` …) — what THIS app can drive beyond Claude Code and Codex. Absent = none (an app from before). */
  appRuntimeWords?: string[];
  /** story 4832: `kind=move` — the app was asked to open the page with «이미 있는 에이전트 옮기기» chosen (the sidebar's own door). Only with `caps=move`
   *  (an app that cannot take a move would show a choice it cannot keep); absent otherwise. */
  kind?: 'move';
  /** story 4711: the runtime the person had picked before the Mac folder window (`pick=` — the app puts it back, the address is new). */
  pick?: DesktopRuntime;
  /** story 4711: the versions the app read (`rv=claude:2.1.289,codex:0.159.3`) — shown after the program's name; only well-shaped ones. */
  versions?: Partial<Record<DesktopRuntime, string>>;
  /** story 4711: what the Mac folder window answered — a folder (shown home-shortened · its name · the project already using it) or why not. */
  folder?: SoloFolder | SoloFolderRefused }

/** story 4711: the folder the person picked in the Mac window. `shown` is for the eyes only (home shortened to `~`); the server gets
 *  `name` (the project's name) — never a path. `projectId`: the app found a project that already uses this folder (project-workdirs).
 *  `wide`: the home folder itself or the top of the disk — the agent would work across all of it, so the card asks once. */
/** story 4713 AC2: the two marks the app looks for in a picked folder (its `folder-traces.ts` table) and the program each one means — the closed set the address may carry. */
export const SOLO_TRACE_RUNTIME = { 'CLAUDE.md': 'claude', 'AGENTS.md': 'codex' } as const satisfies Record<string, DesktopRuntime>;
export type SoloTraceFile = keyof typeof SOLO_TRACE_RUNTIME;
export interface SoloFolder { shown: string; name: string; projectId?: string; wide?: true; traces?: readonly SoloTraceFile[] }
export const FOLDER_REFUSALS = ['missing', 'not_folder', 'app_folder', 'denied'] as const;
export type FolderRefusal = (typeof FOLDER_REFUSALS)[number];
export interface SoloFolderRefused { refused: FolderRefusal }
export const isFolderRefused = (f: SoloFolder | SoloFolderRefused | undefined): f is SoloFolderRefused => !!f && 'refused' in f;

/** story 4494 (PO 10:00Z (a)): the app's `old=codex:0.153.4:0.156.1` — a runtime installed only below its floor (its version · the
 * lowest that works). The page says «버전이 낮아» for it instead of «찾지 못했어요». */
export interface OldRuntime { runtime: DesktopRuntime; version: string; min: string }
const VERSION_RE = /^\d+\.\d+\.\d+$/;
/** only when there is one — the parsed shape stays as before for every address without `old=` */
const withOld = (old: OldRuntime[]): { old?: OldRuntime[] } => (old.length ? { old } : {});

/** `old=` → each runtime at most once, in the fixed order. A broken entry (not three fields · an unknown runtime · a version that is
 * not N.N.N · one that was also found) is dropped — the page then says what it said before. */
export function parseOldRuntimes(value: string | null, found: readonly DesktopRuntime[]): OldRuntime[] {
  const byRuntime = new Map<DesktopRuntime, OldRuntime>();
  for (const part of (value ?? '').split(',')) {
    const bits = part.trim().split(':');
    if (bits.length !== 3) continue;
    const [r, version, min] = bits as [string, string, string];
    const runtime = DESKTOP_RUNTIMES.find((x) => x === r);
    if (!runtime || found.includes(runtime) || byRuntime.has(runtime) || !VERSION_RE.test(version) || !VERSION_RE.test(min)) continue;
    byRuntime.set(runtime, { runtime, version, min });
  }
  return DESKTOP_RUNTIMES.flatMap((r) => (byRuntime.has(r) ? [byRuntime.get(r)!] : []));
}

/** `?code=&runtimes=claude,codex` → 코드 · 런타임(모르는 값 버림 · 중복 제거 · 고정 순서). 코드가 없거나 틀리면 null
 * (= «데스크톱 앱에서 열어 주세요»). 런타임이 비어 있어도 코드가 맞으면 페이지는 열린다(실패 ① 화면). */
export function parseSetupQuery(params: { get(name: string): string | null }): SetupQuery | null {
  const code = params.get('code') ?? '';
  if (!CODE_RE.test(code)) return null;
  const asked = new Set((params.get('runtimes') ?? '').split(',').map((s) => s.trim()));
  const setup = params.get('setup') ?? '';
  const caps = new Set((params.get('caps') ?? '').split(',').map((s) => s.trim()));
  const rtWords = [...caps].filter((c) => /^rt-[a-z0-9]{1,24}$/.test(c)).slice(0, 8);
  // story 5009: only a runtime the app can drive is a choice anywhere on the page (recipe rows · solo · quick start): one that needs a word the app did not say is dropped here, once
  const wordOf = (r: string): string | undefined => (RUNTIME_CAPABILITY_WORD as Partial<Record<string, string>>)[r];
  const runtimes = DESKTOP_RUNTIMES.filter((r) => asked.has(r) && (wordOf(r) === undefined || rtWords.includes(wordOf(r)!)));
  const blockedAsked = new Set((params.get('blocked') ?? '').split(',').map((s) => s.trim()));
  const agent = params.get('agent') ?? '';
  const solo = caps.has('solo') ? { canSolo: true as const } : {};
  const workdir = caps.has('workdir') ? { canWorkdir: true as const } : {};
  const pickAsked = params.get('pick') ?? '';
  const pick = DESKTOP_RUNTIMES.find((r) => r === pickAsked && runtimes.includes(r));
  const versions = parseRuntimeVersions(params.get('rv'), runtimes);
  const folder = parseSoloFolder(params);
  return { code, runtimes, setupId: /^[A-Za-z0-9-]{1,64}$/.test(setup) ? setup : null, blocked: runtimes.filter((r) => blockedAsked.has(r)), ...withOld(parseOldRuntimes(params.get('old'), runtimes)), ...(caps.has('move') ? { canMove: true as const } : {}), ...solo, ...workdir, ...(rtWords.length ? { appRuntimeWords: rtWords } : {}), ...(pick ? { pick } : {}), ...(Object.keys(versions).length ? { versions } : {}), ...(folder ? { folder } : {}), ...(AGENT_ID_RE.test(agent) ? { agent } : {}), ...(params.get('kind') === 'move' && caps.has('move') ? { kind: 'move' as const } : {}) };
}


/** `rv=claude:2.1.289,codex:0.159.3` → the versions of the found runtimes, each at most once; a broken entry is dropped. */
export function parseRuntimeVersions(value: string | null, found: readonly DesktopRuntime[]): Partial<Record<DesktopRuntime, string>> {
  const out: Partial<Record<DesktopRuntime, string>> = {};
  for (const part of (value ?? '').split(',')) {
    const [r, v, ...rest] = part.trim().split(':');
    const runtime = DESKTOP_RUNTIMES.find((x) => x === r);
    if (!runtime || rest.length || !found.includes(runtime) || out[runtime] !== undefined || !v || !VERSION_RE.test(v)) continue;
    out[runtime] = v;
  }
  return out;
}

const NO_CONTROL = /^[^\u0000-\u001f\u007f\u2028\u2029]+$/;
/** A folder NAME (what the web sends for a new project) is one path segment: never a path (codex self-QA — a made-up link must not carry one to the server). */
const NO_PATH_SEPARATOR = /^[^/\\]+$/;
/** The folder the app's Mac window answered, from `fshown` · `fname` (· `fproject` · `fwide=1`) — or `frefused=<code>`. Anything that
 *  is not exactly one of the two shapes is no answer (the card then shows the button, as before the window). */
export function parseSoloFolder(params: { get(name: string): string | null }): SoloFolder | SoloFolderRefused | undefined {
  const refused = FOLDER_REFUSALS.find((r) => r === params.get('frefused'));
  if (refused) return { refused };
  const shown = params.get('fshown') ?? '';
  const name = params.get('fname') ?? '';
  if (!shown || shown.length > 300 || !NO_CONTROL.test(shown) || !name.trim() || name.length > 100 || !NO_CONTROL.test(name) || !NO_PATH_SEPARATOR.test(name)) return undefined; // a blank name is no name (the server would refuse it with a 422)
  const project = params.get('fproject') ?? '';
  // story 4713 AC2: `ftrace=CLAUDE.md,AGENTS.md` — only the table's two names count, once each, in the table's order (anything else is no mark)
  const marks = (params.get('ftrace') ?? '').split(',');
  const traces = (Object.keys(SOLO_TRACE_RUNTIME) as SoloTraceFile[]).filter((m) => marks.includes(m));
  return { shown, name, ...(AGENT_ID_RE.test(project) ? { projectId: project } : {}), ...(params.get('fwide') === '1' ? { wide: true as const } : {}), ...(traces.length > 0 ? { traces } : {}) };
}

/** story 4680: a member id as the app puts it in `agent=` — a uuid; anything else is ignored (never put in a request) */
const AGENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** story 4680 (D2): the rows with `agentId` chosen for the first agent/either row whose choices include it (the recruiter's
 * [이 컴퓨터에서 시작] put it in the address) — no such row or choice (another project · its runtime not here · the list has not
 * come yet) → the rows as they are. Applied when rows are (re)built; a person's later choice stands until the next rebuild. */
export function withPreselectedAgent(rows: readonly SetupRoleRow[], agentId: string | null | undefined): SetupRoleRow[] {
  if (!agentId) return [...rows];
  let done = false;
  return rows.map((r) => {
    if (done || r.actor === 'human') return r;
    const choice = r.choices.find((c) => c.kind === 'existing' && c.agentId === agentId);
    if (!choice) return r;
    done = true;
    return { ...r, owner: choice };
  });
}

/** `existing` (story #4565): an agent the organization already has, moved to this computer for the row (no new member). */
export type RowOwner = { kind: 'me' } | { kind: 'agent'; runtime: DesktopRuntime } | { kind: 'existing'; agentId: string; name: string; runtime: DesktopRuntime };

/** story #4565 — `GET /api/v2/desktop/setup/agents` row: an agent the setup may attach (this org · this project · a desktop
 * runtime), its live key count (any → moving it cuts its current connection) and when one was last used. No key value. */
/** `in_project` false (PO 04:37Z): the person has to add it to the project first — shown turned off with why, never chosen. */
export interface AttachableAgent { id: string; name: string; runtime: DesktopRuntime; live_keys: number; last_used_at: string | null; in_project: boolean;
  /** story 5009 (A2 · AC5): the word an app must say (`caps=rt-…`) to drive this agent's runtime — null/absent = every app can. The server sends it; the page compares it with the words THIS app said. */
  needs_capability?: string | null }

/** story 5123 — `GET /api/v2/desktop/setup/agents` also lists, beside `agents`, the active agents the move used to leave out without a word: `blank_runtime_agents` = an agent made the MCP / API
 * way, with NO runtime (the person picks one for it in the row — `runtime_choices` is the server's own list of the runtimes it runs on a desktop, each with the app word it needs) ·
 * `unsupported_agents` = an agent on a runtime no desktop app runs (shown turned off, with the reason). */
export interface RuntimeChoice { id: string; needs_capability: string | null }
export interface BlankRuntimeAgent { id: string; name: string; live_keys: number; last_used_at: string | null; in_project: boolean; runtime_choices: RuntimeChoice[] }
export interface UnsupportedAgent { id: string; name: string; runtime_type: string }

/** the runtimes of a blank row's picker: the server's list, minus a runtime this page has no label for (a newer server than this page) — in the server's order */
export function blankRuntimeChoices(a: Pick<BlankRuntimeAgent, 'runtime_choices'>): RuntimeChoice[] {
  return (a.runtime_choices ?? []).filter((c) => (DESKTOP_RUNTIMES as readonly string[]).includes(c.id));
}

/** a blank row seen as an attachable one on the runtime the person picked (null until a runtime is picked) — so the one row-state rule (found on this computer? can this app drive it? on the team?) judges it too */
export function blankAsAttachable(a: BlankRuntimeAgent, picked: string | undefined): AttachableAgent | null {
  const choice = picked ? blankRuntimeChoices(a).find((c) => c.id === picked) : undefined;
  return choice ? { id: a.id, name: a.name, runtime: choice.id as DesktopRuntime, live_keys: a.live_keys, last_used_at: a.last_used_at, in_project: a.in_project, needs_capability: choice.needs_capability } : null;
}

/** story 5009 (AC5): the app that opened this page cannot drive this agent's runtime (an app from before it — it never said the runtime's word): shown as «update the app», never as «not on this computer». */
export function appCannotDrive(a: Pick<AttachableAgent, 'needs_capability'>, appRuntimeWords: readonly string[] = []): boolean {
  return typeof a.needs_capability === 'string' && a.needs_capability !== '' && !appRuntimeWords.includes(a.needs_capability);
}

/** story 4703 — why the recruiter's agent (`agent=` · the preselect) cannot take a row of this list, from the server's own list and the
 * runtimes the app found (never a guessed reason). null = nothing to say: no preselect, or it lands (in the project, its runtime usable here).
 * - `unlisted`: the id is not in the list — not an active agent of this organization with a desktop runtime. Another organization's agent,
 *   an id that does not exist and an agent with no desktop runtime are ONE answer here (the list is this organization's only, and carries
 *   no name or id of the missing one — nothing about whether it exists elsewhere can show).
 * - `runtime_blocked` / `runtime_missing`: its runtime is found but cannot take tools (company-managed) / is not on this computer. The two exclude
 *   each other (a blocked runtime is a found one). A runtime reason comes before `outside_project` when several meet (adding the agent to the
 *   project would not make it run, and an install hint is the wrong thing to say about a blocked runtime). The order checked, as in Yuna's
 *   4703 copy: unlisted → runtime_blocked → runtime_missing → outside_project.
 * - `outside_project`: in the organization, its runtime usable here, but not in this project (the page's [프로젝트 팀에 넣기] road). */
export type PreselectHold =
  | { reason: 'unlisted' }
  | { reason: 'app_outdated' | 'runtime_missing' | 'runtime_blocked' | 'outside_project'; agent: AttachableAgent };

export function preselectHoldOf(
  list: readonly AttachableAgent[], preselect: string | null | undefined, usable: readonly DesktopRuntime[], blocked: readonly DesktopRuntime[] = [], appRuntimeWords: readonly string[] = [],
): PreselectHold | null {
  if (!preselect) return null;
  const agent = list.find((a) => a.id === preselect);
  if (!agent) return { reason: 'unlisted' };
  if (appCannotDrive(agent, appRuntimeWords)) return { reason: 'app_outdated', agent }; // story 5009: before «not on this computer» — the app is the one that is behind
  if (blocked.includes(agent.runtime)) return { reason: 'runtime_blocked', agent };
  if (!usable.includes(agent.runtime)) return { reason: 'runtime_missing', agent };
  if (!agent.in_project) return { reason: 'outside_project', agent };
  return null;
}

/** The «이미 있는 에이전트» choices of a row (agent · either rows only): every attachable agent whose runtime is on this computer.
 * The page draws the others (runtime not here · picked for another row) as disabled options with why. */
export function existingChoices(attachable: readonly AttachableAgent[], runtimes: readonly DesktopRuntime[]): RowOwner[] {
  return attachable.filter((a) => a.in_project && runtimes.includes(a.runtime)).map((a) => ({ kind: 'existing', agentId: a.id, name: a.name, runtime: a.runtime }));
}

/** The rows with the attachable agents added to each agent · either row's choices (after the new runtimes, before «나»). An
 * owner that is no longer among them (the list changed) goes back to the row's first choice. */
export function withAttachable(rows: readonly SetupRoleRow[], attachable: readonly AttachableAgent[], runtimes: readonly DesktopRuntime[]): SetupRoleRow[] {
  const extra = existingChoices(attachable, runtimes);
  return rows.map((r) => {
    if (r.actor === 'human') return r;
    const base = r.choices.filter((c) => c.kind !== 'existing');
    const choices = r.actor === 'either' ? [...base.filter((c) => c.kind === 'agent'), ...extra, ...base.filter((c) => c.kind === 'me')] : [...base, ...extra];
    const owner = r.owner.kind === 'existing' && !choices.some((c) => c.kind === 'existing' && c.agentId === (r.owner as { agentId: string }).agentId) ? choices[0] ?? r.owner : r.owner;
    return { ...r, choices, owner };
  });
}

/** The select's value for an owner (one value per choice). */
export function ownerKey(o: RowOwner): string { return o.kind === 'me' ? 'me' : o.kind === 'existing' ? `agent:${o.agentId}` : o.runtime; }

export interface SetupRoleRow {
  role: string;
  /** 선언 그대로(없으면 agent — 적용 창 stageMemberKind와 같은 규칙). */
  actor: RoleActorKind;
  /** 이 줄이 맡는 stage(멤버 자리만 · 흐름 순서). 채널 · 연산 · 승인이 stage 밖인 자리는 빠진다. */
  stages: string[];
  /** 고를 수 있는 쪽: human → 나만 · agent → 에이전트만 · either → 에이전트 + 나. */
  choices: RowOwner[];
  owner: RowOwner;
  /** story 4653: the extra CLI names this agent uses (the runtime's own is not here). Only read for an agent row. */
  tools?: string[];
}

/** One row the server worked out for the setup (4831 `setup_role_rows` — the same function the confirmation checks with). */
export interface SetupRecipeRole { role: string; kind: RoleActorKind; stages: string[] }

/** A recipe the desktop setup can start (`GET /api/v2/desktop/recipes` · 4831): only startable ones come, each with its rows. */
export interface SetupRecipe {
  id: string;
  key: string;
  name: string;
  description?: string | null;
  /** null = a platform preset (named in the viewer's language by key — presetName); an organization's own recipe otherwise. */
  org_id?: string | null;
  roles: SetupRecipeRole[];
}

/**
 * The page's rows: the server's rows as they come, in their order (PO 16:03Z — one place counts the setup roles; the web
 * used to work them out itself and dropped approval-only roles that the confirmation needs → `roles_invalid`). The web only
 * fills in who takes each row from the agents found on this computer.
 */
export function setupRoleRows(recipe: SetupRecipe, runtimes: readonly DesktopRuntime[]): SetupRoleRow[] {
  const agents: RowOwner[] = runtimes.map((runtime) => ({ kind: 'agent', runtime }));
  const me: RowOwner = { kind: 'me' };
  // people's roles first, then the server's order — the order the recipe gallery and the apply dialog use
  // (orderedRecipeRoles · Yuna 12:49Z: one order per recipe across the product)
  const ordered = [...recipe.roles.filter((r) => r.kind === 'human'), ...recipe.roles.filter((r) => r.kind !== 'human')];
  return ordered.map(({ role, kind, stages }) => {
    const choices = kind === 'human' ? [me] : kind === 'either' ? [...agents, me] : agents;
    // 찾은 에이전트가 없으면(실패 ①) 에이전트 줄의 기본값이 없다 — 페이지가 ① 화면을 보이고 «시작»을 막는다.
    const owner = kind === 'human' ? me : (agents[0] ?? me);
    return { role, actor: kind, stages: [...stages], choices, owner };
  });
}

/**
 * A recipe the page lists: the server sends only startable ones (on · a flow · an agent row · a name — 4831); the page still
 * never shows a key as a name nor a people-only card (a display guard, not the rule — PO 00:19Z ①).
 */
export function listableRecipe(recipe: SetupRecipe, displayName: string): boolean {
  const name = displayName.trim();
  return !!name && name !== recipe.key && recipe.roles.some((r) => r.kind !== 'human');
}

/** 에이전트에 묶인 줄이 하나도 없으면 시작할 수 없다. */
/** PO 10:40Z ② (Yuna 0747aadd v23): the default recipe — its first stage is an agent's, so the first task goes out right after
 * «시작» and a result shows. The platform preset only (an org's own recipe with this key is not it). */
export const DEFAULT_SETUP_RECIPE_KEY = 'preset.marketing.blog_article';

/** The list with the default recipe first when it is there (the rest keep the server's order); its first entry is the one chosen.
 * Not there (the organization turned it off) → the list as it came. No «recommended» mark — being first and chosen is all. */
export function withDefaultRecipeFirst<T extends Pick<SetupRecipe, 'key' | 'org_id'>>(recipes: readonly T[]): T[] {
  const i = recipes.findIndex((r) => r.key === DEFAULT_SETUP_RECIPE_KEY && r.org_id === null);
  return i < 0 ? [...recipes] : [recipes[i], ...recipes.slice(0, i), ...recipes.slice(i + 1)];
}

export function needsAnAgent(rows: readonly SetupRoleRow[]): boolean {
  // no row bound to an agent — agent rows with nothing found, or either rows all set to «나» (PO 05:21Z ⒜ · the server
  // refuses the same with no_agent_role: this setup exists to start agents on this device). A moved agent counts (4565).
  return !rows.some((r) => r.owner.kind === 'agent' || r.owner.kind === 'existing');
}

/**
 * story 4717 AC1 — the plan's agent room as the recipe list carries it (`agent_room` · services/desktop_setup.setup_agent_room):
 * the limit and the count are the ones the confirmation will be held to (one count on the server — the publisher «시스템 발행» is not
 * in it), so «지금 M개 더» before [시작] is the 402's `available`. `free`: tier free or not named, as the recruiter reads a 402's
 * tier (lib/agent-limit). null = no limit holds (OSS · an unlimited plan) or a shape this page does not read: nothing is said and
 * nothing is held — a number is never made up.
 */
export interface AgentRoom { limit: number; available: number; free: boolean }
const shownWhole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 9999;
export function agentRoomOf(value: unknown): AgentRoom | null {
  if (!value || typeof value !== 'object') return null;
  const { limit, current, available, tier } = value as { limit?: unknown; current?: unknown; available?: unknown; tier?: unknown };
  if (!shownWhole(limit) || !shownWhole(current) || !shownWhole(available) || available !== Math.max(0, limit - current)) return null;
  return { limit, available, free: typeof tier !== 'string' || tier === '' || tier === 'free' };
}

/**
 * story 4934 — the plan's project limit read BEFORE [만들기] (GET /desktop/recipes `project_room`): present only when no NEW project can be made.
 * `existing`: the organization's one project the person can put the agent into (the server names it only when there is exactly one and the person can
 * open it — the same name the 402 of confirm-solo gives). Not a block · a shape this page does not read · a project without a real id and name → null:
 * nothing is said and nothing is held, the card is the one it always was (the 402 after the press still tells it) — a project is never made up.
 */
const PROJECT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface HeldProject { id: string; name: string }
export function heldProjectOf(value: unknown): HeldProject | null {
  if (!value || typeof value !== 'object') return null;
  const p = (value as { existing_project?: unknown }).existing_project;
  if (!p || typeof p !== 'object') return null;
  const { id, name } = p as { id?: unknown; name?: unknown };
  return typeof id === 'string' && PROJECT_UUID.test(id) && typeof name === 'string' && name.trim() !== '' ? { id, name } : null;
}

/** story 4717 AC1 — the recipe as chosen makes more new agents than the plan has room for: «시작» stays off and the page shows the
 * ways (an agent the organization already has for a row · upgrade · tidy up) instead of meeting a 402 after the press. */
export function roomShort(room: AgentRoom | null, made: number): boolean {
  return !!room && made > room.available;
}

/** «에이전트 N개» — 새로 만들 에이전트 수(새 런타임을 고른 줄). 옮겨 오는 이미 있는 에이전트는 셈하지 않는다(4565). */
export function agentRowCount(rows: readonly SetupRoleRow[]): number {
  return rows.filter((r) => r.owner.kind === 'agent').length;
}

/** story #4565 — 이 컴퓨터로 옮겨 오는 이미 있는 에이전트 수. */
export function movedRowCount(rows: readonly SetupRoleRow[]): number {
  return rows.filter((r) => r.owner.kind === 'existing').length;
}

/** 주소의 `#`가 설정 값(code=…)을 싣고 있으면 지운다 — 다른 `#`(문서 안 앵커 등)는 건드리지 않는다. */
export function hasSetupFragment(hash: string): boolean {
  return /(^#|&)code=/.test(hash);
}

/** 작업 폴더 입력칸의 미리 막기(유나 08:16Z): 빈 칸 · «~» · «~/» 그 자체는 «시작» 비활성. 나머지 판단은 로컬 층. */
export function workdirInputOk(value: string): boolean {
  const v = value.trim();
  return v !== '' && v !== '~' && v !== '~/' && v !== '/';
}

export function defaultWorkdirHint(recipeName: string): string {
  const n = recipeName.replace(/[\u0000-\u001f\u007f/\\:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return n && !/^\.+$/.test(n) ? `~/Sprintable/${n}` : '~/Sprintable';
}

export interface ConfirmBody {
  /** 설정 코드는 본문으로만(경로 X — PO 09:45Z · 디디 4825). */
  code: string;
  project_id: string;
  recipe_id: string;
  /** 에이전트 단위 = 역할(PO 08:31Z · 4825 CHANGES): 한 역할이 여러 stage를 맡아도 에이전트 하나. */
  /** `{role, runtime}` = a new agent · `{role, owner: 'me'}` = the person confirming holds an either row (PO 05:21Z ⒜) ·
   * `{role, agent_id}` = an existing agent moved to this computer (4565). Human rows are not sent (the server binds them). */
  roles: ({ role: string; runtime: DesktopRuntime; tools?: string[] } | { role: string; owner: 'me' } | { role: string; agent_id: string; tools?: string[] })[];
  workdir_hint: string;
}

/** story 4653 (Yuna ⑤ design:pass · PO 15017): the CLIs an agent uses beyond its runtime. The runtime chip is always there
 *  (claude · codex sign-in always checked); these are the names the judging table knows (gcloud · gh · aws). A name it does not
 *  know is kept, but its sign-in gets no line (the server checks the same list). */
export const JUDGED_AGENT_TOOLS = ['gcloud', 'gh', 'aws'] as const;
export const AGENT_TOOLS_MAX = 8;
export const AGENT_TOOL_NAME_MAX = 24;
// the same rule as the server's (backend desktop_setup.py AGENT_TOOL_NAME: 1–24 characters, lowercase, the first a letter)
export const AGENT_TOOL_NAME_RE = /^[a-z][a-z0-9_-]*$/;

export type AddToolResult = { ok: true; tools: string[] } | { ok: false; reason: 'invalid' | 'duplicate' | 'max' };

/** The extra names of one agent row, with one more name added: short lowercase, no repeat, the runtime's own name not again,
 *  at most AGENT_TOOLS_MAX in all (the runtime counts as one). */
export function addAgentTool(tools: readonly string[], runtime: DesktopRuntime, raw: string): AddToolResult {
  const name = raw.trim().toLowerCase();
  if (!AGENT_TOOL_NAME_RE.test(name) || name.length > AGENT_TOOL_NAME_MAX) return { ok: false, reason: 'invalid' };
  if (name === runtime || tools.includes(name)) return { ok: false, reason: 'duplicate' };
  if (tools.length + 1 >= AGENT_TOOLS_MAX) return { ok: false, reason: 'max' };
  return { ok: true, tools: [...tools, name] };
}

/** Whether the server will check this name's sign-in (the runtime's own, or one of the judged names). */
export function hasSignInCheck(name: string, runtime: DesktopRuntime): boolean {
  return name === runtime || (JUDGED_AGENT_TOOLS as readonly string[]).includes(name);
}

/** story 4653: `tools` is sent only when the person added names — the runtime's own sign-in is checked either way. */
function extraTools(r: SetupRoleRow): { tools?: string[] } {
  return r.tools && r.tools.length > 0 ? { tools: agentToolNames(r.owner.kind === 'agent' || r.owner.kind === 'existing' ? r.owner.runtime : 'claude', r.tools) } : {};
}

/** The tool names sent for an agent row: its runtime first, then the names the person added (never repeated). */
export function agentToolNames(runtime: DesktopRuntime, extra: readonly string[] = []): string[] {
  return [runtime, ...extra.filter((x) => x !== runtime)];
}

/** 확인 요청(4424 confirm) — 에이전트가 맡는 역할마다 {role, runtime}(역할 하나 = 에이전트 하나), «나»를 고른 either 줄은
 * {role, owner: 'me'}. 사람만 맡는 줄은 싣지 않는다(BE가 확인을 누른 사람에게 묶는다 — PO 07:14Z). */
/** story 4496 — no project chosen and the organization has none: the same body with the first project's name instead of an id
 * (the server makes it with the setup — only when the organization really has no project, else 409 project_required). */
export function firstProjectConfirmBody(code: string, rows: readonly SetupRoleRow[], recipeId: string, workdirHint: string, projectName: string): Omit<ConfirmBody, 'project_id'> & { project_name: string } {
  const { project_id: _none, ...rest } = confirmBody(code, rows, '', recipeId, workdirHint);
  return { ...rest, project_name: projectName.trim() };
}

export function confirmBody(code: string, rows: readonly SetupRoleRow[], projectId: string, recipeId: string, workdirHint: string): ConfirmBody {
  return {
    code,
    project_id: projectId,
    recipe_id: recipeId,
    roles: rows.flatMap<ConfirmBody['roles'][number]>((r) => (r.owner.kind === 'agent' ? [{ role: r.role, runtime: r.owner.runtime, ...extraTools(r) }]
      // story #4565: an existing agent moved to this computer — its id; the server checks it is this org's and takes its runtime
      : r.owner.kind === 'existing' ? [{ role: r.role, agent_id: r.owner.agentId, ...extraTools(r) }]
        : r.actor === 'either' ? [{ role: r.role, owner: 'me' as const }] : [])),
    workdir_hint: workdirHint.trim(),
  };
}

/** story #4576 — «이미 있는 에이전트 옮기기»: no recipe (the server takes that as a move — device and keys only: no recipe-stage
 * binding · no story · no publish). Every row is an agent the organization already has; a move has no recipe role, so the row's
 * `role` is a fixed word the server does not read. No folder: each agent's working folder is chosen in the app after the move. */
export interface MoveConfirmBody { code: string; project_id: string; roles: { role: string; agent_id: string; add_to_team?: true; runtime?: string }[] }
export const MOVE_ROW_ROLE = 'move';
/** story 4832: `addToTeam` = the ticked agents that are not on the project's team yet — their rows carry `add_to_team: true` (the server puts them on the team in the
 *  same confirmation; a row without it is refused as before). Only ids that are also in `agentIds` count. */
export function moveConfirmBody(code: string, projectId: string, agentIds: readonly string[], addToTeam: readonly string[] = [], runtimeOf: Readonly<Record<string, string>> = {}): MoveConfirmBody {
  const team = new Set(addToTeam);
  // story 5123: `runtimeOf` = the runtime the person picked for an agent that had none — carried by ITS row only (the server writes it on the agent; a row of an agent that has one never carries any)
  return { code, project_id: projectId, roles: [...new Set(agentIds)].map((agent_id) => ({ role: MOVE_ROW_ROLE, agent_id, ...(team.has(agent_id) ? { add_to_team: true as const } : {}), ...(runtimeOf[agent_id] ? { runtime: runtimeOf[agent_id] } : {}) })) };
}

/** story #4576 — whether an attachable agent can be moved from this computer now: in this project and its runtime found here. */
export type MovableState = 'ok' | 'not-in-project' | 'runtime-missing';
export function movableState(a: AttachableAgent, runtimes: readonly DesktopRuntime[]): MovableState {
  return !a.in_project ? 'not-in-project' : !runtimes.includes(a.runtime) ? 'runtime-missing' : 'ok';
}
/** story 4832 — the MOVE list's own reading of a row (the recruiter's single-agent branch keeps `movableState`): an agent off the project's team whose program is found
 *  here can be ticked — moving it puts it on the team (`add_to_team`, the admin the list is read for may do that); only a program this computer lacks blocks. */
export type MoveRowState = 'ok' | 'needs-team' | 'runtime-missing' | 'app-outdated';
export function moveRowState(a: AttachableAgent, runtimes: readonly DesktopRuntime[], appRuntimeWords: readonly string[] = []): MoveRowState {
  return appCannotDrive(a, appRuntimeWords) ? 'app-outdated' : !runtimes.includes(a.runtime) ? 'runtime-missing' : a.in_project ? 'ok' : 'needs-team';
}
/** a row that cannot be ticked: the program is not here, or this app cannot drive it */
export const moveRowBlocked = (state: MoveRowState): boolean => state === 'runtime-missing' || state === 'app-outdated';
/**
 * story 4986 AC5: the tools the «옮긴 뒤에 알아 둘 것» login line names — the CHOSEN agents' tools (in the list's order: Claude Code, then Codex), or, before anything is chosen,
 * every tool of an agent that can be moved. A tool no agent here uses is never named (a Codex agent is not told to «log in to Claude Code»).
 */
export function moveAfterTools(attachable: readonly AttachableAgent[], runtimes: readonly DesktopRuntime[], chosen: readonly string[], appRuntimeWords: readonly string[] = []): DesktopRuntime[] {
  const pool = attachable.filter((a) => !moveRowBlocked(moveRowState(a, runtimes, appRuntimeWords)));
  const picked = chosen.length > 0 ? pool.filter((a) => chosen.includes(a.id)) : pool;
  // the line says «sign in to …»: a runtime that needs no sign-in is never named in it (an OpenCode-only move has no such line to draw — the page hides the item when this is empty)
  return DESKTOP_RUNTIMES.filter((r) => !(NO_SIGN_IN_RUNTIME_IDS as readonly string[]).includes(r) && picked.some((a) => a.runtime === r));
}
/** the move list's order (Yuna): the ready ones first, then the ones the move would also put on the team, the blocked last — each group in the server's order. */
export function moveListOrder(attachable: readonly AttachableAgent[], runtimes: readonly DesktopRuntime[], appRuntimeWords: readonly string[] = []): AttachableAgent[] {
  return (['ok', 'needs-team', 'runtime-missing', 'app-outdated'] as const).flatMap((state) => attachable.filter((a) => moveRowState(a, runtimes, appRuntimeWords) === state));
}

/** (나) confirm-new-org's body (design doc 9a4cb445): the usual fields without a project, plus the new organization's and first
 * project's names. No organization or project id — the server only uses the ones it makes (extra=forbid). */
export interface NewOrgConfirmBody extends Omit<ConfirmBody, 'project_id'> { org_name: string; project_name: string }
export function newOrgConfirmBody(code: string, rows: readonly SetupRoleRow[], recipeId: string, workdirHint: string, orgName: string, projectName: string): NewOrgConfirmBody {
  const { project_id: _none, ...rest } = confirmBody(code, rows, '', recipeId, workdirHint);
  return { ...rest, org_name: orgName.trim(), project_name: projectName.trim() };
}

// ── story #4427 — 설정 값은 `#` 뒤로만 ──
// 설정 코드는 어떤 URL에도 싣지 않는다(까디르 4825 · PO 09:45Z): 앱이 `#` 뒤(fragment)로 넘기고 — 서버 요청 · 로그 · Referer에
// 안 남는다 — 페이지는 읽자마자 주소에서 지우고 메모리에만 둔다. 로그인을 거치면 `#`이 따라오지 않는데, 그때는 코드를 쥔
// 데스크톱 앱이 설정 페이지를 다시 연다(PO 09:58Z) — 웹은 코드를 맡아 두지 않는다.

/** The fragment the desktop app opens this page with, from the values the page holds — for a reload that must not lose them
 * (story 4429 ②). Only in the `#` (never a query: the address's `?` goes to servers and logs — PO 09:45Z). */
export function setupFragment(q: SetupQuery): string {
  const p = new URLSearchParams({ code: q.code, runtimes: q.runtimes.join(',') });
  if (q.setupId) p.set('setup', q.setupId);
  if (q.blocked.length) p.set('blocked', q.blocked.join(','));
  if (q.old?.length) p.set('old', q.old.map((o) => `${o.runtime}:${o.version}:${o.min}`).join(','));
  const caps = [...(q.canMove ? ['move'] : []), ...(q.canSolo ? ['solo'] : []), ...(q.appRuntimeWords ?? []), ...(q.canWorkdir ? ['workdir'] : [])];
  if (caps.length) p.set('caps', caps.join(','));
  if (q.agent) p.set('agent', q.agent);
  if (q.kind) p.set('kind', q.kind);
  if (q.pick) p.set('pick', q.pick);
  const rv = Object.entries(q.versions ?? {});
  if (rv.length) p.set('rv', rv.map(([r, v]) => `${r}:${v}`).join(','));
  if (isFolderRefused(q.folder)) p.set('frefused', q.folder.refused);
  else if (q.folder) {
    p.set('fshown', q.folder.shown); p.set('fname', q.folder.name);
    if (q.folder.projectId) p.set('fproject', q.folder.projectId);
    if (q.folder.wide) p.set('fwide', '1');
    if (q.folder.traces?.length) p.set('ftrace', q.folder.traces.join(','));
  }
  return `#${p.toString().replace(/%2C/g, ',')}`;
}

/** `#code=…&setup=…&runtimes=…` → SetupQuery (모양이 틀리면 null). */
export function parseSetupFragment(hash: string): SetupQuery | null {
  return parseSetupQuery(new URLSearchParams(hash.replace(/^#/, '')));
}

// ── story #4427 · AC2 «문서 0» — desktop_doc_opened(PO 08:44Z) ──
// 설정이 진행 중인 동안(같은 탭) 웹에서 문서 · 가이드 링크를 열면 한 번씩 보낸다. 표시는 설정 페이지에 들어올 때 남기고, «시작» 뒤엔
// 진행 조회(2초)마다 새로 적으며, 흐름이 끝나면(결과 · ④ · ⑥) 지운다 — 30분은 «마지막으로 적은 때부터»(진행이 30분을 넘겨도
// 덜 세지 않는다 · PO 13:00Z «더 셀 수는 있어도 덜 세지 않음»).
const ACTIVE_SETUP = 'sprintable_desktop_setup_active';
export const ACTIVE_SETUP_TTL_MS = 30 * 60_000;

export function rememberActiveSetup(setupId: string, now = Date.now(), storage: Pick<Storage, 'setItem'> | undefined = globalThis.sessionStorage): void {
  try { storage?.setItem(ACTIVE_SETUP, JSON.stringify({ setupId, at: now })); } catch { /* 측정만 빠진다 */ }
}

export function forgetActiveSetup(storage: Pick<Storage, 'removeItem'> | undefined = globalThis.sessionStorage): void {
  try { storage?.removeItem(ACTIVE_SETUP); } catch { /* 측정만 빠진다 */ }
}

export function activeSetupId(now = Date.now(), storage: Pick<Storage, 'getItem'> | undefined = globalThis.sessionStorage): string | null {
  try {
    const v = JSON.parse(storage?.getItem(ACTIVE_SETUP) ?? 'null') as { setupId?: unknown; at?: unknown } | null;
    if (!v || typeof v.setupId !== 'string' || typeof v.at !== 'number' || now - v.at > ACTIVE_SETUP_TTL_MS) return null;
    return v.setupId;
  } catch { return null; }
}

/** 문서 · 가이드 링크인가 — sprintable.ai의 글(blog · docs · guide) · 앱의 연결 가이드(/llms · *guide*) · 도움말(/help). 앱 안
 * 일감 문서(/docs/{id} — 조직 문서함)는 «가이드»가 아니라 셈하지 않는다. */
export function isGuideLink(href: string, appOrigin: string): boolean {
  let u: URL;
  try { u = new URL(href, appOrigin); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname;
  if (host === 'sprintable.ai' || host === 'www.sprintable.ai' || host === 'docs.sprintable.ai') {
    return host === 'docs.sprintable.ai' || /\/(blog|docs|guide|guides|help)(\/|$)/.test(u.pathname);
  }
  if (u.origin !== new URL(appOrigin).origin) return false;
  return /^\/(llms|help)(\/|$|\.)/.test(u.pathname) || /guide/i.test(u.pathname.split('/').pop() ?? '');
}

/**
 * «시작» 뒤 진행 표시(유나 시안 v12 · PO 12:25Z) — `GET /api/v2/desktop/setups/{id}`(4826) 한 번의 응답을 세 단계로 읽는다.
 * - ① 준비: 앱이 설정을 받았고(handed_over) 에이전트마다 도구 연결(tools_connected)이 왔으면 끝.
 * - ② 맡김: 건넴(first_task_handed_at) 또는 결과(first_result_at)가 있으면 끝 — 결과가 있으면 건넴은 반드시 있었다(영구 규칙).
 * - ③ 결과: first_result_at.
 * - 신뢰 창 안내: 앱이 받은 뒤 · 도구 연결이 다 오기 전(창이 떴는지는 잴 수 없어 단정하지 않는 문구 · PO 12:25Z).
 * - ⑦ 연결 안 붙음: 받은 뒤 도구 연결이 없는 에이전트가 있고, (사람 입력 + 30초) 또는 (받은 것을 본 때 + 180초)가 지남 —
 *   처음 켤 때 폴더 신뢰 창에 답하기 전엔 연결이 붙지 않으므로 고정 60초는 거짓 경보(PO 12:25Z).
 */
export interface SetupStatus {
  state: 'waiting_for_app' | 'handed_over' | 'not_handed_over' | 'disconnected';
  recipe_name: string | null;
  /** The setup's recipe (org_id null = a platform preset) — named by its translation, as the recipe list names it (PO 10:39Z ①). */
  recipe?: { key: string; name: string | null; org_id: string | null } | null;
  work_item_id: string | null;
  /** story #4576: a move's members have no stage or role — their own `name` instead */
  members: { stage: string | null; role: string | null; member_id: string; kind: 'agent' | 'human'; runtime: DesktopRuntime | null; name?: string | null }[];
  /** story #4576: «move» = no recipe (device and keys only — two steps on the page, no first task or result) · «recipe» · null before
   *  the confirmation (an older server sends none: the recipe page as before) */
  setup_kind?: 'move' | 'recipe' | 'solo' | null;
  /** story 4711: a solo setup's person ↔ agent room — the page opens it once the app has taken the agent over (none otherwise) */
  conversation_id?: string | null;
  signals: {
    tools_connected: { member_id: string; at: string }[];
    first_task_handed_at: string | null;
    first_result_at: string | null;
    /** story 4468 — the agent that showed the first result (one of the setup's); null = not known (never guessed). */
    first_result_member_id?: string | null;
    workdir_fallback_at: string | null;
    blocked: { at: string; reason: string | null } | null;
    /** 디디군 이벤트 신뢰 PR에서 더해질 값 — 없으면 180초 쪽만 쓴다. */
    first_screen_human_input_at?: string | null;
    /** story 4433 — 에이전트마다 마지막 «첫 턴 전 끝남»(셸 desktop_agent_ended_early)과 마지막 «다시 시작»(desktop_agent_restarted).
     *  BE가 아직 안 싣는 칸 — 없으면 아무것도 안 바뀐다(디디 4844 뒤). */
    agents_ended?: { member_id: string; at: string; runtime: DesktopRuntime | null; exit_code: number | null; restarted_at?: string | null }[];
    /** story 4452 — 셸이 시작하지 못한 에이전트마다 마지막 보고(이유 · 데몬 code · 상한 · 기다린 첫 에이전트). 그 뒤 연결되거나
     *  다시 시작되면 BE가 뺀다. 없으면 아무것도 안 바뀐다. */
    agents_start_failed?: AgentStartFailure[];
    /** story 4658 — the agents whose sign-in question is open now (cleared when the question is over: the agent moved on, or its session ended); runtime is claude · codex or null. Absent = none. */
    agents_sign_in?: { member_id: string; at: string; runtime: DesktopRuntime | null }[];
  };
}

export type StartFailedReason = 'runtime_missing' | 'credentials_refused' | 'start_refused' | 'key_unreadable' | 'first_not_ready' | 'workdir_needed';
export interface AgentStartFailure {
  member_id: string; at: string; reason: StartFailedReason | null; code: string | null; runtime: DesktopRuntime | null;
  limit: number | null; first_member_id: string | null;
}

/** story 4452 (Yuna 04:41Z · 04:43Z) — which line of the reason table a failure gets: by the next thing to do, not by code. */
export type StartFailedLine = 'runtimeMissing' | 'runtimeDidNotStart' | 'credentials' | 'keyUnreadable' | 'firstNotReady'
  | 'sessionLimit' | 'notConnected' | 'workdirNeeded' | 'unknown';
export function startFailedLine(reason: StartFailedReason | null, code: string | null): StartFailedLine {
  if (reason === 'runtime_missing') return 'runtimeMissing';
  if (reason === 'key_unreadable') return 'keyUnreadable';
  if (reason === 'first_not_ready') return 'firstNotReady';
  // story #4565: an agent moved from elsewhere waits until its working folder is picked in the app
  if (reason === 'workdir_needed') return 'workdirNeeded';
  if (reason === 'credentials_refused') return 'credentials';
  if (reason === 'start_refused') {
    if (code === 'session_limit') return 'sessionLimit';
    if (code === 'credentials_missing') return 'credentials';
    if (code === 'not_connected') return 'notConnected';
    if (code === 'profile_invalid' || code === 'unknown_profile' || code === 'adapter_prepare_failed' || code === 'spawn_failed') return 'runtimeDidNotStart';
  }
  return 'unknown';
}

export type StepState = 'running' | 'done';
/** story 4492 (PO 07:06Z · Yuna 07:06Z): how a step is drawn — `waiting` = not started yet (an earlier step is not done): a still
 *  ring and its own words, never a spinner. */
export type StepShown = StepState | 'waiting';

/**
 * story 4492 — one spinner: the earliest step that is not done. At the first agent's gate (handed over, its tools not connected)
 * that is ① — the gate is part of getting the agents ready (`ready` = handed over + every agent's tools connected) — and ② · ③
 * wait. Three spinners read «just wait», which says the opposite of the note asking the person to answer.
 */
export function stepsShown(p: Pick<SetupProgress, 'readyDrawn' | 'handed' | 'result'>): [StepShown, StepShown, StepShown] {
  const states = [p.readyDrawn, p.handed, p.result] as const;
  const open = states.findIndex((s) => s !== 'done');
  return states.map((s, i) => (s === 'done' ? 'done' : i === open ? 'running' : 'waiting')) as [StepShown, StepShown, StepShown];
}
export const NOT_CONNECTED_AFTER_INPUT_MS = 30_000;
export const NOT_CONNECTED_AFTER_HANDOVER_MS = 180_000;

export interface SetupProgress {
  /** story 4464 — the one end condition for reading the status: blocked or expired, or the first result is in AND every agent is
   *  connected (or proven by that result). Before, the page stopped at the first result, so an agent that connected after it
   *  stayed «아직 준비하고 있어요» on screen (PO r8 0dbcd38e). PO 12:04Z (the 10:04Z rule was wrong): an agent that could not
   *  start, that stopped, or that ⑦ is about is NOT settled — the page shows a block asking the person to act ([다시 시도] ·
   *  [다시 시작] · trust the folder), and only further reading can take the block away once they did. */
  settled: boolean;
  /** the first result is in and a block waits for the person (an agent not connected yet) — the page reads less often then */
  waitingOnPerson: boolean;
  ready: StepState;
  handed: StepState;
  result: StepState;
  /** ① 끝 줄 «{역할} · {런타임}, …» — 에이전트 역할마다 한 번(한 역할이 여러 stage에 걸쳐도). */
  pairs: { role: string; runtime: DesktopRuntime }[];
  /** ② 설명의 «{역할} 에이전트» — 흐름 순서의 첫 에이전트 역할. */
  firstAgentRole: string | null;
  workdirFallback: boolean;
  trustHint: boolean;
  notConnected: boolean;
  /** story 4452 (Yuna v32) — the agents ⑦ is about: started, not connected, not failed (roles in flow order) · `claude` = one of
   *  them is Claude Code (the trust sentence). With a start failure on the page ⑦ is a block among the others, not the card. */
  notConnectedAgents: { roles: string[]; runtimes: DesktopRuntime[]; claude: boolean };
  /** 받은 뒤 회사 설정으로 막힘(⑥ · 셸의 after_start 신호) → ⑥ 화면. */
  blocked: boolean;
  /** 코드가 먼저 끝나 앱이 받지 못함 → ④ 화면(앱에서 다시 시작). */
  expired: boolean;
  /**
   * story 4433 — 첫 결과 전에 멈춘 에이전트들(유나 정본: 세 단계 아래 한 덩어리 · 역할을 한 줄에 묶음). 끝남이 다시 시작보다 늦고
   * 그 뒤 첫 결과가 없는 에이전트만 · 없으면 null. `claude` = Claude Code가 섞임(다시 켜면 믿기를 다시 물을 수 있다는 둘째 문장).
   */
  stopped: { roles: string[]; claude: boolean } | null;
  /** story 4658 — the runtimes (claude · codex) of the agents asking for a sign-in now. null = none. */
  signIn: { runtimes: DesktopRuntime[] } | null;
  /**
   * story 4433 (Yuna v29 · PO 15:59Z): a step spins only while something moves. ① gets the still ring when every agent not
   * connected yet is stopped; ② when the agent to receive the first task is stopped (③ as before: any stopped agent). A step
   * whose agents are only partly stopped keeps spinning; started again → back as it was. The words of the step stay.
   */
  readyPaused: boolean;
  handedPaused: boolean;
  /**
   * story 4433 (Yuna 12:22Z · PO 12:23Z) — how ① is drawn: a later step that is done means the earlier one is drawn done
   * (② proves the agent that received the task was ready). The definition of `ready` (every agent connected) does not change.
   */
  readyDrawn: StepState;
  /** The other agents still getting ready while ① is drawn done — roles in the flow's order (a stopped agent is only in `stopped`). */
  stillPreparing: string[];
  /** story 4452 — the agents the shell could not start (flow order · one per agent): role, runtime, the reason line and its
   *  values. Such an agent is in no other list (not «not connected», not «still getting ready»). */
  /** story 4498 — the setup was disconnected («연결 끊기» on the devices list): the end card, nothing of the steps. */
  disconnected: boolean;
  startFailed: { memberId: string; role: string | null; runtime: DesktopRuntime | null; line: StartFailedLine; limit: number | null; firstRole: string | null }[];
}

/** `handedOverSeenAt` = 이 페이지가 handed_over를 처음 본 때(상태 조회에 받은 시각이 없어 페이지 시계로 잰다). */
export function setupProgress(s: SetupStatus, now: number, handedOverSeenAt: number | null): SetupProgress {
  // a role name is trimmed once, here where the status is read — every place that shows it (stopped block · still getting
  // ready · ② detail · the pairs line) and the «에이전트» check see the same name (PO 16:41Z)
  const agents = s.members.filter((m) => m.kind === 'agent').map((m) => ({ ...m, role: m.role?.trim() || null }));
  const agentIds = [...new Set(agents.map((m) => m.member_id))];
  const connected = new Set(s.signals.tools_connected.map((c) => c.member_id));
  const handedOver = s.state === 'handed_over';
  const allConnected = agentIds.length > 0 && agentIds.every((id) => connected.has(id));
  const ready: StepState = handedOver && allConnected ? 'done' : 'running';
  const result: StepState = s.signals.first_result_at ? 'done' : 'running';
  const handed: StepState = s.signals.first_task_handed_at || s.signals.first_result_at ? 'done' : 'running';
  const pairs: SetupProgress['pairs'] = [];
  for (const m of agents) {
    if (m.role && m.runtime && !pairs.some((p) => p.role === m.role)) pairs.push({ role: m.role, runtime: m.runtime });
  }
  const input = s.signals.first_screen_human_input_at ? Date.parse(s.signals.first_screen_human_input_at) : NaN;
  const stoppedMembers = stoppedMemberIds(s);
  const stopped = stoppedAgents(stoppedMembers, s, agents);
  // story 4452 — an agent the shell could not start is not «not connected»: it never started. It gets its own block with its
  // reason; ⑦ and the trust note are only for an agent that started and has not connected (선생님 576b352b: one of three
  // refused at start took the whole progress over 30 s after a person's input)
  const failedRows = (s.signals.agents_start_failed ?? []).filter((f) => !connected.has(f.member_id));
  const failedIds = new Set(failedRows.map((f) => f.member_id));
  const startFailed = startFailedAgents(failedRows, agents);
  const pendingStarted = agentIds.filter((id) => !connected.has(id) && !failedIds.has(id));
  // a stopped agent says what to do itself (its block) — the trust note and ⑦ «not connected» would tell a different story
  const waitingForTools = handedOver && pendingStarted.length > 0 && result === 'running' && !stopped;
  const pastThreshold = (Number.isFinite(input) && now - input >= NOT_CONNECTED_AFTER_INPUT_MS)
    || (handedOverSeenAt !== null && now - handedOverSeenAt >= NOT_CONNECTED_AFTER_HANDOVER_MS);
  // story 4464 (Qadir 4880 · PO 10:04Z): after the first result an agent that started and never connects (no failure · not
  // stopped) gets the same threshold and the same ⑦ — as a block under the finished steps (the component: no covering card
  // once the result is in); it then counts as settled, so the reading stops instead of «아직 준비하고 있어요» forever
  // the first result proves the agent that showed it is connected (no signal needed — 결과가 연결의 증거). Which agent: the
  // server says (story 4468 · Qadir 4880 second line) — it was the flow's first agent guessed, and a result by another one
  // left that agent «proven» while it never connected. The server says null when it does not know → no one is proven; an older
  // server that does not send the field at all (undefined) keeps the old reading, the flow's first agent (AC1: compatible).
  const resultBy = s.signals.first_result_member_id;
  const proven = result !== 'done' ? null : resultBy === undefined ? agents[0]?.member_id ?? null : resultBy;
  const unsettled = pendingStarted.filter((id) => !stoppedMembers.has(id) && id !== proven);
  const lateNotConnected = handedOver && result === 'done' && unsettled.length > 0 && pastThreshold;
  const notConnected = (waitingForTools && pastThreshold) || lateNotConnected;
  // every agent connected, or proven by the first result — the one thing that ends the reading after the result (PO 12:04Z) —
  // and not stopped: an agent that connected and then stopped shows a [다시 시작] block that only further reading can take away
  // (PO 12:18Z: A stopped after the result · B connecting → B in → settled → A's block stayed after the person restarted A)
  const everyAgentIn = agentIds.every((id) => (connected.has(id) || id === proven) && !stoppedMembers.has(id));
  // who ⑦ names: before the result every agent not yet connected; after it, only the ones still unsettled
  const named = (id: string) => (lateNotConnected ? unsettled.includes(id) : pendingStarted.includes(id));
  return {
    ready, handed, result, pairs,
    // story 4498 (PO 10:50Z): a disconnected setup is an end like an expired one — the reading stops (it asked every 2 s forever)
    settled: !!s.signals.blocked || s.state === 'not_handed_over' || s.state === 'disconnected' || (result === 'done' && everyAgentIn),
    waitingOnPerson: !s.signals.blocked && s.state !== 'not_handed_over' && s.state !== 'disconnected' && result === 'done' && !everyAgentIn,
    firstAgentRole: agents.find((m) => m.role)?.role ?? null,
    workdirFallback: !!s.signals.workdir_fallback_at,
    trustHint: waitingForTools && !notConnected,
    notConnected,
    notConnectedAgents: {
      roles: [...new Set(agents.filter((m) => named(m.member_id) && m.role).map((m) => m.role as string))],
      runtimes: [...new Set(agents.filter((m) => named(m.member_id) && m.runtime).map((m) => m.runtime as DesktopRuntime))],
      claude: agents.some((m) => named(m.member_id) && m.runtime === 'claude'),
    },
    blocked: !!s.signals.blocked,
    expired: s.state === 'not_handed_over',
    disconnected: s.state === 'disconnected',
    stopped,
    signIn: signInOf(s),
    readyPaused: !(ready === 'done' || handed === 'done') && agentIds.some((id) => !connected.has(id))
      && agentIds.filter((id) => !connected.has(id)).every((id) => stoppedMembers.has(id) || failedIds.has(id)),
    handedPaused: handed === 'running' && !!agents[0] && (stoppedMembers.has(agents[0].member_id) || failedIds.has(agents[0].member_id)),
    readyDrawn: ready === 'done' || handed === 'done' ? 'done' : 'running',
    // an agent past the threshold is said once, by the ⑦ block — never also «아직 준비하고 있어요» (PO 10:05Z)
    stillPreparing: ready === 'done' || handed !== 'done' || notConnected ? [] : stillPreparingRoles(agents, connected, stopped).filter((r) => !startFailed.some((f) => f.role === r)),
    startFailed,
  };
}

/**
 * story #4576 — a move's progress (Yuna «② 옮긴 뒤 진행 표시»): two steps, no first task or result. ① = the app took the agents
 * over and every one has its folder (a moved agent waits for its working folder — the normal flow, not a failure: its own note
 * under ①); ② = every chosen agent connected to Sprintable (`signals.tools_connected`). Agents are named by their own names. The
 * reading ends when every agent is settled: connected, could not start (not the folder wait) or stopped.
 */
export interface MoveProgress {
  settled: boolean;
  ready: StepState;
  connected: StepState;
  shown: [StepShown, StepShown];
  /** ② still: no agent left that could still connect (each stopped or could not start) — a spinner would say «just wait» */
  connectPaused: boolean;
  /** ① done (the app took every agent over): «{이름} · {런타임}, …» for the agents not failed · not stopped (none → no line) — B4 */
  pairs: { name: string; runtime: DesktopRuntime }[];
  /** ① done, ② not: the agents not connected yet (not failed · not stopped · not past the threshold) — ②'s own line (Yuna 05:20Z) */
  stillPreparing: string[];
  folderWait: string[];
  /** story 4832: the agents in `folderWait`, by member id and in the same order — the per-agent [작업 폴더 고르기] link names its agent by id (never by name) */
  folderWaitIds: string[];
  startFailed: { memberId: string; name: string; runtime: DesktopRuntime | null; line: StartFailedLine; limit: number | null }[];
  stopped: { names: string[]; claude: boolean } | null;
  notConnected: { names: string[]; claude: boolean } | null;
  blocked: boolean;
  expired: boolean;
  disconnected: boolean;
}

export function moveProgress(s: SetupStatus, now: number, handedOverSeenAt: number | null): MoveProgress {
  const agents = s.members.filter((m) => m.kind === 'agent').map((m) => ({ ...m, name: m.name?.trim() || m.role?.trim() || '' }));
  const ids = [...new Set(agents.map((m) => m.member_id))];
  const nameOf = (id: string) => agents.find((m) => m.member_id === id)?.name ?? '';
  const connected = new Set(s.signals.tools_connected.map((c) => c.member_id));
  const handedOver = s.state === 'handed_over';
  const failedRows = (s.signals.agents_start_failed ?? []).filter((f) => !connected.has(f.member_id));
  const waitIds = new Set(failedRows.filter((f) => f.reason === 'workdir_needed').map((f) => f.member_id));
  const failedIds = new Set(failedRows.filter((f) => f.reason !== 'workdir_needed').map((f) => f.member_id));
  const stoppedIds = new Set([...stoppedMemberIds(s)].filter((id) => !connected.has(id)));
  const ready: StepState = handedOver && waitIds.size === 0 ? 'done' : 'running';
  const allIn = ids.length > 0 && ids.every((id) => connected.has(id));
  const connectedStep: StepState = ready === 'done' && allIn ? 'done' : 'running';
  const pending = ids.filter((id) => !connected.has(id) && !waitIds.has(id) && !failedIds.has(id) && !stoppedIds.has(id));
  const input = s.signals.first_screen_human_input_at ? Date.parse(s.signals.first_screen_human_input_at) : NaN;
  const past = (Number.isFinite(input) && now - input >= NOT_CONNECTED_AFTER_INPUT_MS)
    || (handedOverSeenAt !== null && now - handedOverSeenAt >= NOT_CONNECTED_AFTER_HANDOVER_MS);
  const late = handedOver && ready === 'done' && pending.length > 0 && past ? pending : [];
  const lateIds = new Set(late);
  const runtimeOf = (id: string) => agents.find((m) => m.member_id === id)?.runtime ?? null;
  const startFailed: MoveProgress['startFailed'] = [];
  for (const id of ids) {
    const f = failedRows.find((r) => r.member_id === id && r.reason !== 'workdir_needed');
    if (f) startFailed.push({ memberId: id, name: nameOf(id), runtime: f.runtime ?? runtimeOf(id), line: startFailedLine(f.reason, f.code), limit: typeof f.limit === 'number' && f.limit > 0 ? f.limit : null });
  }
  const end = !!s.signals.blocked || s.state === 'not_handed_over' || s.state === 'disconnected';
  return {
    // Kadir 4969 ② · the recipe's 4464 rule: an agent past the threshold that never connected (its «연결되지 않았어요» block shows)
    // counts as settled — the reading ends instead of spinning forever
    settled: end || (handedOver && ids.length > 0 && ids.every((id) => connected.has(id) || failedIds.has(id) || stoppedIds.has(id) || lateIds.has(id))),
    ready, connected: connectedStep,
    shown: [ready, ready === 'done' ? connectedStep : 'waiting'],
    connectPaused: connectedStep !== 'done' && handedOver && ready === 'done' && pending.every((id) => lateIds.has(id)),
    // Yuna 05:22Z: an agent that could not start or stopped is not «ready» — its own block says so; never both side by side
    pairs: ready === 'done' ? ids.filter((id) => !failedIds.has(id) && !stoppedIds.has(id)).map((id) => ({ name: nameOf(id), runtime: runtimeOf(id) })).filter((p): p is { name: string; runtime: DesktopRuntime } => !!p.runtime) : [],
    stillPreparing: ready === 'done' && connectedStep !== 'done' ? pending.filter((id) => !late.includes(id)).map(nameOf) : [],
    folderWait: ids.filter((id) => waitIds.has(id)).map(nameOf),
    folderWaitIds: ids.filter((id) => waitIds.has(id)),
    startFailed,
    stopped: stoppedIds.size ? { names: ids.filter((id) => stoppedIds.has(id)).map(nameOf), claude: ids.some((id) => stoppedIds.has(id) && runtimeOf(id) === 'claude') } : null,
    notConnected: late.length ? { names: late.map(nameOf), claude: late.some((id) => runtimeOf(id) === 'claude') } : null,
    blocked: !!s.signals.blocked,
    expired: s.state === 'not_handed_over',
    disconnected: s.state === 'disconnected',
  };
}

/** story 4658: who asks for a sign-in now, by runtime (claude · codex) — the band names the command of each runtime. null = none. */
function signInOf(s: SetupStatus): SetupProgress['signIn'] {
  const asking = s.signals.agents_sign_in ?? [];
  if (asking.length === 0) return null;
  const runtimes = [...new Set(asking.map((a) => a.runtime).filter((r): r is DesktopRuntime => r === 'claude' || r === 'codex'))];
  return { runtimes };
}

/** story 4452 — the failures in the flow's order (one per agent), with the role names the copy needs (the agent it waited on). */
function startFailedAgents(rows: AgentStartFailure[], agents: SetupStatus['members']): SetupProgress['startFailed'] {
  const out: SetupProgress['startFailed'] = [];
  const roleOf = (id: string | null) => (id ? agents.find((m) => m.member_id === id)?.role ?? null : null);
  for (const m of agents) {
    const f = rows.find((r) => r.member_id === m.member_id);
    if (!f || out.some((o) => o.memberId === m.member_id)) continue;
    out.push({
      memberId: m.member_id, role: m.role, runtime: f.runtime ?? m.runtime, line: startFailedLine(f.reason, f.code),
      limit: typeof f.limit === 'number' && f.limit > 0 ? f.limit : null, firstRole: roleOf(f.first_member_id),
    });
  }
  return out;
}

/** The agents not connected yet, by role (each once, the flow's order), leaving out the stopped ones (one agent, one place). */
function stillPreparingRoles(agents: SetupStatus['members'], connected: ReadonlySet<string>, stopped: SetupProgress['stopped']): string[] {
  const out: string[] = [];
  for (const m of agents) {
    if (connected.has(m.member_id) || !m.role || out.includes(m.role)) continue;
    if (stopped?.roles.includes(m.role)) continue;
    out.push(m.role);
  }
  return out;
}

/** 멈춘 에이전트(story 4433): 그 에이전트의 마지막 끝남이 마지막 다시 시작보다 늦고(또는 다시 시작 없음), 그 뒤 첫 결과가 없을 때. */
function stoppedMemberIds(s: SetupStatus): Set<string> {
  const out = new Set<string>();
  const result = s.signals.first_result_at ? Date.parse(s.signals.first_result_at) : NaN;
  for (const e of s.signals.agents_ended ?? []) {
    const at = Date.parse(e.at);
    if (!Number.isFinite(at)) continue;
    const restarted = e.restarted_at ? Date.parse(e.restarted_at) : NaN;
    if (Number.isFinite(restarted) && restarted >= at) continue; // started again after it stopped
    if (Number.isFinite(result) && result >= at) continue; // a first result came after it
    out.add(e.member_id);
  }
  return out;
}

function stoppedAgents(out: ReadonlySet<string>, s: SetupStatus, agents: SetupStatus['members']): SetupProgress['stopped'] {
  if (out.size === 0) return null;
  const roles: string[] = [];
  let claude = (s.signals.agents_ended ?? []).some((e) => out.has(e.member_id) && e.runtime === 'claude');
  // the roles in the flow's order, each once (a role over several stages is one role)
  for (const m of agents) if (out.has(m.member_id) && m.role && !roles.includes(m.role)) roles.push(m.role);
  if (agents.some((m) => out.has(m.member_id) && m.runtime === 'claude')) claude = true;
  return { roles, claude };
}

/**
 * story 4433 (Yuna v29): a role name that already ends in «에이전트» (ko) — or «agent» / «에이전트» (en, any case) — gets no
 * «에이전트» / «agent» added after it (never «에이전트 에이전트»). For a group of roles, the last one decides.
 */
export function endsWithAgentWord(name: string, locale: string): boolean {
  const n = name.trim();
  return locale === 'ko' ? /에이전트$/.test(n) : /(agent|에이전트)$/i.test(n);
}

/** 폴링 간격(PO 12:25Z). 끝 조건은 setupProgress().settled 하나(story 4464): 막힘 · 만료, 또는 첫 결과 뒤 모든 에이전트가 붙음. */
export const SETUP_STATUS_POLL_MS = 2_000;
/** story 4464 (PO 12:04Z): a block waiting for the person since the first result came over 2 minutes ago → read every 10 s
 *  (not stopped — when they act and the agent connects, the block goes; a longer gap, never a fixed sleep). */
export const SETUP_STATUS_SLOW_POLL_MS = 10_000;
export const SETUP_STATUS_SLOW_AFTER_MS = 120_000;
/** How long until the next reading: the usual 2 s, or 10 s while a block has waited for the person for a while. */
export function setupPollDelayMs(p: Pick<SetupProgress, 'waitingOnPerson'>, firstResultAt: string | null, now: number): number {
  const since = firstResultAt ? now - Date.parse(firstResultAt) : NaN;
  return p.waitingOnPerson && Number.isFinite(since) && since >= SETUP_STATUS_SLOW_AFTER_MS ? SETUP_STATUS_SLOW_POLL_MS : SETUP_STATUS_POLL_MS;
}
