// story 5147 — the text a person gets when they select part of a chat message and copy it.
//
// The browser's own copy of a rendered markdown message loses what the markdown turned into CSS: a list's bullet and a numbered list's number are `::marker` (not text), so a selected
// «- 일시 …» line pasted as «일시 …»; a paragraph break is a blank line, so a title line and the list under it came out two lines apart; a triple-click ends with a stray newline. Measured in
// Chromium (the web app, and the Mac app's web pane which is the same engine) against the same markdown pipeline as chat-bubble.tsx: 5 of 7 selections came out different from what the
// message says (apps/web/e2e/… measure-browser-copy, 12-07).
//
// This walks the ORIGINAL DOM inside the selection (not a clone: a clone loses where a list item stood in its list) and writes back the markers a person reads: «- » for a bullet,
// «N. » for a numbered item (counted from the list's own `start`), «> » for a quote, a tab between table cells. It leaves out what is not the message's words (the name · time ·
// reply-count line `data-chat-meta`, buttons, icons). Pure DOM — no React, no layout.
// what is not the message's words: the name · time · «⋯» line, the card's labels and buttons (data-copy-ui — a message's own controls say so), icons, and anything the page does not draw. NOT `button` / `role="button"` as such: an inline
// code span and an entity chip are pressable AND are words of the message.
const SKIP = 'svg,script,style,[hidden],.sr-only,[aria-hidden="true"],[data-chat-meta],[data-copy-ui]';
const PRE = 'pre,.whitespace-pre-wrap,.whitespace-pre-line,.whitespace-pre';
const HEADING = /^H[1-6]$/;

type Kind = 'inline' | 'block' | 'list' | 'pre';
interface Seg { kind: Kind; text: string }

/** not drawn: `hidden`, or display:none by an inline style / the sheet */
const notDrawn = (el: Element): boolean => {
  if ((el as HTMLElement).style?.display === 'none') return true;
  try { return getComputedStyle(el).display === 'none'; } catch { return false; }
};
const skipped = (el: Element): boolean => el.matches(SKIP) || notDrawn(el);

const isPre = (el: Element | null): boolean => {
  if (!el) return false;
  if (el.closest(PRE)) return true;
  try { return /^pre/.test(getComputedStyle(el).whiteSpace); } catch { return false; }
};

const isBlock = (el: Element): boolean => {
  const t = el.tagName;
  return t === 'P' || t === 'DIV' || t === 'UL' || t === 'OL' || t === 'LI' || t === 'BLOCKQUOTE' || t === 'PRE' || HEADING.test(t) || t === 'TABLE' || t === 'THEAD' || t === 'TBODY' || t === 'TR' || t === 'HR' || t === 'SECTION' || t === 'ARTICLE';
};

/** the selected part of a text node (a boundary node is cut at the range's offset) */
function sliceOf(t: Text, range: Range): string {
  if (!range.intersectsNode(t)) return '';
  const from = t === range.startContainer ? range.startOffset : 0;
  const to = t === range.endContainer ? range.endOffset : t.data.length;
  return t.data.slice(from, to);
}

/** inline text of an element inside the range, breaks kept, whitespace collapsed the way the page shows it (except where the page keeps it) */
function inlineText(el: Element, range: Range): string {
  let out = '';
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) { out += collapse(sliceOf(n as Text, range), el); continue; }
    if (n.nodeType !== 1) continue;
    const c = n as Element;
    if (!range.intersectsNode(c) || skipped(c)) continue;
    out += c.tagName === 'BR' ? '\n' : inlineText(c, range);
  }
  return out;
}

function collapse(s: string, parent: Element): string {
  return isPre(parent) ? s : s.replace(/\s+/g, ' ');
}

/** the lines after the first are indented under a marker */
const indentRest = (text: string, pad: string): string => text.split('\n').map((l, i) => (i === 0 || l === '' ? l : pad + l)).join('\n');

/** does the selection start at or before the beginning of this item's words? (then the marker was selected with them) */
function startsAtBeginning(li: Element, range: Range): boolean {
  if (range.comparePoint(li, 0) >= 0) return true; // the item begins inside the selection
  try {
    const before = document.createRange();
    before.setStart(li, 0);
    before.setEnd(range.startContainer, range.startOffset);
    return joinSegs(childSegs(li, before)) === ''; // (words only: a hidden prefix or a label is not something the marker waits behind)
  } catch { return false; }
}

function listSegs(list: Element, range: Range): Seg[] {
  const ordered = list.tagName === 'OL';
  const startAttr = Number.parseInt(list.getAttribute('start') ?? '1', 10);
  const start = ordered ? (Number.isNaN(startAttr) ? 1 : startAttr) : 0;
  const items = Array.from(list.children).filter((c) => c.tagName === 'LI');
  const lines: string[] = [];
  items.forEach((li, i) => {
    if (!range.intersectsNode(li) || skipped(li)) return;
    const body = joinSegs(childSegs(li, range));
    if (body === '') return;
    const marker = ordered ? `${start + i}. ` : '- ';
    lines.push(startsAtBeginning(li, range) ? marker + indentRest(body, ' '.repeat(marker.length)) : body);
  });
  return lines.length ? [{ kind: 'list', text: lines.join('\n') }] : [];
}

/** the selected part of a code block, line breaks and spaces as they are */
function preText(el: Element, range: Range): string {
  let out = '';
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) out += sliceOf(n as Text, range);
    else if (n.nodeType === 1 && range.intersectsNode(n) && !skipped(n as Element)) out += preText(n as Element, range);
  }
  return out;
}

function blockSegs(el: Element, range: Range): Seg[] {
  const t = el.tagName;
  if (t === 'UL' || t === 'OL') return listSegs(el, range);
  if (t === 'HR') return [];
  if (t === 'PRE') { const s = preText(el, range); return s ? [{ kind: 'pre', text: s.replace(/\n$/, '') }] : []; }
  if (t === 'BLOCKQUOTE') { const s = joinSegs(childSegs(el, range)); return s ? [{ kind: 'block', text: s.split('\n').map((l) => `> ${l}`).join('\n') }] : []; }
  if (t === 'TR') {
    const cells = Array.from(el.children).filter((c) => (c.tagName === 'TD' || c.tagName === 'TH') && range.intersectsNode(c) && !skipped(c)).map((c) => joinSegs(childSegs(c, range)));
    return cells.length ? [{ kind: 'list', text: cells.join('\t') }] : [];
  }
  const inner = childSegs(el, range);
  if (t === 'P' || HEADING.test(t) || t === 'DIV') return inner.length ? [{ kind: inner.some((s) => s.kind === 'list') ? 'list' : 'block', text: joinSegs(inner) }] : [];
  return inner;
}

/** the children of a container as segments: a run of inline content is one segment, each block child gives its own */
function childSegs(el: Element, range: Range): Seg[] {
  const kids = Array.from(el.childNodes);
  const hasBlock = kids.some((n) => n.nodeType === 1 && isBlock(n as Element));
  const segs: Seg[] = [];
  let run = '';
  const flush = () => {
    const text = isPre(el) ? run : run.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/^ +| +$/g, '');
    if (text.trim() !== '' || (isPre(el) && text !== '')) segs.push({ kind: 'inline', text });
    run = '';
  };
  for (const n of kids) {
    if (n.nodeType === 3) {
      const s = sliceOf(n as Text, range);
      if (hasBlock && s.trim() === '') continue; // the newline between two blocks is not a word
      run += collapse(s, el);
    } else if (n.nodeType === 1) {
      const c = n as Element;
      if (!range.intersectsNode(c) || skipped(c)) continue;
      if (c.tagName === 'BR') run += '\n';
      else if (isBlock(c)) { flush(); segs.push(...blockSegs(c, range)); }
      else run += inlineText(c, range);
    }
  }
  flush();
  return segs;
}

function joinSegs(segs: Seg[]): string {
  let out = '';
  segs.forEach((s, i) => {
    if (i === 0) { out = s.text; return; }
    const prev = segs[i - 1]!;
    // two paragraphs (a blank line in the message) stay two; a list sits directly under its lead-in line and directly above the next one
    out += (prev.kind === 'list' || s.kind === 'list' || prev.kind === 'inline' || s.kind === 'inline' ? '\n' : '\n\n') + s.text;
  });
  return out;
}

/** the words of the selected range of a message, as a person reads them (markers written back, what is not the message's words left out) — «» when the range holds none */
export function selectionCopyText(range: Range, root: Element): string {
  const common = range.commonAncestorContainer;
  const from = common.nodeType === 1 ? (common as Element) : common.parentElement;
  const top = from && root.contains(from) ? from : root;
  // a selection wholly inside the name · time line, a card label or a message's own control holds no words of the message
  const inside = top.closest(SKIP);
  if (inside && inside !== root && root.contains(inside)) return '';
  // a range inside ONE text (or one inline run) has no block around it: walk from the nearest block
  let box: Element = top;
  while (box !== root && !isBlock(box)) box = box.parentElement ?? root;
  // a selection inside one item belongs to its LIST (the marker is the list's to write); a quote · code block · table row writes its own frame
  if (box !== root && box.tagName === 'LI' && box.parentElement && box.parentElement !== root) box = box.parentElement;
  const framed = box !== root && /^(UL|OL|BLOCKQUOTE|PRE|TR)$/.test(box.tagName);
  const text = joinSegs(framed ? blockSegs(box, range) : childSegs(box, range));
  return text.replace(/^\n+|\n+$/g, '');
}

// story 5150 (PO 12-07) — the same selection as the `text/html` a rich-text paste target (Notion · Google Docs · a mail editor) reads. The page takes over the copy event for story 5147's plain words, which also drops what the
// browser's own copy carried as `text/html` — bold · links · lists then paste as plain lines. This makes that part again, from a CLONE of the selected range, and keeps ONLY structure a person means: the tags below, a link's `href`
// (http · https · mailto, resolved against the page — a relative link of the app is made absolute so it works where it is pasted), a numbered list's `start`. Everything else — classes · styles · data attributes · ids ·
// event handlers · the name · time line · a card's controls (SKIP) · icons — is not carried; an unknown tag keeps its words and loses the tag.
const KEEP_TAGS = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'CODE', 'PRE', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'A', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'HR']);
const SAFE_LINK = new Set(['http:', 'https:', 'mailto:']);

/** an `href` that is safe to carry: an absolute http(s) / mailto address (a relative one is resolved against `base`) — else null */
export function safeHref(href: string | null, base: string): string | null {
  if (href === null) return null;
  try {
    const u = new URL(href.trim(), base);
    return SAFE_LINK.has(u.protocol) ? u.href : null;
  } catch { return null; }
}

/** the clean copy of one node of the ORIGINAL DOM inside the range (codex 5150: judged on the page's own nodes — `skipped()` reads the computed style, so text a stylesheet hides is left out exactly as in the plain words; a clone has no styles to read) */
function cleanOf(node: Node, range: Range, doc: Document, base: string): Node | null {
  if (node.nodeType === 3) {
    const s = sliceOf(node as Text, range); // ('' for a text outside the range — sliceOf is the one place that decides it)
    return s === '' ? null : doc.createTextNode(s);
  }
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  if (!range.intersectsNode(el) || skipped(el)) return null;
  const kids = (parent: Node) => { for (const c of Array.from(el.childNodes)) { const k = cleanOf(c, range, doc, base); if (k) parent.appendChild(k); } };
  const words = () => { const frag = doc.createDocumentFragment(); kids(frag); return frag; };
  if (!KEEP_TAGS.has(el.tagName)) return words(); // an unknown tag keeps its words and loses the tag
  if (el.tagName === 'A') {
    const href = safeHref(el.getAttribute('href'), base);
    if (href === null) return words(); // a link that is not http(s) / mailto is its words only
    const a = doc.createElement('a'); a.setAttribute('href', href); kids(a); return a;
  }
  const out = doc.createElement(el.tagName.toLowerCase());
  if (el.tagName === 'OL') { const s = Number.parseInt(el.getAttribute('start') ?? '', 10); if (Number.isFinite(s)) out.setAttribute('start', String(s)); }
  kids(out);
  return out;
}

/** the selected range as clean HTML (structure only) — «» when it holds no words; `root` is the message's own element (a range wholly in a control or in a node the page does not draw holds none, as for the plain text) */
export function selectionCopyHtml(range: Range, root: Element, base: string): string {
  if (selectionCopyText(range, root) === '') return '';
  const common = range.commonAncestorContainer;
  const start = common.nodeType === 1 ? (common as Element) : common.parentElement;
  for (let e: Element | null = start; e && e !== root.parentElement; e = e.parentElement) if (skipped(e)) return ''; // (a range inside a hidden ancestor)
  const doc = root.ownerDocument;
  const holder = doc.createElement('div');
  const top: Node[] = common.nodeType === 3 ? [common] : Array.from(common.childNodes);
  for (const c of top) { const k = cleanOf(c, range, doc, base); if (k) holder.appendChild(k); }
  return holder.innerHTML;
}
