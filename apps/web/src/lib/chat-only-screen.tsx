'use client';

import { createContext, useContext } from 'react';
import type { Saver } from '@/paired-chat/attachment-pieces-contract';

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
 * `GET /api/stories/{id}` · `GET /api/docs/preview?q=`, and the reading pane's `GET /api/docs?project_id=&slug=` (for the bound project, or any project a whole-organization pairing's person may read — see `docReadableHere`). Any other kind (epic · task · sprint · artifact ·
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

/** the spelling the gateway's judge takes for a project id it did not bind (lower-case canonical UUID — anything else is refused, and a refusal holds every request of the screen for 5 seconds) */
const CANONICAL_PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * may the body of a document be asked for here? The pairing is bound either to ONE project (the owner chose it: `GET /api/docs` carries only that very `project_id`, any other is refused by the gateway and
 * one refusal holds every request of the screen for 5 seconds — so another project's document is never asked for) or to the WHOLE organization (`null`: the gateway carries any canonical project id, and the SERVER
 * judges the person's own access to it — a project they cannot read answers 404 «no document», which ends at that card and holds nothing). The id is checked for its spelling first so that the one thing the
 * gateway would refuse is never sent.
 */
export function isCanonicalProjectId(id: string): boolean {
  return CANONICAL_PROJECT_ID.test(id);
}

export function docReadableHere(docProjectId: string, pairedProjectId: string | null | undefined): boolean {
  if (pairedProjectId === null) return CANONICAL_PROJECT_ID.test(docProjectId);
  return typeof pairedProjectId === 'string' && pairedProjectId === docProjectId;
}

/**
 * story 5228 — the documents screen of this window reads a document in its own pane; a chip of a DOCUMENT inside a document's body opens that pane too (not a window over it). Only that screen provides it: anywhere else the
 * value is `null` and a chip does what it did.
 */
type DocOpener = (docIdOrSlug: string, title: string | null) => void;
const ChatOnlyDocOpenContext = createContext<DocOpener | null>(null);
export const ChatOnlyDocOpenProvider = ChatOnlyDocOpenContext.Provider;
export function useChatOnlyDocOpen(): DocOpener | null {
  return useContext(ChatOnlyDocOpenContext);
}

/** story 5232 C — the app's saver of received files (null: this screen's app cannot save one — the file keeps its line «on the main computer») */
const FileSaverContext = createContext<Saver | null>(null);

export function FileSaverProvider({ saver, children }: { saver: Saver | null; children: React.ReactNode }) {
  return <FileSaverContext.Provider value={saver}>{children}</FileSaverContext.Provider>;
}

export function useFileSaver(): Saver | null {
  return useContext(FileSaverContext);
}

/** is this the chat-only screen of a second computer? */
export function useChatOnlyScreen(): boolean {
  return useContext(ChatOnlyScreenContext);
}

/**
 * story 5227 — is this page inside the phone app? Its web view puts one port on the page before any script runs (`PairedRoad`, moonklabs/sprintable-mobile › modules/paired-chat-view). There the message box waits for a tap
 * before the keyboard comes up, and no file is sent unless the app also carries bytes (`phoneCarriesBytes`, story 5233). No browser and no Mac has the port.
 */
export function insidePhoneApp(): boolean {
  return typeof window !== 'undefined' && 'PairedRoad' in window;
}

/**
 * story 5233 — can the phone app carry the bytes of a file over its port? The app (not the page) puts `PairedRoadCarries = { bytes: true }` on the page, frozen, the same way as `PairedRoad`: a phone app that does not know files has no such mark,
 * and its page keeps no send button. Only this exact mark counts — an object that merely exists, or a truthy word, is not it.
 */
export function phoneCarriesBytes(): boolean {
  if (typeof window === 'undefined') return false;
  const mark = (window as { PairedRoadCarries?: { bytes?: unknown } }).PairedRoadCarries;
  return typeof mark === 'object' && mark !== null && mark.bytes === true;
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
