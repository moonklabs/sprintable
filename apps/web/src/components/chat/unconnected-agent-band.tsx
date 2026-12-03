import Link from 'next/link';
import { UserX } from 'lucide-react';

/**
 * The chat room's «an agent here is not connected» band: one line of words and the link to that agent's connection settings. Its own file so the link can be rendered and measured on its own (the chat view is too heavy to mount for one class) —
 * story 5048 T0 AC4: on touch the link is a press of at least 44 (a phone read it 80 x 23, 3 of 9 points); a mouse sees the same small link as before.
 */
export function UnconnectedAgentBand({ text, href, linkLabel }: { text: string; href: string; linkLabel: string }) {
  return (
    <div className="flex flex-shrink-0 items-center gap-2 border-b border-warning-border bg-warning-tint px-3 py-2 text-xs text-foreground" data-testid="unconnected-agent-band">
      <UserX className="size-ds-icon-sm flex-shrink-0" />
      <span className="flex-1">{text}</span>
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
