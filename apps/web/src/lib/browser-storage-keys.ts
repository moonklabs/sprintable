// story #4487 — every key this web app keeps in the browser's sessionStorage / localStorage, and whether it belongs to the
// signed-in account or stays with the device. A sign-out, an account switch and adding an account clear the account's
// keys (clearAccountScopedStorage) — a value that would flow into the next account's screen or requests, or that holds a
// person's words or state, must not outlive the account (the desktop setup's «결과 보기» carried the previous account's
// project id — ⓓ capture 6). View settings inside one project stay: the next account cannot open that project, and the
// same person signing in again keeps their board and docs settings (PO 03:13Z).
//
// When (PO 04:17Z · Yuna): a sign-out clears every account key; an account switch or add keeps the drafts (chat · field) so
// A → B → A does not lose what was being written — the rest (tab project · banners · recipients · recents …) still goes.
//
// browser-storage-keys.guard.test.ts keeps this list complete: every file that calls the storage API must be named here, and
// every key it spells must match an entry — a new key cannot slip in without a scope.

export type StorageArea = 'session' | 'local';
/** signout: this account · all · the sign-out error path · logoutUser — switch: an account switch · adding an account */
export type ClearMoment = 'signout' | 'switch';

interface StorageKeyBase {
  /** the key, or its fixed head when `prefix` */
  key: string;
  prefix?: true;
  area: StorageArea;
  /** the files (under apps/web/src) that use it */
  where: string[];
}

/** An account key is always cleared on a sign-out (Kadir · PO 05:02Z — `['switch']` alone would outlive a sign-out); a switch is optional. */
export type AccountClearMoments = readonly ['signout'] | readonly ['signout', 'switch'];

/** account: cleared at the moments in `on` (required · always with `signout`) · kept: stays with the device */
export type StorageKeyEntry =
  | (StorageKeyBase & { scope: 'account'; on: AccountClearMoments })
  | (StorageKeyBase & { scope: 'kept'; on?: never });

export const BROWSER_STORAGE_KEYS: readonly StorageKeyEntry[] = [
  // ── account: flows into the next account's screen or requests, or holds a person's words · state ──
  { key: 'sprintable_tab_project_id', area: 'session', scope: 'account', on: ['signout', 'switch'],
    where: ['app/dashboard/dashboard-shell.tsx', 'lib/project-context-client.ts', 'components/nav/org-hint-banner.tsx', 'hooks/use-unified-switcher.ts', 'components/desktop/desktop-setup.tsx'] },
  // story 4714: «this app launch has had its landing» (the phone app opens the chat list · the start screen · the home by what the server knows, once) — the web
  // view's own sessionStorage, gone with the launch; a sign-out or an account switch clears it so the next account gets its own landing
  { key: 'sprintable.phoneLanding', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['lib/phone-landing.ts'] },
  // story 4847: the chat list's «filter by project» — one of THIS account's project ids (or «none»); the next account has other projects, so a sign-out or a switch clears it (the list also drops a value that is not the person's)
  { key: 'sprintable.chats.projectFilter', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['components/chat/chat-list-view.tsx'] },
  // story 5161: the hire wizard's choices (role · scope · tool · the agent just made — NEVER its key) kept across the desktop app's round trip, so the person comes back to the same step; one tab, six hours at most, and the next account never sees it
  { key: 'sprintable.recruit.resume.5161', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['app/(authenticated)/organization/workforce/recruiter/recruit-resume.ts'] },
  // drafts are `…:u:<owner>:…` since story #4490 (owner-keyed: a switch keeps them, nobody else sees them); the head stays the
  // prefix so a sign-out also clears drafts written before then (no owner segment) — lib/tab-owner.ts adopts those
  { key: 'sprintable:field-draft:v1:', prefix: true, area: 'session', scope: 'account', on: ['signout'], where: ['hooks/use-field-draft.ts', 'lib/tab-owner.ts'] },
  // story 4715: the onboarding no longer has an organization-name field, so nothing writes this any more — kept so a draft written
  // before still goes on sign-out or switch (a session area: it is gone with the tab anyway; drop the entry once no such tab can be open)
  { key: 'sp_onboarding_org_draft:', prefix: true, area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['app/onboarding/onboarding-form.tsx'] },
  { key: 'sprintable_onboarding_session_id', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['app/onboarding/onboarding-telemetry.ts'] },
  // story 5036: «the project the first-run line (step ①) made» — the organization it belongs to and its id, carried from the onboarding to the Mac app's start screen and its progress end (a tab's own, an hour long).
  // It names one account's organization and project, so a sign-out or an account switch clears it: another account must never be seated in, or sent to the channel of, this one's project
  { key: 'sprintable:onboarding-line-project', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['lib/onboarding/line-project.ts'] },
  { key: 'sprintable_pending_toast', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['components/chat/cross-project-toast-provider.tsx'] },
  // dismissed banners carry no organization in the key — kept, they would hide the next account's banner
  { key: 'au-usage-warn-dismissed-band', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['ee/components/billing/au-usage-banner.tsx'] },
  { key: 'storage-capacity-toast-shown', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['components/storage/storage-capacity-toast-provider.tsx'] },
  { key: 'storage-capacity-warn-dismissed', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['components/storage/storage-capacity-banner.tsx'] },
  // story 4906: «the note above the composer (the home line was moved to this room, not sent) is done» — per room + the hand-over's own id (never the words); a sign-out or a switch clears it with the rest
  { key: 'sprintable:compose-note-done:', prefix: true, area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['components/chat/chat-view.tsx'] },
  // story 5150: which long report messages this tab has opened (message ids only, never the words; newest 200) so a re-drawn card stays open — a sign-out or a switch clears it with the rest
  { key: 'sprintable:report-opened', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['components/chat/report-message-summary.tsx'] },
  { key: 'sprintable:chat-draft:', prefix: true, area: 'local', scope: 'account', on: ['signout'], where: ['components/chat/chat-input.tsx', 'lib/tab-owner.ts'] },
  { key: 'steer-recipients:', prefix: true, area: 'local', scope: 'account', on: ['signout', 'switch'], where: ['app/(authenticated)/[ws]/[proj]/goals/steer-dispatch-modal.tsx'] },
  { key: 'docs:recents:', prefix: true, area: 'local', scope: 'account', on: ['signout', 'switch'], where: ['components/docs/use-recent-docs.ts'] },
  // story 4763 AC7: the time the mailed link's tab last said «verified» (the first tab's gate reads the account again when it changes) — nothing but a time, cleared with the account like the others
  { key: 'sprintable-email-verified', area: 'local', scope: 'account', on: ['signout', 'switch'], where: ['lib/auth/email-verified-signal.ts'] },
  { key: 'sprintable_activation_checklist_complete', prefix: true, area: 'local', scope: 'account', on: ['signout', 'switch'], where: ['hooks/use-activation-status.ts'] },
  // story 4780: «this browser showed the person an OPEN checklist for the organization» — the finish line is shown once after that; account-scoped (the next account must not inherit it)
  { key: 'sprintable_activation_seen_open', prefix: true, area: 'local', scope: 'account', on: ['signout', 'switch'], where: ['components/dashboard/activation-checklist-banner.tsx'] },
  { key: 'sprintable:intent-suggestion:dismissed', prefix: true, area: 'local', scope: 'account', on: ['signout', 'switch'], where: ['lib/intent-suggestion-dismissal.ts'] },
  // the desktop setup in progress in this tab (30 min) — a document opened after a switch would report the previous account's setup
  { key: 'sprintable_desktop_setup_active', area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['lib/desktop-setup.ts'] },
  // story 4784: the name and role the person typed for the agent the first-setup card makes — kept across the Mac folder window's page reload, per setup; it is the account's words (a next account must not inherit it)
  { key: 'sprintable.desktopSetupQuick.typed.v1:', prefix: true, area: 'session', scope: 'account', on: ['signout', 'switch'], where: ['lib/desktop-setup-quick.ts'] },
  { key: 'sprintable:reference-candidates:rejected', prefix: true, area: 'local', scope: 'account', on: ['signout', 'switch'], where: ['lib/reference-candidates.ts'] },

  // ── kept: view settings inside one project · device layout · per-person keys · in-flight payment (its own card, 4488) ──
  // story 4973: which tool (Claude Code · Codex …) was last chosen on THIS computer in the app's one-screen recruit — a fact about the computer's installed tools (a slug, no person's words or ids), so it stays with the device
  { key: 'sprintable.recruiter.lastRuntime', area: 'local', scope: 'kept', where: ['app/(authenticated)/organization/workforce/recruiter/recruiter-client.tsx'] },
  { key: 'board_axis_mode_', prefix: true, area: 'local', scope: 'kept', where: ['components/kanban/kanban-board.tsx'] },
  { key: 'done_collapsed_', prefix: true, area: 'local', scope: 'kept', where: ['components/kanban/kanban-board.tsx'] },
  { key: 'wip_limit_', prefix: true, area: 'local', scope: 'kept', where: ['components/kanban/kanban-board.tsx'] },
  { key: 'epic_swimlane_axis_mode_', prefix: true, area: 'local', scope: 'kept', where: ['components/epics/epic-swimlane-board.tsx'] },
  // story #4888: the 목표 screen's «보기: 목록 | 스윔레인» choice, per project — a view setting like the swimlane's axis mode above (kept with the device)
  { key: 'goals-view:', prefix: true, area: 'local', scope: 'kept', where: ['app/(authenticated)/[ws]/[proj]/goals/goals-client.tsx'] },
  { key: 'docs-sort-mode:', prefix: true, area: 'local', scope: 'kept', where: ['app/(authenticated)/[ws]/[proj]/docs/docs-client-layout.tsx'] },
  { key: 'docs-view-mode:', prefix: true, area: 'local', scope: 'kept', where: ['app/(authenticated)/[ws]/[proj]/docs/docs-client-layout.tsx'] },
  { key: 'docs-sidebar-collapsed', area: 'local', scope: 'kept', where: ['app/(authenticated)/[ws]/[proj]/docs/docs-client-layout.tsx'] },
  { key: 'docs:tree:expanded:', prefix: true, area: 'local', scope: 'kept', where: ['components/docs/use-tree-expanded.ts'] },
  { key: 'docs:policy-sprints-panel:', prefix: true, area: 'local', scope: 'kept', where: ['components/docs/policy-doc-browser.tsx', 'components/ui/contextual-panel-layout.tsx'] },
  { key: 'team-presence', area: 'local', scope: 'kept', where: ['app/dashboard/dashboard-shell.tsx', 'components/ui/contextual-panel-layout.tsx'] },
  { key: 'storage-detail', area: 'local', scope: 'kept', where: ['components/storage/storage-view.tsx', 'components/ui/contextual-panel-layout.tsx'] },
  { key: 'sidebar_width', area: 'local', scope: 'kept', where: ['components/ui/sidebar.tsx'] },
  { key: 'sidebar_group_collapsed', area: 'local', scope: 'kept', where: ['components/nav/app-sidebar.tsx'] },
  { key: 'sprintable-flow-canvas-lane-count', area: 'local', scope: 'kept', where: ['components/flow/flow-canvas-resize-pane.tsx'] },
  { key: 'sprintable:refresh_interval_ms', area: 'local', scope: 'kept', where: ['contexts/refresh-context.tsx'] },
  { key: 'sp_reopen_once_url', area: 'session', scope: 'kept', where: ['lib/hard-reload.ts'] },
  { key: 'sprintable.releaseNotes.seen.', prefix: true, area: 'local', scope: 'kept', where: ['components/release-notes/release-notes-gate.tsx'] },
  { key: 'sprintable.billing.paymentAttempt', prefix: true, area: 'local', scope: 'kept', where: ['ee/components/billing/payment-attempt.ts'] },
  // story #4490 — who these values belong to (one per store) and the one-shot «the next owner change is an intended switch» mark
  { key: 'sprintable_tab_owner', area: 'local', scope: 'kept', where: ['lib/tab-owner.ts'] },
  { key: 'sprintable_tab_owner', area: 'session', scope: 'kept', where: ['lib/tab-owner.ts'] },
  { key: 'sprintable_owner_handoff', area: 'local', scope: 'kept', where: ['lib/tab-owner.ts'] },
];

function matches(entry: StorageKeyEntry, key: string): boolean {
  return entry.prefix ? key.startsWith(entry.key) : key === entry.key;
}

/** The account's keys this browser holds now that `moment` clears, from both stores (or only `areas`). Kept keys (and anything
 * unknown) stay. */
export function clearAccountScopedStorage(moment: ClearMoment, areas: readonly StorageArea[] = ['session', 'local']): void {
  if (typeof window === 'undefined') return;
  for (const area of areas) {
    let store: Storage;
    try {
      store = area === 'session' ? window.sessionStorage : window.localStorage;
    } catch {
      continue; // storage blocked (a private window): nothing was kept there
    }
    const entries = BROWSER_STORAGE_KEYS.filter((e) => e.area === area && e.scope === 'account' && (e.on as readonly ClearMoment[]).includes(moment));
    const doomed: string[] = [];
    try {
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (k !== null && entries.some((e) => matches(e, k))) doomed.push(k);
      }
    } catch {
      continue; // a store that cannot be listed must never stop the sign-out that called this
    }
    for (const k of doomed) {
      try { store.removeItem(k); } catch { /* best effort */ }
    }
  }
}
