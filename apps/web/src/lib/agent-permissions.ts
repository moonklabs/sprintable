/**
 * story #4533 (E-DESKTOP-2 B-2) — an agent's permission request as the web shows it (contract 02d2cf71 §9 ② · 명세 모음 B-2).
 * The web only looks: a browser holds no device key to sign with (v1 · 설계 §6-3), so the button place always holds one line.
 */
/**
 * story 4949: the preview of a file tool's input as the Mac sends it (masked by the 4938 rules, each line cut, the lines capped — what is left out is COUNTED, never
 * guessed). Write → one block with `added`; Edit → one block with `removed` (the old text) and `added` (the new); MultiEdit → one block per edit shown, `blocks_more` the edits left out.
 * `withheld` = the file looks like a secrets file (`.env` · keys · credentials): its content is not sent at all.
 */
export interface PermissionPreview {
  op: 'write' | 'edit';
  blocks: { removed: string[]; added: string[]; removed_more: number; added_more: number }[];
  blocks_more: number;
  replace_all: boolean;
  withheld: 'sensitive_path' | null;
}

export interface PermissionRequest {
  id: string;
  request_id: string;
  setup_id: string;
  device_name: string | null;
  agent_member_id: string;
  agent_name: string | null;
  role: string | null;
  /** story #4590: null on a terminal-only question whose tool the daemon did not read */
  tool: string | null;
  /** story 4542: the server's name for the tool by the one rule (backend app/services/tool-names.json) — what this card shows; a row
   *  from an older server has none (the value is shown as it is) · story #4590: null when no tool was read */
  runtime?: string;
  tool_name?: { ko: string; en: string } | null;
  /** story #4590: null on a terminal-only question with no detail read */
  summary: string | null;
  /** story 4949: what a file tool is about to write / change — the Mac's masked, cut preview (never the original); null/absent = none (an older Mac · another tool) */
  preview?: PermissionPreview | null;
  /** story #4590: only that computer's terminal answers it — no buttons, its own line (an older server sends none) */
  terminal_only?: boolean;
  masked: boolean;
  truncated: boolean;
  workdir: string | null;
  created_at: string;
  expires_at: string;
  state: 'pending' | 'answered' | 'withdrawn' | 'expired' | 'rejected';
  answered_by_name: string | null;
  decision: 'allow' | 'deny' | null;
  device_reachable: boolean;
  recipient_reason: 'paired' | 'no_paired_phone';
  answerable: boolean;
  /** story #4589: the org's «원격 제어» is off — nothing can be answered here until it is on again (the row is kept, not withdrawn;
   *  an older server sends none) */
  remote_control_off?: boolean;
  /** story 4532: what the phone signs — its own shell reads them from this list (the web never passes them to the phone) ·
   *  null unless `answerable` (an unsalted hash of the input is carried no longer than its answer needs) */
  session_key: string | null;
  input_hash: string | null;
  /** story #4580 AC2: a network question's second answer carries the host (the daemon's value from Claude's own hook text) */
  stage?: 'ask' | 'confirm';
  host?: string | null;
  /** story #4580 AC2 F2: the daemon could not read the host from Claude's own text — the request ended, nothing allowed */
  host_unread?: boolean;
  /** story 4972: the card's words are sealed (an envelope only the paired phone opens) — the server holds none of them (`summary` · `tool` · `preview` are null), so the web shows a locked line and the phone app opens it */
  sealed?: boolean;
}

/** The line in the button place — one, in the spec's order: the window passed · remote control off · the computer gone quiet · only
 *  its terminal answers · no paired phone · the phone. story #4589 (Yuna 4589-remote-off-card.md): off comes before «unknown» — turning
 *  it off also silences the computer's line, and that is not a lost connection. story #4590 (Yuna §1): a terminal-only question cannot
 *  be answered by a phone, paired or not — so its line comes before the two phone lines, after the facts of time and state. */
export type PermissionLine = 'expired' | 'remoteControlOff' | 'unknown' | 'terminalOnly' | 'notOpenable' | 'noPairedPhone' | 'answerOnPhone';

export function permissionLine(r: PermissionRequest): PermissionLine {
  if (r.state === 'expired') return 'expired';
  if (r.remote_control_off) return 'remoteControlOff';
  if (!r.device_reachable) return 'unknown';
  // story 5195 (AC2): a terminal-only row with no sealed words is NOT always a question only a terminal answers — when the computer could not seal a request to any phone it trusts (this phone's pairing is old, or lost on the computer's side)
  // it posts the same words-less placeholder for an ordinary request, which that computer's own window answers with [허용] · [거부]. «Terminal only» would be untrue there, so a row with no words says only what holds for every such row: it cannot be opened here, answer on that computer.
  // a row that carries its words in plain text (an older computer's terminal-only question: tool · summary) IS a question the terminal answers; only a row with no words at all and none sealed cannot be told
  if (r.terminal_only) return r.sealed === true || r.tool != null || r.tool_name != null || r.summary != null ? 'terminalOnly' : 'notOpenable';
  if (r.recipient_reason === 'no_paired_phone') return 'noPairedPhone';
  return 'answerOnPhone';
}

/** story 5195 (AC2): which «what it asks is shown …» line (true = «on that computer», false = «in its terminal»; the callers read the two keys by literal name) a card whose tool was not read carries. A terminal-only row with no sealed words is the words-less placeholder of the computer (see `permissionLine`),
 *  which that computer's own window answers — so it says «that computer», not «its terminal», whatever other line (off · lost · not openable) the card also shows. One rule for every surface that shows the line. */
export function toolUnreadOnComputer(r: PermissionRequest): boolean {
  return r.terminal_only === true && r.sealed !== true;
}

/** Still waiting for someone: pending, or past its window within the last hour (the card says so, then leaves — a window is ≤1h). */
export function stillShown(r: PermissionRequest, now: number): boolean {
  if (r.state === 'pending') return true;
  // story #4580 AC2 F2: a network question whose host could not be read stays with its line for a while, as an expired one
  if (r.state === 'withdrawn' && r.host_unread) return now - Date.parse(r.created_at) <= 60 * 60 * 1000;
  return r.state === 'expired' && now - Date.parse(r.expires_at) <= 60 * 60 * 1000;
}

/** story #4610 (Yuna `time-words.md` §1 · the desktop board's relativeTime steps and bounds): how long ago, as the card head says it —
 *  under 60 s «방금», then whole minutes · hours · days, one unit, rounded down. The one rule both keys (`waited` · `asked`) use.
 *  The unit is one letter (s · m · h · d — Yuna's now · min · hour · day): a select case is written into the ko value, and the ko guard
 *  (verify-no-ascii-token-in-ko-value) reads a lowercase word of 3+ letters there as untranslated English. The words shown are hers. */
export function ageParts(ms: number): { unit: 's' | 'm' | 'h' | 'd'; n: number } {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return { unit: 's', n: 0 };
  if (s < 3600) return { unit: 'm', n: Math.floor(s / 60) };
  if (s < 86400) return { unit: 'h', n: Math.floor(s / 3600) };
  return { unit: 'd', n: Math.floor(s / 86400) };
}

/** the request's age at `now` (명세 B-2: the waiting chip is not shown while the computer's state is unknown) */
export function requestAge(r: PermissionRequest, now: number): ReturnType<typeof ageParts> {
  return ageParts(now - Date.parse(r.created_at));
}

/** story 4542: the tool as this card names it — the server's name in this language, else the value as it is (never guessed here) ·
 *  story #4590: null when the daemon did not read a tool (a terminal-only question) — the card says where to see it instead */
export function shownToolName(r: Pick<PermissionRequest, 'tool' | 'tool_name'>, locale: string): string | null {
  const n = r.tool_name;
  return (n && (locale === 'en' ? n.en : n.ko)) || r.tool || null;
}

/**
 * story 4938: the summary as the card shows it. The Mac's masking block used to carry a Korean word («••••(가림)») — on an English
 * screen one line read in two languages; the block is now only «••••» (the card's note «Values that look like secrets were masked» says
 * what it means, in the screen's language). A request an older Mac app already sent still has the old word: it is shown without it.
 */
export function shownSummary(summary: string, masked: boolean): string {
  return masked ? summary.replaceAll('••••(가림)', '••••') : summary; // only a summary the Mac says it masked — a command that happens to contain those characters is shown as it is
}

const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Read']);

/**
 * story 4949: the second line of a request's ROW in the approvals list says WHICH file or command — three rows of «Claude Code · SYJ-MacBook-Pro / Write» are alike until one is opened.
 * The summary as the card shows it; for a file tool's path longer than a row can hold, its end (the folder it sits in and the file name) behind «…/» — the end is what tells files apart.
 * null = no summary (a terminal-only question whose detail was not read).
 */
export function rowSummary(r: Pick<PermissionRequest, 'tool' | 'summary' | 'masked'>): string | null {
  if (r.summary === null || r.summary === '') return null;
  if (r.tool === 'SandboxNetwork') return null; // the card hides a network question's address until the person presses Allow — so does the row
  const s = shownSummary(r.summary, r.masked);
  if (!FILE_TOOLS.has(r.tool ?? '') || s.length <= 32 || !s.includes('/')) return s;
  const parts = s.split('/').filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : s;
}

/** story 4542 (Yuna · Kadir ④): «{agent} · {computer}» — the computer not again when the agent's name already ends in exactly
 *  « · {computer}» (the same rule as the phone's sheet and the push) */
export function agentOnDevice(agent: string | null | undefined, device: string | null | undefined): string {
  const a = (agent ?? '').trim();
  const d = (device ?? '').trim();
  if (!d) return a;
  if (!a) return d;
  return a.endsWith(` · ${d}`) ? a : `${a} · ${d}`;
}
