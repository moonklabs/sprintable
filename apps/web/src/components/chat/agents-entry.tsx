'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Icon } from '@/components/ds/icon';
import { activeAgentCount, wantsHireWindow, withHireParam } from '@/lib/agents-window-rules';
import { clearRecruitResume } from '@/app/(authenticated)/organization/workforce/recruiter/recruit-resume';
import { AgentsWindow } from './agents-window';
import { useOrgAgentCount, useOrgAgents } from './use-org-agents';

/**
 * story 5161 — the «에이전트 N» button on the chat list's head (the person's own choice of place: the head button, not the «⋯» menu · not the list's end) and the window it opens.
 * `?hire=1` in the address opens the window on «새로 들이기» (the way back from the desktop app, AC4); closing it takes the mark off the address.
 */
export function AgentsEntry() {
  const t = useTranslations('chats.agentsWindow');
  const router = useRouter();
  const hireWanted = wantsHireWindow(useSearchParams());
  const [open, setOpen] = useState(hireWanted);
  // the list is read when the window opens; until then the number comes from the server's count (same rule — agents-window-rules.ts)
  const { agents, state, refresh } = useOrgAgents(open);
  const count = useOrgAgentCount();
  const [resume, setResume] = useState(hireWanted); // the window was opened by the way back, not by a press; once closed, the next press opens the list

  const close = () => {
    setOpen(false);
    setResume(false);
    clearRecruitResume(); // a closed window ends the hire it held: nothing is left to come back to
    if (typeof window !== 'undefined' && wantsHireWindow(window.location.search)) {
      router.replace(`${window.location.pathname}${withHireParam(window.location.search, false)}`);
    }
  };

  // the head is a container: below ~19rem of room (the 248 / 270 list) the word steps aside and the button reads «icon + number» (the word stays for a screen reader)
  // once the window has read the list, the number is the list's own (a hire or a switch-off in the window shows at once)
  const n = state === 'ready' ? activeAgentCount(agents) : count.state === 'ready' ? count.active : null;
  const label = n !== null ? <><span className="@max-[19rem]:sr-only">{t('buttonWord')} </span>{n}</> : t('title');
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} iconStart={<Icon name="smart_toy" size="md" />} data-testid="chat-list-agents">
        {label}
      </Button>
      {open ? <AgentsWindow open onClose={close} agents={agents} state={state} onRefresh={refresh} resume={resume} onNavigate={(href) => { const u = new URL(href, window.location.href); router.push(`${u.pathname}${u.search}${u.hash}`); }} /> : null}
    </>
  );
}
