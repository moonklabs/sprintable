'use client';

import type { ComponentType, ReactNode } from 'react';
import { FileText, MessageSquare } from 'lucide-react';
import ChatsLayout from '@/app/(authenticated)/chats/layout';
import ChatsPage from '@/app/(authenticated)/chats/page';
import ConversationPage from '@/app/(authenticated)/chats/[conversation_id]/page';
import { TopBar } from '@/components/nav/top-bar';
import { PairedDocs } from './docs-screen';
import type { PairedMe } from './app';

// [SID:5229] The screens of a paired window — ONE list. The bottom bar (screen-bar.tsx) and the panels (app.tsx) both read it, so a screen is added in ONE place: one row here (+ its label in
// messages `chats.*`). A screen that is not here has no cell: a cell for a screen that is not built would be a false menu. The bar is drawn only when there are two or more rows.

export interface ScreenContext { me: PairedMe; /** inside one room of the chats (the room has the whole screen on a phone) */ room: boolean }

export interface PairedScreen {
  /** stable id (the panel's value) */
  id: string;
  /** the label's key in messages `chats` */
  labelKey: string;
  Icon: ComponentType<{ className?: string }>;
  /** stays mounted while another screen is in front (the chats keep their open room · their scroll · their draft) */
  keepMounted?: boolean;
  render: (ctx: ScreenContext) => ReactNode;
}

export const PAIRED_SCREENS: readonly PairedScreen[] = [
  {
    id: 'chats', labelKey: 'chatOnlyTabChats', Icon: MessageSquare, keepMounted: true,
    render: ({ room }) => (
      <>
        <div className={room ? 'contents' : 'hidden lg:contents'}><TopBar /></div>
        <ChatsLayout>{room ? <ConversationPage /> : <ChatsPage />}</ChatsLayout>
      </>
    ),
  },
  { id: 'docs', labelKey: 'chatOnlyTabDocs', Icon: FileText, render: ({ me }) => <PairedDocs projectId={me.project_id} projectName={me.project_name} /> },
];
