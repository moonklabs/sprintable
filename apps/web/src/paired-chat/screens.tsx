'use client';

import type { ReactNode } from 'react';
import ChatsLayout from '@/app/(authenticated)/chats/layout';
import ChatsPage from '@/app/(authenticated)/chats/page';
import ConversationPage from '@/app/(authenticated)/chats/[conversation_id]/page';
import { TopBar } from '@/components/nav/top-bar';
import { PairedAgents } from './agents-screen';
import { PairedDocs } from './docs-screen';
import { PairedStories } from './stories-screen';
import type { PairedMe } from './app';

// [SID:5229] The screens of a paired window — ONE list. The bottom bar (screen-bar.tsx) and the panels (app.tsx) both read it, so a screen is added in ONE place: one row here (+ its label in
// the catalog item of the web sidebar it stands for: its name, icon and place follow from it — screen-meta.ts). A screen that is not here has no cell: a cell for a screen that is not built would be a false menu. The bar is drawn only when there are two or more rows.

export interface ScreenContext { me: PairedMe; /** inside one room of the chats (the room has the whole screen on a phone) */ room: boolean }

export interface PairedScreen {
  /** stable id (the panel's value) */
  id: string;
  /** [SID:5228] the id of the item of the web sidebar's catalog (lib/nav-config.ts) this screen is: the name (messages `nav.*`), the icon and the place (lib/nav-placement.json) are THAT item's — screen-meta.ts */
  nav: string;
  /** stays mounted while another screen is in front (the chats keep their open room · their scroll · their draft) */
  keepMounted?: boolean;
  render: (ctx: ScreenContext) => ReactNode;
}

export const PAIRED_SCREENS: readonly PairedScreen[] = [
  {
    id: 'chats', nav: 'chats', keepMounted: true,
    render: ({ room }) => (
      <>
        {/* (the list has its own head; the bar above it would be an empty strip — only a room has buttons to put in it) */}
        {room ? <TopBar /> : null}
        <ChatsLayout>{room ? <ConversationPage /> : <ChatsPage />}</ChatsLayout>
      </>
    ),
  },
  { id: 'docs', nav: 'docs', render: ({ me }) => <PairedDocs projectId={me.project_id} projectName={me.project_name} /> },
  { id: 'stories', nav: 'board', render: ({ me }) => <PairedStories projectId={me.project_id} projectName={me.project_name} /> },
  // story 5228 (AC2): the agents of the pairing, read only (a list · one agent) — what they are called and whether they are connected; their settings and keys stay on the main computer
  { id: 'agents', nav: 'org-workforce', render: () => <PairedAgents /> },
];
