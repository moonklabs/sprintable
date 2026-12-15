import type { ReactNode } from 'react';
import Link from 'next/link';
import { UserX } from 'lucide-react';

/**
 * The chat room's «an agent here is not connected» band: one line of words and the link to that agent's connection settings. Its own file so the link can be rendered and measured on its own (the chat view is too heavy t
 * story 5048 T0 AC4: on touch the link is a press of at least 44 (a phone read it 80 x 23, 3 of 9 points); a mouse sees the same small link as before.
 * story 5212: inside the Mac app the band can carry a second line (`hint` — what the app's own box said and where to go when it was missed) and an `action` ([이 컴퓨터에서 켜기]); both are absent in a browser and the band is what it was.
 */
export function UnconnectedAgentBand({ text, href, linkLabel, hint, action }: { text: string; href: string; linkLabel: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-shrink-0 items-center gap-2 border-b border-warning-border bg-warning-tint px-3 py-2 text-xs text-foreground" data-testid="unconnected-agent-band">
      <UserX className="size-ds-icon-sm flex-shrink-0" />
      <span className="flex-1">
        {text}
        {hint ? <span className="mt-0.5 block text-muted-foreground">{hint}</span> : null}
      </span>
      {action}
      <Link
        href={href}
        className="flex items-center gap-1 rounded px-1.5 py-1 font-medium hover:bg-warning-border/40 touch:min-h-ds-touch touch:min-w-ds-touch touch:justify-center"
        data-testid="unconnected-agent-band-link"
      >
        {linkLabel}
      </Link>
    </div>
  );
}
