// story 5060 — the found line's short piece, cut into «plain» and «the asked word» parts so the screen can mark the word.
// The server compares the way ILIKE does (partial · case-insensitive), so the screen finds EVERY match inside the piece by the word itself — no offsets travel
// (a character offset means different things in Python and in a browser for letters outside the basic plane).

export interface HighlightPart {
  text: string;
  hit: boolean;
}

function escapeRegExp(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `text` as parts, in order; the parts put together are exactly `text`. An empty word marks nothing. */
export function highlightParts(text: string, word: string): HighlightPart[] {
  const w = word.trim();
  if (!text) return [];
  if (!w) return [{ text, hit: false }];
  const parts: HighlightPart[] = [];
  const re = new RegExp(escapeRegExp(w), 'giu');
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0].length === 0) { re.lastIndex += 1; continue; }
    if (m.index > last) parts.push({ text: text.slice(last, m.index), hit: false });
    parts.push({ text: m[0], hit: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), hit: false });
  return parts.length ? parts : [{ text, hit: false }];
}
