'use client';

import { createContext, useContext } from 'react';

/**
 * story 5215 — the chat pages drawn on a SECOND computer (or a phone) of the same person, with no web server behind them: the page's requests go through the main computer's gateway, which carries only
 * the rows of `contracts/wp-gateway-allow-v1.json`. A button whose request is not a row would do nothing there, so the shared chat components ask this ONE value and leave such a button (and a read
 * that would only be refused) out. The web app never provides it: the default is «no», and nothing changes there.
 */
const ChatOnlyScreenContext = createContext(false);

export function ChatOnlyScreenProvider({ children }: { children: React.ReactNode }) {
  return <ChatOnlyScreenContext.Provider value={true}>{children}</ChatOnlyScreenContext.Provider>;
}

/**
 * story 5228 (AC 5) — the cards of a message that this screen CAN draw and open: a story's and a document's. Each is read through rows the gateway carries (contracts/wp-gateway-allow-v1.json): the card's own line
 * `GET /api/stories/{id}` · `GET /api/docs/preview?q=`, and the reading pane's `GET /api/docs?project_id=&slug=` (only for the bound project — see `docReadableHere`). Any other kind (epic · task · sprint · artifact ·
 * hypothesis · evidence · kanban · …) has no row, so it keeps the one quiet «on the main computer» line. A kind is added here only together with its rows (test/paired-chat: every listed kind's reads are carried).
 */
export const CHAT_ONLY_CARD_KINDS = ['story', 'doc'] as const;
export function chatOnlyCardReadable(kind: string): boolean {
  return (CHAT_ONLY_CARD_KINDS as readonly string[]).includes(kind);
}

/** the project this second computer / phone is paired with (`null` = the whole organization); `undefined` = not a chat-only screen (the web app never provides it) */
const ChatOnlyProjectContext = createContext<string | null | undefined>(undefined);

export function ChatOnlyProjectProvider({ projectId, children }: { projectId: string | null; children: React.ReactNode }) {
  return <ChatOnlyProjectContext.Provider value={projectId}>{children}</ChatOnlyProjectContext.Provider>;
}

export function useChatOnlyProject(): string | null | undefined {
  return useContext(ChatOnlyProjectContext);
}

/**
 * may a document be read here? The gateway carries the document body only for the project the pairing is bound to (`GET /api/docs` needs `project_id` equal to it) and answers any other 403 — and one refusal
 * holds every request of the screen for 5 seconds. So a document of another project (or any document when the pairing has no project) is never asked for: the reading pane says «on the main computer» instead.
 */
export function docReadableHere(docProjectId: string, pairedProjectId: string | null | undefined): boolean {
  return typeof pairedProjectId === 'string' && pairedProjectId === docProjectId;
}

/** is this the chat-only screen of a second computer? */
export function useChatOnlyScreen(): boolean {
  return useContext(ChatOnlyScreenContext);
}

/**
 * story 5227 — is this page inside the phone app? Its web view puts one port on the page before any script runs (`PairedRoad`, moonklabs/sprintable-mobile › modules/paired-chat-view). There the message box waits for a tap
 * before the keyboard comes up, and no picture is sent (the phone's screen does not carry one yet). No browser and no Mac has the port.
 */
export function insidePhoneApp(): boolean {
  return typeof window !== 'undefined' && 'PairedRoad' in window;
}

/** what the person asked for that this screen does not have: another screen of the app · sending a file */
export type ElsewhereAsk = 'screen' | 'file';
const ELSEWHERE_EVENT = 'chat-only:elsewhere';

/** say «that is on the main computer» — a press that leads out of the chat pages always gets an answer, never silence */
export function sayElsewhere(what: ElsewhereAsk): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<ElsewhereAsk>(ELSEWHERE_EVENT, { detail: what }));
}

export function onElsewhere(hear: (what: ElsewhereAsk) => void): () => void {
  const on = (e: Event) => hear((e as CustomEvent<ElsewhereAsk>).detail);
  window.addEventListener(ELSEWHERE_EVENT, on);
  return () => window.removeEventListener(ELSEWHERE_EVENT, on);
}
