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
