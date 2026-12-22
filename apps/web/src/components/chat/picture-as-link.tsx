'use client';

import { createContext, useContext } from 'react';
import { classifyChatHref } from './chat-link-rules';

/** what is drawn here is inside a link already (a link in a link is not allowed) */
export const InsideLink = createContext(false);

/**
 * story 5215 — a picture that lies outside, on the second computer's page: its window asks nothing outside, so the picture would be a broken one. Its description is a link (a press opens it in the browser);
 * inside a link already, or with an address that is not one, it is the description alone.
 */
export function PictureAsLink({ src, alt, className = '' }: { src?: string; alt?: string; className?: string }) {
  const inside = useContext(InsideLink);
  const words = alt?.trim() || src || '';
  if (inside || classifyChatHref(src) !== 'web') return <span className={className}>{words}</span>;
  // native-press-allow: a link inside the text of a message, as every other link written there (chat-bubble.tsx)
  return <a href={src} target="_blank" rel="noopener noreferrer" draggable={false} className={`underline underline-offset-2 ${className}`}>{words}</a>;
}
