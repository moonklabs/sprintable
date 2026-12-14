'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { AlertTriangle, Check, ChevronDown, Circle, CircleDashed, CircleDot, Loader2, SquareX, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ds/chip';
import { IconButton } from '@/components/ds/icon-button';
import type { RoomHeadChip } from '@/components/chat/room-head';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { fetchWithAuth } from '@/lib/db/client';
import { useSseNotifications } from '@/hooks/use-sse-notifications';
import { useFlatHref } from '@/hooks/use-flat-href';
import { usePairHref } from '@/hooks/use-pair-href';
import { RemoteControlLink, useRemoteOff } from '@/components/desktop/remote-off';
import { useFieldDraft } from '@/hooks/use-field-draft';
import { usePhoneBridge } from '@/components/providers/phone-bridge-context';
import { useDirectRoad } from './use-direct-road';
import { buildLoginRedirect } from '@/lib/auth/session-redirect';
import { readStartableKeyed } from '@/lib/phone-start';
import { readClock } from '@/lib/phone-clock';
import { checkCommand, commandOnPhone, type CommandDeps, type CommandOutcome, type Pending, type Verb } from '@/lib/phone-command';
import { limitHeld, limitLine, limitLooksAgain, limitTime, type RestLineKey, type SessionLimit } from '@/lib/agent-session-limit';
import { runInfoLine, type SessionRun } from '@/lib/agent-session-run';
import { inboxStop, type SessionInbox } from '@/lib/agent-session-inbox';
import { useViewerTimeZone } from '@/components/viewer-time-zone';
import { AgentChangesSheet } from '@/components/chat/agent-changes-sheet';
import { AgentRecordsSheet } from '@/components/chat/agent-records-sheet';
import { shellTakesRecords } from '@/lib/phone-records';

/**
 * story #4534 (명세 모음 B-3 · «상태 칩 ↔ 서버 세션 상태») — the agent's session in its DM: the desktop bar's words and shapes
 * (no new word). In a browser the web only looks (it has no device key to sign with): one line where the phone's buttons would be.
 * Inside the phone app, while the agent works: [멈춤] [지금 지시] — the shell signs (its own sheet · the OS prompt) and the strip
 * keeps one line for how it went. Read again on `desktop.session_changed` and every 30 s.
 */
// story #4534 (relay contract v1.12 · Yuna 03:04Z · 03:06Z): the board's own words — asked in the terminal · an error · paused at a
// usage limit — never shown as «다음 일 기다림»; a usage limit carries its why (`limit`)
/** story #4763 (AC4 · AC12): the first-screen question that stands at that computer — the daemon's own closed list (folder trust · Claude's new-MCP-server(s) question · Codex's update) */
export type FirstScreenAsk = 'trust' | 'mcp' | 'mcp_many' | 'update'
type SessionState = 'starting' | 'working' | 'idle' | 'waiting_permission' | 'waiting_input' | 'error' | 'paused_limit' | 'stopped' | 'unknown'
  // story #4599 (relay contract v1.13.2 · Yuna 12:4xZ ① · PO 14:25Z): the turn is held by a macOS window on that computer (a
  // folder-access question only the person at the Mac can answer) — «macOS 창 대기», its own line naming the folder when the daemon
  // read it; inside the phone app one button, [세션 끝내기] (a signed end_session — [멈춤] would not work: Esc · SIGTERM are ignored
  // there); a browser has no key to sign with, so no button — its line says where the handles are
  | 'waiting_system'
  // story #4534 (Yuna 05:41Z): a word this page does not know — not the server's `unknown` (= the computer lost): its own line
  | 'unrecognized';
export type WorkHoldWhy = 'tools_unconfirmed' | 'tools_failed';
interface View {
  // story #4951 (①c): the session's key (the «바뀐 파일» ask names it) and whether THIS person may read the changed-file list — the computer's pairing person alone, the
  // server's value (an older server sends neither → no button)
  session_key?: string | null;
  can_read_changes?: boolean;
  // story #4733: the computer this session runs on (the server sends it with the session; an older one sends none)
  setup_id?: string | null;
  // story 4979: the last time that computer ITSELF spoke (its own presence · reports — never the server's tick); the server sends it with the session, an older one sends none
  last_heard_at?: string | null;
  device_name: string | null;
  // story #4534 (Kadir 4960 · PO 05:36Z): `state` = the five words a reader from before knows · `activity` = the board's own word
  state: SessionState | null;
  activity?: string | null;
  // story #4534 (0438 · PO 06:30Z): the daemon says whether an instruction can go into this session's turn — [지금 지시] only when
  // true (a daemon from before says nothing → hidden: its «지금 턴» was not so). It hides a button; the daemon decides again.
  instruct_now?: boolean | null;
  // story 4976 (A3 · Kadir 871 ⓓ): this computer's app OPENS a sealed instruction (it said so itself) — a sealed instruction is made only when true; absent / false / null → the plain road (an app from before opens none)
  sealed_prompt?: boolean | null;
  limit?: SessionLimit | null;
  // story 4686 (AC2): what it really runs on — model · whether the profile named it · thinking depth · account (the server sends it only while
  // the computer is heard and the session lives; an older server sends none → no line)
  run?: SessionRun | null;
  // story 4684 (Yuna ux1-copy §L ②③): why THIS computer receives no new work for the agent — the board's stop word (the server sends it only while
  // the computer is heard and the session lives; an older server sends none → no line)
  inbox?: SessionInbox | null;
  // story #4763 (AC4): the first-screen question that stands at that computer (one closed word) — the session reads `starting` while it stands, which said «시작됨» for minutes;
  // the server sends it only while the computer is heard and the session lives (an older server sends none → the line as before)
  first_screen?: { ask: FirstScreenAsk } | null;
  // story #4779 (AC3): why work does not reach this agent — its Sprintable tools link (one closed word); the server sends it only while the computer is heard and the session lives (an older server sends none → no line)
  work_hold?: { why: WorkHoldWhy } | null;
  // the runtime of the session (the server sends it with the session): the failed line names the button of THAT runtime's board
  runtime?: string | null;
  // story #4599: a held turn's why — the folder the macOS window asks about, when the daemon read it (a closed list; null = not read)
  system?: { folder?: SystemFolder | null } | null;
  // story #4641: a permission widening a person made at the terminal — the three keys, only while one is stored (the server's)
  permission_widened_at?: string | null;
  permission_widened_from?: string | null;
  permission_widened_to?: string | null;
  remote_control: boolean;
  can_command?: boolean;
  pending_permission_request_id: string | null;
  /** story #4590: the question it waits on can only be answered in that computer's terminal (the server reads it from the request
   *  rows) — the strip says so in place of the inbox line (an older server sends none) */
  ask_terminal_only?: boolean;
}

// the desktop bar's own marks and tones (board.ts DISPLAY · Yuna 17:27Z): idle = a filled dot, muted · done = a check, success ·
// working = primary · waiting for permission = warning · unknown = a dashed ring, muted
const SHAPES: Record<SessionState, { icon: LucideIcon; tone: string }> = {
  starting: { icon: Circle, tone: 'text-muted-foreground' },
  working: { icon: Loader2, tone: 'text-primary' },
  idle: { icon: Circle, tone: 'text-muted-foreground fill-current' },
  waiting_permission: { icon: AlertTriangle, tone: 'text-warning' },
  waiting_input: { icon: CircleDot, tone: 'text-foreground' },
  error: { icon: SquareX, tone: 'text-destructive' },
  paused_limit: { icon: Circle, tone: 'text-muted-foreground fill-current' },
  waiting_system: { icon: AlertTriangle, tone: 'text-warning' }, // Yuna ①: the «권한 대기» look (a person's hand needed), its own word
  stopped: { icon: Check, tone: 'text-success' },
  unknown: { icon: CircleDashed, tone: 'text-muted-foreground' },
  unrecognized: { icon: CircleDashed, tone: 'text-muted-foreground' },
};
// story #4599 (Yuna ① · macOS's own Korean window spelling): the folder the window asks about (a closed list from the server)
type SystemFolder = 'documents' | 'desktop' | 'downloads' | 'network_volume' | 'icloud';
const SYSTEM_FOLDERS: ReadonlySet<string> = new Set<SystemFolder>(['documents', 'desktop', 'downloads', 'network_volume', 'icloud']);
const REREAD_MS = 30_000;

/** story #4534 (Kadir 4960 · PO 05:36Z): the board's own word when the server sends one (`activity`), else the five-word `state`;
 *  a word this page does not know falls back to the five-word `state`, then to «unrecognized» (its own line — never the «computer lost»
 *  line) — never a crash (a server newer than this bundle) */
export function shownState(view: { state: string | null; activity?: string | null }): SessionState {
  const known = (w: string | null | undefined): w is SessionState => !!w && w !== 'unrecognized' && Object.hasOwn(SHAPES, w);
  if (known(view.activity)) return view.activity;
  return known(view.state) ? view.state : 'unrecognized';
}

/** story 4675 (F2 · Yuna §I Q-d): the one place the session's word is chosen — the strip and the workforce detail's «지금 도는
 *  컴퓨터» line say the same word for the same agent. Claude at a usage limit (or a limit the app held) wears «사용 한도». */
/** story #4833: the sentence of a «rest» line (a limit · a pause · a wait) — one place for the DM strip and the Today list (each key read by its own
 *  literal call: the dead-key guard's axis A) */
export function restSentence(t: (key: string, values?: Record<string, string>) => string, key: RestLineKey, time: string): string {
  return {
    waitingInput: () => t('line.waitingInput'), error: () => t('line.error'),
    paused: () => t('line.paused', { time }), pausedAgain: () => t('line.pausedAgain', { time }),
    limitMaybe: () => t('line.limitMaybe'), limitNo: () => t('line.limitNo'), limitUnknown: () => t('line.limitUnknown'), limitLooking: () => t('line.limitLooking'),
    limitErrorNoTime: () => t('line.limitErrorNoTime'), limitErrorAhead: () => t('line.limitErrorAhead', { time }), limitErrorPassed: () => t('line.limitErrorPassed'),
    limitHeld: () => t('line.limitHeld'),
  }[key]();
}

export function sessionStateLabel(view: { state: string | null; activity?: string | null; limit?: SessionLimit | null; first_screen?: { ask: FirstScreenAsk } | null; device_is_mine?: boolean }, t: (key: string) => string): string {
  const state = shownState(view);
  // story #4763 (AC4 · AC12): a session that waits on a question at its computer — before it has begun to run, or after an instruction went in (the CLI stands on the question) — says so, not
  // «시작됨» / «작업 중»; the server sends the question only while the computer is heard and the session lives
  // story #4931: the question stands at a computer that is NOT the reader's own (the server says `device_is_mine: false`): «your answer» is untrue for this reader — only the person at that Mac can answer, so the line says «that Mac».
  // The computer's NAME is not in the sentence: the row already prints it on its own line right below (a second copy was a repeat). A server that does not say (`device_is_mine` absent) keeps the line as it was.
  if ((state === 'starting' || state === 'working' || state === 'idle') && view.first_screen?.ask) {
    return view.device_is_mine === false ? t('state.waiting_first_screen_other') : t('state.waiting_first_screen');
  }
  // story #4685 (Yuna §③): a limit the app looks at again by itself (`limit.looks`) is «한도로 쉬는 중»; only a held one, or one from a
  // daemon that does not look (no `looks`), keeps «사용 한도» — the strip's dot and line follow the same decision (limitLooksAgain)
  const looksAgain = limitLooksAgain(state, view.limit);
  const claudeLimit = (state === 'waiting_input' && !!view.limit?.self_resume && !looksAgain) || limitHeld(state, view.limit);
  return claudeLimit ? t('state.usage_limit')
    : looksAgain ? t('state.paused_limit')
    : state === 'starting' ? t('state.starting')
      : state === 'working' ? t('state.working')
        : state === 'idle' ? t('state.idle')
          : state === 'waiting_permission' ? t('state.waiting_permission')
            : state === 'waiting_input' ? t('state.waiting_input')
              : state === 'error' ? t('state.error')
                : state === 'paused_limit' ? t('state.paused_limit')
                  : state === 'waiting_system' ? t('state.waiting_system')
                    : state === 'stopped' ? t('state.stopped')
                      // story #4833: «연결 끊김 · 상태 모름» (the Mac app's word) says the computer was lost — a word this page does not know is not that
                      : state === 'unknown' ? t('state.unknown') : t('state.unrecognized');
}
/** the daemon's cut (contracts/send-prompt-vectors.json text_max · UTF-16 units — a string's length) */
const INSTRUCTION_MAX = 8000;
/** story #4534 (Kadir 06:21Z ④ · Yuna 06:29Z ②): an instruction into the turn — code points, as the shell · the daemon · the server
 *  count; the sheet shows the count and stops a longer one before it is signed (never cut — the person would not know) */
export const INSTRUCT_NOW_MAX = 400;
const codePoints = (text: string) => [...text].length;


async function readView(agentId: string): Promise<View | null> {
  try {
    const res = await fetchWithAuth(`/api/agents/${agentId}/desktop-session`);
    return res.ok ? ((await res.json()) as View) : null;
  } catch {
    return null;
  }
}

/** story 5106 — the room head's own parts, handed to the strip when the strip IS the room's whole head (lg up, a DM with an agent): the tag · the people · the «+» · the «⋯» menu join the state on ONE line. Below lg the shell's own bar carries them and none is given. */
export interface StripHead { tag?: string | null; subline?: string | null; chips: RoomHeadChip[]; moreCount?: number; addLabel: string; onAdd?: () => void; trailing?: ReactNode }

export function AgentSessionStrip({ agentId, conversationId, projectId, agentName, head, onRecordsOpener }: {
  agentId: string; conversationId: string; head?: StripHead;
  /** story 5166 (P3b): the room's project — «바뀐 파일» then lists the project's folders on the computer, not only this session's folder */
  projectId?: string | null;
  /** story 5166: this agent's name — a folder of the list says it works there */
  agentName?: string | null;
  /** story 5106 — the «기록» button left the row (the «⋯» menu holds it): the strip hands the page the way to open ITS sheet (the one that goes through this session's computer), or null while there is none */
  onRecordsOpener?: (open: (() => void) | null) => void;
}) {
  // story 4684 (Kadir 5084): the view is kept WITH the agent it was read for. A read that fails keeps the last view (a network blip must not blank the
  // strip) — but only that same agent's: when the DM moves from A to B and B's first read comes back empty, A's lines (its stop, its run, its
  // computer) must not show on B's screen. Not a `key` at one call site: every caller is covered.
  const [loaded, setLoaded] = useState<{ agentId: string; view: View } | null>(null);
  const view = loaded?.agentId === agentId ? loaded.view : null;
  const [nudges, setNudges] = useState(0);
  // story #4534: when the view was read — a limit's «passed» is judged on this page's clock at that read (never in render)
  const [readAt, setReadAt] = useState(0);

  useSseNotifications({
    extraEventNames: ['desktop.session_changed'],
    onExtraEvent: (_name, data) => {
      const raw = typeof data === 'string' ? data : JSON.stringify(data);
      try {
        if ((JSON.parse(raw) as { agent_member_id?: string }).agent_member_id === agentId) setNudges((n) => n + 1);
      } catch {
        // not ours
      }
    },
  });

  useEffect(() => {
    let off = false;
    const read = () => void readView(agentId).then((v) => { if (!off) { setLoaded((prev) => (v ? { agentId, view: v } : prev?.agentId === agentId ? prev : null)); setReadAt(Date.now()); } });
    read();
    const id = setInterval(read, REREAD_MS);
    return () => { off = true; clearInterval(id); };
  }, [agentId, nudges]);

  if (!view?.state) return head ? <HeadOnlyRow head={head} /> : null; // not on a computer · no session: the DM as it was (below lg) — at lg up the room head's one row, with no state

  return <Strip view={{ ...view, state: shownState(view) }} readAt={readAt} agentId={agentId} conversationId={conversationId} projectId={projectId ?? null} agentName={agentName ?? null} reread={() => setNudges((n) => n + 1)} head={head} onRecordsOpener={onRecordsOpener} />;
}

/** the strip's outer box: the strip as it was (below lg · a person who is not at the head) — or, lg up, the ROOM HEAD (`room-head`, which the page tests and the pair list look for) with the strip inside it */
function StripRoot({ head, children }: { head?: StripHead; children: ReactNode }) {
  // story 5148: while the soft keyboard is up the strip is its one row — the notes under it (the line · the inbox · the work hold · …) come back with the keyboard's going
  const inner = 'text-xs [&>a]:mt-1 [&>a]:block [&>p]:mt-1 kbd:[&>a]:hidden kbd:[&>p]:hidden';
  return head ? (
    <header className="flex-shrink-0 border-b border-ds-line px-6 py-2" data-testid="room-head"><div className={inner} data-testid="agent-session-strip">{children}</div></header>
  ) : (
    <div className={`border-b border-border px-4 py-2 ${inner}`} data-testid="agent-session-strip">{children}</div>
  );
}

function HeadTag({ tag, subline }: { tag?: string | null; subline?: string | null }) {
  return (
    <>
      {tag ? <Chip data-testid="room-head-tag">{tag}</Chip> : null}
      {subline ? <p className="m-0 min-w-0 shrink-[3] truncate text-ds-mono-md tabular-nums text-ds-ink-3" data-testid="room-head-subline">{subline}</p> : null}
    </>
  );
}

/** the people of the room, drawn small on the row (names only — the agent's connection words are in the disclosure): a cut «…» when the row is full, and the «+» that ends the people (add a person) */
function HeadPeople({ head, withState }: { head: StripHead; withState: boolean }) {
  return (
    <span className="flex min-w-0 shrink items-center gap-1.5 text-ds-mono-md text-ds-ink-3" data-testid="room-head-people">
      <span className="flex min-w-0 items-center gap-2 truncate" data-testid="room-head-chips">
        {head.chips.map((c) => (
          <span key={c.id} className="inline-flex min-w-0 items-center gap-1.5 text-ds-small text-ds-ink" data-testid="room-head-chip">{c.who}{withState ? (c.state ?? null) : null}</span>
        ))}
        {(head.moreCount ?? 0) > 0 ? <span className="tabular-nums" data-testid="room-head-more">+{head.moreCount}</span> : null}
      </span>
    </span>
  );
}

/** what the state chip opens besides the run line: the agent's connection (the chip's own state word) — the room's facts that left the row. Null when the room has none. */
function headFacts(head: StripHead): ReactNode {
  const stated = head.chips.filter((c) => c.state);
  if (stated.length === 0 && !head.onAdd) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="agent-session-room-facts">
      {stated.map((c) => <span key={c.id} className="inline-flex items-center gap-1.5 text-ds-small text-ds-ink" data-testid="room-head-chip-state">{c.who}{c.state}</span>)}
      {head.onAdd ? <IconButton icon="add" iconSize="sm" label={head.addLabel} onClick={head.onAdd} data-testid="room-head-add" className="size-ds-tag" /> : null}
    </div>
  );
}

/** lg up, a DM with an agent that has NO session on a computer (or the first read is not back): the room head's one row — the tag · the people with their words · «⋯» — no state yet, and no second row (the room head was two rows + this) */
function HeadOnlyRow({ head }: { head: StripHead }) {
  return (
    <StripRoot head={head}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-testid="agent-session-row">
        <HeadTag tag={head.tag} subline={head.subline} />
        <HeadPeople head={head} withState />
        {head.onAdd ? <IconButton icon="add" iconSize="sm" label={head.addLabel} onClick={head.onAdd} data-testid="room-head-add" className="size-ds-tag" /> : null}
        {head.trailing ? <span className="ml-auto flex shrink-0 items-center gap-1" data-testid="agent-session-trailing">{head.trailing}</span> : null}
      </div>
    </StripRoot>
  );
}

/** what the strip's line says after a press: on its way, or how it ended (stop · instruction keep their own verbs — Yuna 12:47Z; an
 *  end of the session borrows the stop's lines — Yuna ①: no new words of its own, an end that went through shows the ended state) */
type Result = { verb: Verb; busy: true } | { verb: Verb; busy: false; outcome: CommandOutcome };

function Strip({ view, readAt, agentId, conversationId, projectId, agentName, reread, head, onRecordsOpener }: { view: View & { state: SessionState }; readAt: number; agentId: string; conversationId: string; projectId: string | null; agentName: string | null; reread: () => void; head?: StripHead; onRecordsOpener?: (open: (() => void) | null) => void }) {
  const t = useTranslations('chats.agentSession');
  const flatHref = useFlatHref();
  const { inPhoneApp: phone, phoneCall } = usePhoneBridge();
  useDirectRoad(typeof view.setup_id === 'string' && view.setup_id !== '' ? view.setup_id : undefined); // story 4993 (PO ⓐ): this computer's room is in front — its direct road is made and kept while it is
  const [result, setResult] = useState<Result | null>(null);
  // Kadir 4955 · Yuna · PO 13:27Z: a command whose end is not known — [결과 확인] follows it (never a second one). While it is
  // unknown: an instruction → [지금 지시] becomes [결과 확인] ([멈춤] stays — the safety handle) · a stop → both become [결과 확인]
  const [pending, setPending] = useState<Pending | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // story #4599 (Yuna ① · PO 14:25Z): [세션 끝내기] asks once — it cannot be undone (the destructive weight of 4580's second card); the
  // first focus is [취소]
  const [endOpen, setEndOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false); // story #4951 ①c: the «바뀐 파일» sheet
  const [detailsOpen, setDetailsOpen] = useState(false); // story 5106: the state chip's disclosure (the run line · the room's facts)
  const detailsId = useId();
  // story 4977 (B3-2b): the «기록» sheet — the history of this chat, opened by the phone's shell. Only inside the app, and only when THIS shell says it opens records (`shell.caps` · read, never guessed from a version).
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [recordsShell, setRecordsShell] = useState(false);
  const hasComputer = typeof view.setup_id === 'string' && view.setup_id !== '';
  const setupName = hasComputer ? (view.setup_id as string) : '';
  const phoneCallRef = useRef(phoneCall); // the bridge wrapper is new at every render: the read below must not run again for each of them
  useEffect(() => { phoneCallRef.current = phoneCall; }); // (kept current after each render — a ref is not written while rendering)
  useEffect(() => {
    if (!phone || !hasComputer) return undefined; // asked only where the button could stand: in the app, for a session that names its computer
    let live = true;
    void shellTakesRecords((type, args) => phoneCallRef.current(type, args)).then((ok) => { if (live) setRecordsShell(ok); });
    // the button and the sheet belong to THIS computer: when the session loses it (or names another) both go, and what comes back is asked again — a sheet never reopens by itself
    return () => { live = false; setRecordsShell(false); setRecordsOpen(false); };
  }, [phone, hasComputer, setupName]);
  // story #4733 (Yuna 4733 §6): the hard end's dialog points at the phone's own [세션 종료] — drawn only where that button exists for this agent (its computer speaks
  // `clock` and this person may command it); an old app or a person without the right gets no line that points at nothing. Asked when the dialog opens.
  const [clockAvailable, setClockAvailable] = useState(false);
  useEffect(() => {
    if (!endOpen || !phone) return undefined;
    let live = true;
    void (async () => {
      setClockAvailable(false); // every opening asks again (set in the async step, not in the effect body): the last answer is not this one's
      const list = await readStartableKeyed(phoneCall);
      if (!live) return;
      if (list.kind !== 'view') return;
      // the phone's [세션 종료] is on a RUNNING agent's row of a computer that speaks `clock` and that this person may command
      // THIS session's computer: the one the server names; with no name, only when exactly one computer has this agent running (never a guess between two)
      const running = list.view.computers.filter((c) => c.agents.some((a) => a.agent_member_id === agentId && a.running === true));
      const computer = typeof view.setup_id === 'string' ? running.find((c) => c.setup_id === view.setup_id) : running.length === 1 ? running[0] : undefined;
      if (!computer) return;
      const read = await readClock(computer.setup_id, list.phoneKeyId);
      if (live) setClockAvailable(read.kind === 'read' && read.read.supported && read.read.remoteControl && read.read.reachable);
    })().catch(() => { if (live) setClockAvailable(false); });
    return () => { live = false; };
  }, [endOpen, phone, phoneCall, agentId, view?.setup_id]);
  const endCancelRef = useRef<HTMLButtonElement>(null);
  // what was written stays until it went somewhere (spec B-3: «쓴 글은 남김») — kept as a draft per agent · conversation (#4370)
  const [draft, setDraft, clearDraft] = useFieldDraft({ surface: 'agent-instruct', targetId: `${agentId}:${conversationId}`, field: 'text' });
  // Claude at a usage limit (it may continue by itself, or ask in its terminal) wears the board's «사용 한도» look (Yuna 08:46Z) ·
  // story #4560: so does a limit the app held off at its end (Yuna §③ — a person's hand is needed at that terminal)
  // story #4685 (Yuna §③): a limit the app looks at again by itself (`limit.looks`) is «한도로 쉬는 중» with the quiet dot — the same
  // look as paused_limit; only a held one, or one from a daemon that does not look, keeps «사용 한도» and the warning
  const looksAgain = limitLooksAgain(view.state, view.limit);
  const claudeLimit = (view.state === 'waiting_input' && !!view.limit?.self_resume && !looksAgain) || limitHeld(view.state, view.limit);
  const shapeState = looksAgain ? 'paused_limit' : view.state;
  const { icon: Shape, tone } = claudeLimit ? { icon: AlertTriangle, tone: 'text-warning' } : SHAPES[shapeState];
  const unknown = view.state === 'unknown' || view.state === 'unrecognized';
  const busy = result?.busy === true;
  // the buttons: inside the phone app · remote control on · a person who may command it (the server's own rule).
  // [멈춤] while it works AND while it waits on a permission (Kadir 325 · PO 04:34Z: the daemon takes a stop then too — a person
  // must be able to stop an agent that is asking); [지금 지시] only while it works (it goes into a running turn)
  const mayCommand = phone && view.remote_control && view.can_command !== false;
  // story #4599 (Yuna ①): not while a macOS window holds its turn — [멈춤] would not work there (Esc · SIGTERM ignored)
  const canStop = mayCommand && (view.state === 'working' || view.state === 'waiting_permission');
  // story #4599 (PO 14:25Z · Yuna ①): on a held turn, [세션 끝내기] alone — inside the phone app only (the shell signs `end_session` — a
  // browser has no device key, and no unsigned command path is opened: the 4534 rule); the server refuses a stop there (system_wait_end_only)
  const canEnd = mayCommand && view.state === 'waiting_system';
  // story #4534 (PO 06:30Z · 07:00Z): and only when the daemon says it can put it into the turn (instruct_now) — all three, or none
  const canInstruct = mayCommand && view.state === 'working' && view.instruct_now === true;
  const checkOnly = pending?.verb === 'stop';
  const count = codePoints(draft);
  const tooLong = count > INSTRUCT_NOW_MAX;
  // story 4675: the word comes from one function (the workforce detail says the same) — `view.state` here is already the shown one
  const label = sessionStateLabel({ state: view.state, activity: null, limit: view.limit, first_screen: view.first_screen }, t);

  const deps: CommandDeps = {
    phoneCall,
    newKey: () => crypto.randomUUID(),
    sendMessage: async (content) => {
      try {
        const res = await fetchWithAuth(`/api/conversations/${conversationId}/messages`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
  };
  const settle = (verb: Verb, outcome: CommandOutcome) => {
    if (verb === 'send' && (outcome.kind === 'sent_now' || outcome.kind === 'sent_after_step' || outcome.kind === 'sent_as_message' || outcome.kind === 'sent_as_message_not_now')) clearDraft();
    setPending(outcome.kind === 'unknown' ? outcome.pending : null);
    // story #4599 (Yuna ①): an end that went through has no line of its own — the strip shows the ended state the server reports next
    setResult(outcome.kind === 'ended' ? null : { verb, busy: false, outcome });
    reread();
  };
  const run = async (verb: Verb, text?: string) => {
    setResult({ verb, busy: true });
    // story 4993 (5a): the computer this session runs on — the shell may take the press over the same-network direct road to it (the server's POST is the road when it does not)
    const setupId = typeof view.setup_id === 'string' && view.setup_id !== '' ? view.setup_id : undefined;
    settle(verb, await commandOnPhone(
      verb === 'stop' ? { agentId, kind: 'stop_session', ...(setupId ? { setupId } : {}) }
        : verb === 'end' ? { agentId, kind: 'end_session', ...(setupId ? { setupId } : {}) }
          : { agentId, kind: 'send_prompt', text: text ?? '', conversationId, computerOpensSealed: view.sealed_prompt === true, ...(setupId ? { setupId } : {}) }, deps,
    ));
  };
  // [결과 확인]: the same command followed again — no signature, no sheet
  const check = async () => {
    if (!pending) return;
    setResult({ verb: pending.verb, busy: true });
    settle(pending.verb, await checkCommand(agentId, pending, deps));
  };

  const showChanges = view.can_read_changes === true && typeof view.session_key === 'string' && view.session_key !== '';
  const changesButton = showChanges ? <Button size="sm" variant="outline" onClick={() => setChangesOpen(true)} data-testid="agent-changes-open">{t('changes.button')}</Button> : null;
  // story 5106 (PO 12-02): the «기록» button is not on the row any more — the room's «⋯» menu holds it. The sheet stays HERE (it goes through THIS session's computer); the page gets the way to open it
  const showRecords = phone && recordsShell && hasComputer;
  useEffect(() => {
    onRecordsOpener?.(showRecords ? () => setRecordsOpen(true) : null);
    return () => onRecordsOpener?.(null);
  }, [showRecords, onRecordsOpener]);
  // story 5106: the buttons of the one row. [바뀐 파일] and [멈춤] (the handle that cuts a runaway) are ALWAYS on the first row; [지금 지시] · [세션 끝내기] take the first row when there is room and wrap to a second only when there is not
  // ([결과 확인] takes the place of the button it follows). Same conditions as before — only the places moved.
  const stopOrCheck = canStop ? (checkOnly
    ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void check()}>{t('button.checkResult')}</Button>
    : <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('stop')}>{t('button.stop')}</Button>) : null;
  const secondary = canStop
    ? (pending && !checkOnly
      ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void check()}>{t('button.checkResult')}</Button>
      : !pending && canInstruct ? <Button size="sm" variant="outline" disabled={busy} onClick={() => setSheetOpen(true)}>{t('button.instruct')}</Button> : null)
    : canEnd
      ? (pending
        ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void check()}>{t('button.checkResult')}</Button>
        : <Button size="sm" variant="outline" disabled={busy} onClick={() => setEndOpen(true)}>{t('button.endSession')}</Button>)
      : null;
  const roomFacts = head ? headFacts(head) : null; // the agent's connection words and the «+» — the room's facts, kept out of the row (PO 12-02: «연결됨» in the disclosure only)
  // story 5106 (PO 12-02 ruling C): the computer's NAME is what gives way on a phone — the strip without the room head (the phone app · below lg) keeps [상태 칩] [바뀐 파일] [멈춤] [지금 지시] on ONE row and writes the name in the chip's disclosure instead; the room head (lg up) has room and keeps it on the row
  const deviceName = view.device_name?.trim() ? view.device_name : null;
  const deviceInRow = head ? deviceName : null;
  const deviceInDetails = head ? null : deviceName;
  const hasDetails = Boolean(view.run) || Boolean(roomFacts) || Boolean(deviceInDetails); // the chip opens something only when there is something in it
  const chipClass = unknown ? 'inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2 py-0.5 text-muted-foreground'
    : 'inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-foreground';
  const chipInner = (
    <>
      <Shape className={`shrink-0 ${view.state === 'idle' || shapeState === 'paused_limit' ? 'size-2' : 'size-3'} ${tone}${view.state === 'working' ? ' animate-spin' : ''}`} aria-hidden />
      <span className="min-w-0 truncate">{label}</span>
      {hasDetails ? <ChevronDown className={`size-3 shrink-0 text-muted-foreground transition-transform ${detailsOpen ? 'rotate-180' : ''}`} aria-hidden /> : null}
    </>
  );
  return (
    <StripRoot head={head}>
      {/* story 5106: the row is two boxes that may wrap: the PRIMARY group (tag · facts · state · computer · people · [바뀐 파일] [멈춤] · «⋯») never wraps inside — the computer's name and the people give way with «…» — and the SECONDARY group ([지금 지시] · [세션 끝내기] · [결과 확인]) takes a second row only when the first has no room (measured: with the parts wrapping one by one, a long computer name pushed [멈춤] under the row) */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-testid="agent-session-row">
        <div className="flex min-w-0 flex-auto items-center gap-2" data-testid="agent-session-primary">
          {head ? <HeadTag tag={head.tag} subline={head.subline} /> : null}
          {hasDetails ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              title={label}
              className={`${chipClass} h-auto min-w-0 shrink font-normal touch:min-h-ds-touch touch:px-3`}
              aria-expanded={detailsOpen}
              aria-controls={detailsOpen ? detailsId : undefined}
              aria-label={`${label} — ${t('details.toggle')}`}
              onClick={() => setDetailsOpen((o) => !o)}
              data-testid="agent-session-chip"
            >
              {chipInner}
            </Button>
          ) : (
            <span className={`${chipClass} min-w-0 shrink`} title={label} data-testid="agent-session-chip">{chipInner}</span>
          )}
          {deviceInRow ? <span className="min-w-0 truncate text-muted-foreground" title={deviceInRow} data-testid="agent-session-device">{deviceInRow}</span> : null}
          {head ? <HeadPeople head={head} withState={false} /> : null}
          {changesButton || stopOrCheck ? <span className="ml-auto flex shrink-0 gap-2" data-testid="agent-session-buttons">{changesButton}{stopOrCheck}</span> : null}
          {head?.trailing ? <span className={`${changesButton || stopOrCheck ? '' : 'ml-auto '}flex shrink-0 items-center gap-1`} data-testid="agent-session-trailing">{head.trailing}</span> : null}
        </div>
        {secondary ? <span className="flex shrink-0 gap-2" data-testid="agent-session-more-buttons">{secondary}</span> : null}
      </div>
      {detailsOpen && hasDetails ? (
        <div id={detailsId} className="mt-2 flex flex-col gap-1.5 rounded-md border border-border bg-card p-3" data-testid="agent-session-details">
          {deviceInDetails ? <p className="min-w-0 break-words text-muted-foreground" data-testid="agent-session-device">{t('details.computer', { name: deviceInDetails })}</p> : null}
          <RunLine run={view.run ?? null} wrap />
          {roomFacts}
        </div>
      ) : null}
      {result ? <ResultLine result={result} /> : <Line view={view} now={readAt} phone={phone} href={flatHref('/inbox?tab=gates')} />}
      <InboxLine view={view} />
      <WorkHoldLine view={view} />
      <WidenedLine view={view} />
      {showRecords ? <AgentRecordsSheet key={`${view.setup_id as string}/${conversationId}`} conversationId={conversationId} setupId={view.setup_id as string} deviceName={view.device_name} open={recordsOpen} onOpenChange={setRecordsOpen} /> : null}
      {showChanges ? (
        <AgentChangesSheet agentId={agentId} sessionKey={view.session_key ?? ''} projectId={projectId ?? null} agentNames={agentName ? { [agentId]: agentName } : undefined} deviceName={view.device_name} filesHref={phone && typeof view.setup_id === 'string' && view.setup_id ? `/phone-files?setup_id=${encodeURIComponent(view.setup_id)}&agent_id=${encodeURIComponent(agentId)}` : null} open={changesOpen} onOpenChange={setChangesOpen} />
      ) : null}
      <Dialog open={endOpen} onOpenChange={setEndOpen}>
        <DialogContent showCloseButton={false} initialFocus={endCancelRef}>
          <DialogHeader>
            <DialogTitle>{t('endDialog.title')}</DialogTitle>
            <DialogDescription className="break-keep">{t('endDialog.body')}</DialogDescription>
            {clockAvailable ? <p className="break-keep text-sm text-muted-foreground" data-testid="agent-end-use-clock">{t('endDialog.useEnd')}</p> : null}
          </DialogHeader>
          <DialogFooter>
            <Button ref={endCancelRef} variant="outline" onClick={() => setEndOpen(false)}>{t('endDialog.cancel')}</Button>
            <Button variant="destructive" disabled={busy} onClick={() => { setEndOpen(false); void run('end'); }} data-testid="agent-end-confirm">{t('endDialog.confirm')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('sheet.title')}</DialogTitle>
            <DialogDescription className="break-keep">{t('sheet.note')}</DialogDescription>
          </DialogHeader>
          <Textarea
            aria-label={t('sheet.title')}
            className="min-h-24"
            value={draft}
            maxLength={INSTRUCTION_MAX}
            onChange={(e) => setDraft(e.target.value)}
            data-testid="agent-instruct-text"
          />
          <div className="flex items-start gap-2 text-xs">
            {tooLong ? <p className="break-keep text-destructive" data-testid="agent-instruct-too-long">{t('sheet.tooLong')}</p> : null}
            <span className={`ml-auto shrink-0 ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`} data-testid="agent-instruct-count">
              {t('sheet.count', { n: count, max: INSTRUCT_NOW_MAX })}
            </span>
          </div>
          <DialogFooter>
            <Button
              disabled={!draft.trim() || busy || tooLong}
              onClick={() => { const text = draft; setSheetOpen(false); void run('send', text); }}
            >
              {t('sheet.send')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </StripRoot>
  );
}

function ResultLine({ result }: { result: Result }) {
  const { phoneCall, deviceKind } = usePhoneBridge();
  const t = useTranslations('chats.agentSession');
  const pairHref = usePairHref(); // story 4780: the pairing screen's [Close] comes back to this conversation
  const remoteOff = useRemoteOff(); // story #4583: a command refused while off says who turns it on
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => { ref.current?.focus(); }, [result]); // the line takes focus (Yuna 12:47Z C)
  const line = (text: string, action?: ReactNode) => (
    <div className="flex w-full flex-wrap items-center gap-2">
      <p ref={ref} tabIndex={-1} className="break-keep text-muted-foreground outline-none" role="status" data-testid="agent-command-line">{text}</p>
      {action}
    </div>
  );
  const stop = result.verb !== 'send'; // an end borrows the stop's lines (Yuna ①: no words of its own)
  if (result.busy) return line(stop ? t('command.stopping') : t('command.sending'));
  const signIn = <Button size="sm" variant="outline" asChild><a href={buildLoginRedirect(window.location.pathname + window.location.search)}>{t('command.signInAgain')}</a></Button>;
  const pairAgain = <Button size="sm" variant="outline" asChild><a href={pairHref}>{t('command.pairAgain')}</a></Button>;
  const settings = <Button size="sm" variant="outline" onClick={() => void phoneCall('app.settings')}>{t('command.openSettings')}</Button>;
  switch (result.outcome.kind) {
    case 'stopped': return line(t('command.stopped'));
    case 'stopped_commands_running': return line(t('command.stoppedCommandsRunning'));
    case 'already_stopped': return line(t('command.alreadyStopped'));
    case 'sent_now': return line(t('command.sentNow'));
    case 'sent_after_step': return line(t('command.sentAfterStep'));
    case 'sent_as_message': return line(t('command.sentAsMessage'));
    case 'sent_as_message_not_now': return line(t('command.sentAsMessageNotNow'));
    case 'too_long': return line(t('sheet.tooLong'));
    // story 4976 A3: a sealed instruction the session could not take — not sent, not turned into a message, the words stay in the box
    case 'sealed_not_taken': return line(t('command.sealedNotTaken'));
    // story 4990: this phone has no sealed pairing with that computer — not sent (the words stay in the box), and the way to pair again is right here
    case 'sealed_pair_missing': return line(deviceKind === 'computer' ? t('command.sealedPairMissingComputer') : t('command.sealedPairMissing'), pairAgain);
    // story 4633 (Yuna 4633-hidden-text-copy.md · web line): refused for invisible characters — nothing went in, nothing was sent as a message
    case 'hidden_text': return line(t('command.hiddenText'));
    case 'unreachable': return line(stop ? t('command.stopUnreachable') : t('command.sendUnreachable'));
    // story #4599 (Yuna ① · PO 14:18Z): a [멈춤] pressed just before the macOS window came up — refused, only [세션 끝내기] works now
    case 'system_wait_end_only': return line(t('command.stopSystemWait'));
    // story #4599 (Yuna · PO 19:47Z): [세션 끝내기] found the window already answered on that Mac — nothing was ended, it works again
    case 'not_held': return line(t('command.endNotHeld'));
    case 'ended': return null; // never kept (settle clears it — the ended state is the line)
    case 'unknown': return line(stop ? t('command.stopUnknown') : t('command.sendUnknown'));
    // story #4583 (Yuna copy.md row 3): the same words as the strip's line — the owner gets the way to the switch
    case 'remote_off': return remoteOff?.owner
      ? line(t(deviceKind === 'computer' ? 'line.remoteOffOwnerComputer' : 'line.remoteOffOwner'), <RemoteControlLink />)
      : line(t(deviceKind === 'computer' ? 'line.remoteOffOthersComputer' : 'line.remoteOffOthers', remoteOff?.names ?? { owners: '', hasOwners: 'no' }));
    case 'conversation_not_found': return line(t('command.conversationNotFound'));
    case 'cancelled': return line(stop ? t('command.stop.cancelled') : t('command.send.cancelled'));
    // story 4994 (D-3): the guest desktop app is a COMPUTER — its words do not call it a phone
    case 'not_paired': return line(deviceKind === 'computer' ? (stop ? t('command.stop.notPairedComputer') : t('command.send.notPairedComputer')) : (stop ? t('command.stop.notPaired') : t('command.send.notPaired')));
    case 'signed_out': return line(stop ? t('command.stop.signedOut') : t('command.send.signedOut'), signIn);
    case 'key_invalidated': return line(stop ? t('command.stop.keyInvalidated') : t('command.send.keyInvalidated'), pairAgain);
    case 'not_registered': return line(deviceKind === 'computer' ? (stop ? t('command.stop.notRegisteredComputer') : t('command.send.notRegisteredComputer')) : (stop ? t('command.stop.notRegistered') : t('command.send.notRegistered')), pairAgain);
    case 'biometric_required': return line(stop ? t('command.stop.biometricRequired') : t('command.send.biometricRequired'), settings);
    // (the guest desktop app has no phone settings to open: its words say what is missing and there is no button that would do nothing)
    case 'no_screen_lock': return deviceKind === 'computer' ? line(stop ? t('command.stop.noScreenLockComputer') : t('command.send.noScreenLockComputer')) : line(stop ? t('command.stop.noScreenLock') : t('command.send.noScreenLock'), settings);
    default: return line(stop ? t('command.stop.failed') : t('command.send.failed'));
  }
}

// story 4686 (AC2 · Yuna run-info-1014 (2)): one muted line under the status — «{model} · 생각 깊이 {effort} · {account}» in the run settings
// screen's own words; under the status line (the status reads first), none when the server tells nothing of what it runs on. One line, cut
// at its end when it does not fit; the title carries it whole.
function RunLine({ run, wrap = false }: { run: SessionRun | null; wrap?: boolean }) {
  const ta = useTranslations('agents');
  if (!run) return null;
  const text = runInfoLine(run, ta);
  return <p className={`w-full text-muted-foreground ${wrap ? 'break-keep [overflow-wrap:anywhere]' : 'truncate'}`} title={text} data-testid="agent-session-run">{text}</p>;
}

// story 4684 (Yuna ux1-copy §L ② ③): one line under the status when THIS computer receives no new work for the agent. ② another place is
// receiving (the second install was refused) — a muted fact line · ③ another place TOOK it over (this computer was displaced) — the warning tone,
// a person should notice. No button: taking it back is the app's [여기서 받기] on that computer (a remote command would be new, and a dead end where
// remote control is off) — the line says where to press it. The computer's name is the strip's own `device_name` (none → the «this session» wording).
// Nothing when the server sends no stop, a stop whose words are not here yet (key refused · waiting list full), or the session is not live.
function InboxLine({ view }: { view: View }) {
  const t = useTranslations('chats.agentSession');
  const stop = view.state === 'stopped' || view.state === 'unknown' ? null : inboxStop(view.inbox);
  if (!stop) return null;
  const device = view.device_name?.trim() ? view.device_name : null;
  // each wording by its own literal call (the dead-key guard reads the literals)
  const text = stop === 'taken_over'
    ? (device ? t('inbox.takenOver', { device }) : t('inbox.takenOverNoDevice'))
    : (device ? t('inbox.otherReceiver', { device }) : t('inbox.otherReceiverNoDevice'));
  return <p className={`w-full break-keep [overflow-wrap:anywhere] ${stop === 'taken_over' ? 'text-warning' : 'text-muted-foreground'}`} data-testid="agent-session-inbox" data-stop={stop}>{text}</p>;
}

// story #4779 (AC3 · PO 10-25): work is not reaching this agent because its computer cannot confirm (or has lost) the link to its Sprintable tools. One line, one thing for the
// person to do — the button that stands on THAT board for that state: [다시 시작] for «not confirmed» (both runtimes) and for a failed Claude, [다시 연결] for a failed Codex
// (desktop-electron/local/src/app.ts: confirmLine :2848 · the failed Claude line · the failed Codex line). A word this page does not know shows no line.
function WorkHoldLine({ view }: { view: View }) {
  const t = useTranslations('chats.agentSession');
  const why = view.state === 'stopped' || view.state === 'unknown' || view.state === 'unrecognized' ? null : view.work_hold?.why;
  if (why !== 'tools_unconfirmed' && why !== 'tools_failed') return null;
  // «failed» names the button of the runtime's board — a runtime this page does not know (or none said) has no button name to give: no line rather than the wrong one
  if (why === 'tools_failed' && view.runtime !== 'claude' && view.runtime !== 'codex') return null;
  const device = view.device_name?.trim() ? view.device_name : null;
  // each wording by its own literal call (the dead-key guard reads the literals)
  const text = why === 'tools_unconfirmed'
    ? (device ? t('workHold.unconfirmed', { device }) : t('workHold.unconfirmedNoDevice'))
    : view.runtime === 'codex'
      ? (device ? t('workHold.failedCodex', { device }) : t('workHold.failedCodexNoDevice'))
      : (device ? t('workHold.failedClaude', { device }) : t('workHold.failedClaudeNoDevice'));
  return <p className="w-full break-keep text-warning [overflow-wrap:anywhere]" data-testid="agent-session-work-hold" data-why={why}>{text}</p>;
}

// story #4641 (Yuna's copy, 2026-10-08): one plain muted line under the session, only when a person widened the mode at the terminal —
// the mode it became (to), never the one it was. A mode outside the list shows no line.
function WidenedLine({ view }: { view: View }) {
  const t = useTranslations('chats.agentSession');
  const locale = useLocale();
  const tz = useViewerTimeZone() ?? undefined;
  const at = view.permission_widened_at;
  const to = view.permission_widened_to;
  // each name by its own literal call (the dead-key guard reads the literals); a mode outside the list has no name here and no line —
  // an unknown mode must never read as the widest one (a newer server ahead of this web)
  const mode = to === 'default' ? t('widenedMode.default') : to === 'acceptEdits' ? t('widenedMode.acceptEdits')
    : to === 'plan' ? t('widenedMode.plan') : to === 'auto' ? t('widenedMode.auto')
      : to === 'dontAsk' ? t('widenedMode.dontAsk') : to === 'bypassPermissions' ? t('widenedMode.bypassPermissions') : null;
  if (!at || !mode) return null;
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null; // a broken `at` skips the line — it must never throw and take the whole strip with it
  const time = new Intl.DateTimeFormat(locale, { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(when);
  return <p className="w-full break-keep text-muted-foreground" data-testid="agent-session-widened">{t('widened', { time, mode })}</p>;
}

/** story 4979: «마지막으로 본 지 N분 전» from the computer's own last word — a time that cannot be read (none · not a date · in the future by more than a minute) says nothing (the caller keeps the older line). Minutes up to an hour, then hours, then days. */
export function lastSeenLine(t: (key: string, values?: Record<string, number>) => string, heardAt: string | null | undefined, now: number): string | null {
  if (!heardAt) return null;
  const at = Date.parse(heardAt);
  if (!Number.isFinite(at)) return null;
  const ms = now - at;
  if (ms < -60_000) return null;
  const min = Math.max(0, Math.floor(ms / 60_000));
  if (min < 1) return t('line.disconnectedSeenNow');
  if (min < 60) return t('line.disconnectedSeenMin', { n: min });
  if (min < 24 * 60) return t('line.disconnectedSeenHour', { n: Math.floor(min / 60) });
  return t('line.disconnectedSeenDay', { n: Math.floor(min / (24 * 60)) });
}

/** story 5194: how long a «no card for this session» answer is only «checking» — the state («권한 대기») reaches the server before the card reaches the phone (the phone asks its computers every 3 s), so the first seconds must never say «cannot answer here» */
export const CARD_GRACE_MS = 15_000;
/** story 5194: how often the phone is asked again while the agent waits (an in-app call: cheap) */
export const CARD_ASK_EVERY_MS = 4_000;
/** story 5194 (PO 12-14): the line of an agent that waits on a person's permission INSIDE the phone app. «결재함에서 답할 수 있어요» only where an answer can really be given there: the server has a request row for this person (the old
 *  sealed road) OR the phone itself holds a live card of this session (the QR road — its cards never become server rows). The phone says which (`arrival.state`: yes · no · unsure); only «no» — and only after the grace —
 *  says «cannot answer here». «unsure» (an older app that does not know the call · a list not settled · no session key) keeps today's line: a warning is never made of «I do not know». */
function usePhoneCardWord(view: View & { state: SessionState }, on: boolean): 'yes' | 'checking' | 'no' {
  const { phoneCall } = usePhoneBridge();
  const callRef = useRef(phoneCall);
  useEffect(() => { callRef.current = phoneCall; });
  const hasRow = typeof view.pending_permission_request_id === 'string' && view.pending_permission_request_id !== '';
  const key = typeof view.session_key === 'string' && view.session_key !== '' ? view.session_key : null;
  const asks = on && !hasRow && key !== null;
  // the answer belongs to ONE waiting cycle of ONE session: a new session — or the same one waiting again — never reads the old word nor the old grace
  // (reset while rendering, the React way: no state set inside the effect)
  const cycle = asks ? key : null;
  const [cycleSeen, setCycleSeen] = useState<string | null>(cycle);
  const [got, setGot] = useState<{ key: string; card: 'yes' | 'no' | 'unsure' } | null>(null);
  const [graceOver, setGraceOver] = useState<string | null>(null);
  if (cycleSeen !== cycle) { setCycleSeen(cycle); setGot(null); setGraceOver(null); }
  useEffect(() => {
    if (!asks || key === null) return undefined;
    let live = true;
    let asked = 0; let taken = 0; // answers can come out of order: only one newer than the last taken counts
    const ask = () => {
      const mine = ++asked;
      let call: Promise<{ ok?: unknown; card?: unknown }>;
      try { call = Promise.resolve(callRef.current('arrival.state', { session_key: key })) as Promise<{ ok?: unknown; card?: unknown }>; } catch { call = Promise.resolve({}); }
      const take = (card: 'yes' | 'no' | 'unsure') => { if (live && mine > taken) { taken = mine; setGot({ key, card }); } };
      void call.then((a) => take(a && a.ok === true && (a.card === 'yes' || a.card === 'no') ? a.card : 'unsure'), () => take('unsure'));
    };
    ask();
    const poll = setInterval(ask, CARD_ASK_EVERY_MS);
    const grace = setTimeout(() => setGraceOver(key), CARD_GRACE_MS);
    return () => { live = false; clearInterval(poll); clearTimeout(grace); };
  }, [asks, key]);
  const card = asks ? (got !== null && got.key === key ? got.card : 'asking') : 'yes';
  if (card === 'no' && graceOver === key) return 'no';
  if (card === 'asking' || card === 'no') return 'checking';
  return 'yes';
}

function Line({ view, now, phone, href }: { view: View & { state: SessionState }; now: number; phone: boolean; href: string }) {
  const t = useTranslations('chats.agentSession');
  const tPermissions = useTranslations('agentPermissions'); // story #4590: the terminal-only line is the card's own key (Yuna §2)
  const locale = useLocale();
  const remoteOff = useRemoteOff(); // story #4583: who can turn it on (the org's value · the session's own flag decides whether to say it)
  const bridgeKind = usePhoneBridge().deviceKind;
  const phoneCard = usePhoneCardWord(view, phone && view.state === 'waiting_permission'); // story 5194 (a hook: before any early return)
  const computerGuest = phone && bridgeKind === 'computer'; // story 4994: the guest desktop app — its lines say «이 컴퓨터», not «폰»
  // story 4979 (PO 11-18): a computer that is no longer heard says WHEN it was last seen («연결이 끊겼어요 · 마지막으로 본 지 N분 전»; under a minute = «방금 전») — «상태 모름» alone when the server has no such time
  if (view.state === 'unknown') return <p className="w-full text-muted-foreground" data-testid="agent-session-line">{lastSeenLine(t, view.last_heard_at, now) ?? t('line.unknown')}</p>;
  if (view.state === 'unrecognized') return <p className="w-full break-keep text-muted-foreground" data-testid="agent-session-line">{t('line.unrecognized')}</p>;
  // story #4599 (Yuna ① · PO 14:25Z): held by a macOS window — what to do is on that computer's screen, whatever remote control says;
  // the folder named only when the daemon read it (a wrong folder name is worse than none). Inside the phone app, where [세션 끝내기]
  // stands, the line ends «여기서 [세션 끝내기]»; a browser (or a phone that may not command) says where the handles are — the phone, the
  // desktop app's [끝내기] (the `inbox`/`inboxPhone` pair's shape)
  if (view.state === 'waiting_system') {
    const f = view.system?.folder;
    // the folder's words, with their particle — «{folder} 쓸지» (each key read by its own literal call: the dead-key guard's axis A)
    const folder = !f || !SYSTEM_FOLDERS.has(f) ? null
      : f === 'documents' ? t('folder.documents') : f === 'desktop' ? t('folder.desktop') : f === 'downloads' ? t('folder.downloads')
        : f === 'network_volume' ? t('folder.network_volume') : t('folder.icloud');
    const onPhone = phone && view.remote_control && view.can_command !== false;
    const text = folder
      ? (onPhone ? t('line.waitingSystemFolderPhone', { folder }) : t('line.waitingSystemFolder', { folder }))
      : (onPhone ? t('line.waitingSystemPhone') : t('line.waitingSystem'));
    return <p className="w-full break-keep text-muted-foreground" data-testid="agent-session-line">{text}</p>;
  }
  // story #4534 (Yuna 03:04Z): what to do is «on that computer» — its own line whatever remote control says; no buttons; whether a
  // time has passed is this page's clock
  const rest = limitLine(view.state, view.limit ?? null, now);
  if (rest) {
    const time = rest.at ? limitTime(rest.at, now, locale) : '';
    return <p className="w-full break-keep text-muted-foreground" data-testid="agent-session-line">{restSentence(t, rest.key, time)}</p>;
  }
  if (view.state !== 'working' && view.state !== 'waiting_permission') return null; // idle · starting · stopped: no button place
  // remote control off wins over both (Yuna 17:27Z ②)
  // story #4583 (Yuna copy.md row 3 · PO 04:11Z: still only while it works or waits — idle agents get no line): the owner gets the way
  // to the switch on its own row, anyone else the owner's name
  if (!view.remote_control) {
    if (remoteOff?.owner) {
      return (
        <div className="flex w-full flex-col gap-1">
          <p className="w-full break-keep text-muted-foreground" data-testid="agent-session-line">{t(computerGuest ? 'line.remoteOffOwnerComputer' : 'line.remoteOffOwner')}</p>
          <RemoteControlLink />
        </div>
      );
    }
    return <p className="w-full break-keep text-muted-foreground" data-testid="agent-session-line">{t(computerGuest ? 'line.remoteOffOthersComputer' : 'line.remoteOffOthers', remoteOff?.names ?? { owners: '', hasOwners: 'no' })}</p>;
  }
  if (view.state === 'waiting_permission') {
    // story #4590 (Yuna §2): a question only that computer's terminal answers — the card's own line (one key for both), no inbox link:
    // «결재함에서 답할 수 있어요» would be untrue for it. [멈춤] stays (the daemon takes it while it waits)
    if (view.ask_terminal_only) return <p className="w-full break-keep text-muted-foreground" data-testid="agent-session-line">{tPermissions('line.terminalOnly')}</p>;
    // the web's inbox card only looks, so not «answer there» — where the request is (Yuna 17:27Z ②); the phone app's card answers
    // story 5194: the promise only where an answer can be given — «cannot answer here» when the phone says it holds no card of this session, «checking» while it is not sure yet
    if (phone && phoneCard !== 'yes') return <p className="w-full break-keep text-ds-ink-3" data-testid="agent-session-line">{phoneCard === 'no' ? t('line.notPairedPhone') : t('line.inboxChecking')}</p>;
    return <Link className="w-full text-muted-foreground underline" href={href} data-testid="agent-session-line">{phone ? t('line.inboxPhone') : t('line.inbox')}</Link>;
  }
  // story #4534 (Yuna 06:30Z): [멈춤] only, and why there is no [지금 지시] — a person used to it on another agent would not know
  if (phone && view.instruct_now === false) return <p className="w-full break-keep text-muted-foreground" data-testid="agent-session-line">{t('line.instructNotNow')}</p>;
  // inside the phone app the buttons stand in the line's place
  return phone ? null : <p className="w-full text-muted-foreground" data-testid="agent-session-line">{t('line.onPhone')}</p>;
}
