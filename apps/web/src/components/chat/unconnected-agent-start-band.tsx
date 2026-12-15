'use client';
// [SID:5212] the room's «not connected» band for ONE agent, with the way to start it on this computer when the page runs inside the Mac app. A browser (no bridge) gets the plain band — the live read and
// the offer's rule live in components/desktop/start-on-this-computer.tsx; this only places them.
import { useSyncExternalStore } from 'react';
import { StartOnThisComputerButton, StartOnThisComputerHint, useStartOffer } from '@/components/desktop/start-on-this-computer';
import { desktopApp, subscribeDesktopApp, type SprintableDesktop } from '@/lib/desktop-app';
import { UnconnectedAgentBand } from './unconnected-agent-band';

interface Props { text: string; href: string; linkLabel: string; agentId: string; agentName: string | null }

/** inside the app: the live read is made and the offer decided; outside: the plain band, and no read at all */
function BandInApp({ text, href, linkLabel, agentId, agentName }: Props) {
  const bridge = useStartOffer(agentId, true);
  return (
    <UnconnectedAgentBand
      text={text} href={href} linkLabel={linkLabel}
      hint={bridge ? <StartOnThisComputerHint /> : undefined}
      action={bridge ? <StartOnThisComputerButton bridge={bridge} agentId={agentId} agentName={agentName} /> : undefined}
    />
  );
}

export function UnconnectedAgentStartBand(p: Props) {
  const inApp = useSyncExternalStore<SprintableDesktop | undefined>(subscribeDesktopApp, desktopApp, () => undefined);
  if (!inApp) return <UnconnectedAgentBand text={p.text} href={p.href} linkLabel={p.linkLabel} />;
  return <BandInApp {...p} />;
}
