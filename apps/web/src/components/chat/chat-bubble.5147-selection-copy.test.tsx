// @vitest-environment jsdom
//
// story 5147 (선생님 12-04 «부분 복사가 정신병이 있는 것 같은데») — a part of a message, selected and copied, is what the message SAYS: a bullet keeps its «- », a numbered item its number, the
// lines under a title sit directly under it, the name · time line is not carried, a triple-click has no stray newline. Measured before the fix in Chromium on the same markdown pipeline (the
// bullet and number markers gone in every list selection · a blank line between a title and its list · a trailing newline) — the table is in the story.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ChatBubble } from './chat-bubble';
import { safeHref, selectionCopyHtml, selectionCopyText } from './selection-copy-text';
import type { ChatMessage } from '@/hooks/use-chat-sse';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ projectId: 'p1', currentTeamMemberId: 'me', currentMemberType: 'human', role: 'member', projectMemberships: [], orgId: 'org-1' }) }));
vi.mock('next/image', () => ({ default: ({ src, alt }: { src?: string; alt?: string }) => <img src={src} alt={alt} /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('@/components/realtime-provider', () => ({ useSseMultiplexerContext: () => ({ subscribe: () => () => {} }) }));

const base: ChatMessage = { id: 'm1', memo_id: 'c1', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', sender_avatar_url: null, sender_runtime_type: null, content: '', attachments: [], created_at: '2026-12-01T00:00:00.000Z' };
const wrap = (n: React.ReactNode) => <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{n}</NextIntlClientProvider>;

const MD = ['공지 올립니다', '', '**공지 · 12월 정기 점검**', '- 일시: 12/05 02:00~04:00', '- 대상: «웹 · 앱» 전체', '- 영향: 로그인이 잠깐 끊김', '1. 접속 종료', '2. 재접속', '마지막 줄 문장입니다.'].join('\n');
const PLAIN = ['공지 올립니다', '', '공지 · 12월 정기 점검', '· 일시: 12/05 02:00~04:00', '· 대상: «웹 · 앱» 전체', '· 영향: 로그인이 잠깐 끊김', '마지막 줄 문장입니다.'].join('\n');

let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { window.getSelection()?.removeAllRanges(); await act(async () => { root.unmount(); }); container.remove(); });

async function show(content: string, extra: Partial<ChatMessage> = {}) {
  // (a PERSON's message by default: an agent's long message is folded into a summary card — the last describe)
  await act(async () => { root.render(wrap(<ChatBubble message={{ ...base, sender_type: 'human', content, ...extra } as ChatMessage} isMine={false} />)); });
}

/** the text node holding `phrase` (first one in the document order) and the offset of it */
function find(phrase: string): { node: Text; at: number } {
  const w = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) { const at = (n as Text).data.indexOf(phrase); if (at >= 0) return { node: n as Text, at }; }
  throw new Error(`no text «${phrase}»`);
}
/** select from the START of `from` to the END of `to` (what a drag over those words does) */
function select(from: string, to: string) {
  const a = find(from); const b = find(to);
  const r = document.createRange();
  r.setStart(a.node, a.at); r.setEnd(b.node, b.at + to.length);
  const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r);
}
/** the copy key: the page's `copy` event with a clipboard to read */
function copy(): { prevented: boolean; plain: string | null; html: string | null } {
  const data: Record<string, string> = {};
  const ev = new Event('copy', { bubbles: true, cancelable: true });
  (ev as unknown as { clipboardData: { setData: (t: string, v: string) => void } }).clipboardData = { setData: (t, v) => { data[t] = v; } };
  const start = window.getSelection()!.anchorNode!;
  (start.nodeType === 3 ? start.parentElement! : (start as Element)).dispatchEvent(ev);
  return { prevented: ev.defaultPrevented, plain: data['text/plain'] ?? null, html: data['text/html'] ?? null };
}
const copied = async (from: string, to: string) => { await act(async () => { select(from, to); }); return copy(); };

describe('story 5147 — a selection inside one message copies the words the message says', () => {
  it('bullets: the «- » of each selected item is written back', async () => {
    await show(MD);
    const c = await copied('일시', '끊김');
    expect(c.prevented).toBe(true);
    expect(c.plain).toBe('- 일시: 12/05 02:00~04:00\n- 대상: «웹 · 앱» 전체\n- 영향: 로그인이 잠깐 끊김');
  });
  it('a numbered list: the numbers are the list\'s own', async () => {
    await show(MD);
    expect((await copied('접속 종료', '재접속')).plain).toBe('1. 접속 종료\n2. 재접속');
  });
  it('a title line and the list under it sit one line apart (no blank line the message does not have) · bold marks are not words', async () => {
    await show(MD);
    expect((await copied('공지 · 12월', '대상: «웹 · 앱» 전체')).plain).toBe('공지 · 12월 정기 점검\n- 일시: 12/05 02:00~04:00\n- 대상: «웹 · 앱» 전체');
  });
  it('two paragraphs the message separates by a blank line stay two', async () => {
    await show(MD);
    expect((await copied('공지 올립니다', '정기 점검')).plain).toBe('공지 올립니다\n\n공지 · 12월 정기 점검');
  });
  it('a selection that starts INSIDE an item\'s words does not invent its marker', async () => {
    await show(MD);
    expect((await copied('웹 · 앱', '끊김')).plain).toBe('웹 · 앱» 전체\n- 영향: 로그인이 잠깐 끊김');
  });
  it('the name · time line of the same message is not carried when a drag runs over it', async () => {
    await show(MD);
    // the line above the words holds the sender's name and the time (data-chat-meta): a drag that starts there and runs into the words
    const meta = container.querySelector('[data-chat-meta]');
    expect(meta, 'the message has a name · time line').not.toBeNull();
    const a = find('공지 올립니다');
    const r = document.createRange(); r.setStart(meta!, 0); r.setEnd(a.node, a.at + '공지 올립니다'.length);
    await act(async () => { const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r); });
    const c = copy();
    expect(c.plain).not.toBeNull();
    expect(c.plain).toBe('공지 올립니다');
  });
  it('a plain message (no markup): the lines are exact', async () => {
    await show(PLAIN);
    expect((await copied('· 일시', '끊김')).plain).toBe('· 일시: 12/05 02:00~04:00\n· 대상: «웹 · 앱» 전체\n· 영향: 로그인이 잠깐 끊김');
  });
  it('a triple-click on a bullet ends at the start of the next item: no trailing newline, the marker is kept', async () => {
    await show(MD);
    const a = find('대상: «웹');
    const next = a.node.parentElement!.nextElementSibling!; // the next <li>
    const r = document.createRange(); r.setStart(a.node, 0); r.setEnd(next, 0);
    await act(async () => { const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r); });
    expect(copy().plain).toBe('- 대상: «웹 · 앱» 전체');
  });
  it('a clipboard that cannot be written leaves the browser\'s own copy alone (the event is not cancelled)', async () => {
    await show(MD);
    await act(async () => { select('일시', '끊김'); });
    const ev = new Event('copy', { bubbles: true, cancelable: true });
    (ev as unknown as { clipboardData: object }).clipboardData = { setData: () => { throw new Error('clipboard refused'); } };
    find('일시').node.parentElement!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });
  it('a copy inside a text field of the row is the browser\'s own', async () => {
    await show(MD);
    await act(async () => { select('일시', '끊김'); });
    const input = document.createElement('input'); container.querySelector('[data-chat-content]')!.appendChild(input);
    const ev = new Event('copy', { bubbles: true, cancelable: true });
    let wrote = false;
    (ev as unknown as { clipboardData: object }).clipboardData = { setData: () => { wrote = true; } };
    input.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(wrote, 'nothing was put on the clipboard by the message').toBe(false);
  });
  it('a blocked sender\'s message: the placeholder\'s «보기» button is a control, not a word of what is copied', async () => {
    await show(MD, { is_blocked_sender: true } as Partial<ChatMessage>);
    const bubble = container.querySelector('[data-testid="chat-bubble-text"]') ?? container.querySelector('[data-chat-content]')!;
    expect(bubble.textContent).toContain('보기');
    const r = document.createRange(); r.selectNodeContents(bubble);
    await act(async () => { const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(r); });
    const c = copy();
    expect(c.plain).toContain('차단한 사용자의 메시지예요');
    expect(c.plain).not.toContain('보기');
  });
  it('a selection that is not in this message, or is only a caret, is the browser\'s own (the event is not taken)', async () => {
    await show(MD);
    const out = document.createElement('p'); out.textContent = '메시지 밖의 글'; document.body.appendChild(out);
    const r = document.createRange(); r.selectNodeContents(out);
    await act(async () => { const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r); });
    const ev = new Event('copy', { bubbles: true, cancelable: true });
    let wroteOut = false;
    (ev as unknown as { clipboardData: object }).clipboardData = { setData: () => { wroteOut = true; } };
    out.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(wroteOut).toBe(false);
    out.remove();
    await act(async () => { const s = window.getSelection()!; s.removeAllRanges(); const a = find('일시'); const c = document.createRange(); c.setStart(a.node, 1); c.collapse(true); s.addRange(c); });
    const caret = new Event('copy', { bubbles: true, cancelable: true });
    let wroteCaret = false;
    (caret as unknown as { clipboardData: object }).clipboardData = { setData: () => { wroteCaret = true; } };
    find('일시').node.parentElement!.dispatchEvent(caret);
    expect(caret.defaultPrevented).toBe(false);
    expect(wroteCaret).toBe(false);
  });
});

describe('story 5147 — the writer on its own DOM', () => {
  const dom = (html: string) => { const el = document.createElement('div'); el.innerHTML = html; document.body.appendChild(el); return el; };
  const all = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return r; };
  it('a nested list indents under its item; a numbered list starts where it says', () => {
    const el = dom('<ol start="3"><li>가<ul><li>나</li><li>다</li></ul></li><li>라</li></ol>');
    expect(selectionCopyText(all(el), el)).toBe('3. 가\n   - 나\n   - 다\n4. 라');
    el.remove();
  });
  it('a quote is quoted; a code block is kept as it is', () => {
    const el = dom('<blockquote><p>인용 글</p></blockquote><pre><code>a\n  b\n</code></pre>');
    expect(selectionCopyText(all(el), el)).toBe('> 인용 글\n\na\n  b');
    el.remove();
  });
  it('a table: the cells of a row are tab-separated, the rows one per line', () => {
    const el = dom('<table><tbody><tr><td>x</td><td>y</td></tr><tr><td>1</td><td>2</td></tr></tbody></table>');
    expect(selectionCopyText(all(el), el)).toBe('x\ty\n1\t2');
    el.remove();
  });
  it('a selection inside a code block takes only the selected part of it', () => {
    const el = dom('<pre><code>a\nbb\nc</code></pre>');
    const t = el.querySelector('code')!.firstChild as Text;
    const r = document.createRange(); r.setStart(t, 2); r.setEnd(t, 4); // «bb»
    expect(selectionCopyText(r, el)).toBe('bb');
    el.remove();
  });
  it('an inline code span and a pressable chip are words of the message; a start="0" list counts from 0', () => {
    const el = dom('<p>가 <code role="button">npm i</code> <button type="button">장 5147</button> 나</p><ol start="0"><li>영</li><li>일</li></ol>');
    expect(selectionCopyText(all(el), el)).toBe('가 npm i 장 5147 나\n0. 영\n1. 일');
    el.remove();
  });
  it('a selection wholly inside the name · time line or a card label holds no words; hidden text between visible words is left out', () => {
    const el = dom('<div data-chat-meta="">미르코 오후 3:04</div><p>가<span hidden>숨김</span><span style="display:none">감춤</span>나</p>');
    const meta = el.querySelector('[data-chat-meta]')!;
    expect(selectionCopyText((() => { const r = document.createRange(); r.selectNodeContents(meta); return r; })(), el)).toBe('');
    expect(selectionCopyText(all(el), el)).toBe('가나');
    el.remove();
  });
  it('a hidden or screen-reader-only prefix inside an item does not make a selection of its visible words lose the marker', () => {
    const el = dom('<ul><li><span class="sr-only">상태:</span><span hidden>숨김</span><span id="w">본문</span></li></ul>');
    const t = el.querySelector('#w')!.firstChild as Text;
    const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 2);
    expect(selectionCopyText(r, el)).toBe('- 본문');
    const sr = document.createRange(); sr.selectNodeContents(el);
    expect(selectionCopyText(sr, el)).toBe('- 본문');
    el.remove();
  });
  it('the newline a renderer leaves after a break is not a second line; buttons and the meta line are not words', () => {
    const el = dom('<p>가<br>\n나<button data-copy-ui="">복사됨</button></p><div data-chat-meta="">미르코 오후 3:04</div>');
    expect(selectionCopyText(all(el), el)).toBe('가\n나');
    el.remove();
  });
});

describe('story 5147 — an AGENT\'s long message is a folded summary card: its labels are not words, and opened it copies like any message', () => {
  // the PO's own messages are an agent's: eight lines or 400 characters fold into «kicker · lead · evidence list · view full»
  const LONG = ['미르코군, 공지입니다', '**공지 · 12월 정기 점검**', '- 일시: 12/05 02:00~04:00', '- 대상: «웹 · 앱» 전체', '- 영향: 로그인이 잠깐 끊김', '- 문의: 운영팀', '1. 접속 종료', '2. 재접속', '마지막 줄 문장입니다.'].join('\n');
  it('folded: a drag over the lead and the list carries the words — not the kicker chip nor the «근거» label nor the button', async () => {
    await show(LONG, { sender_type: 'agent', message_kind: 'request' });
    expect(container.querySelector('[data-copy-source]'), 'the message is drawn folded').not.toBeNull();
    const card = container.querySelector('[data-copy-source]')!;
    expect(card.textContent, 'the card carries the labels the test must not see in the copy').toMatch(/요청/);
    const r = document.createRange(); r.selectNodeContents(card);
    await act(async () => { const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(r); });
    const c = copy();
    expect(c.plain).not.toBeNull();
    expect(c.plain).toContain('미르코군, 공지입니다');
    expect(c.plain).not.toMatch(/요청|근거|전문 보기/);
  });
  it('opened with «전체 보기»: the middle lines of the notice copy with their markers', async () => {
    await show(LONG, { sender_type: 'agent', message_kind: 'request' });
    const open = Array.from(container.querySelectorAll('button')).find((b) => b.hasAttribute('data-copy-ui') && /전문/.test(b.textContent ?? ''));
    expect(open, 'the «전문 보기» button').toBeDefined();
    await act(async () => { open!.click(); });
    expect((await copied('일시', '끊김')).plain).toBe('- 일시: 12/05 02:00~04:00\n- 대상: «웹 · 앱» 전체\n- 영향: 로그인이 잠깐 끊김');
  });
});

// story 5150 (PO 12-07) — the `text/html` that rides with the plain words: structure a rich-text paste target keeps (bold · links · lists), nothing else, and a link only when it is http(s) / mailto
describe('story 5150 — the selection also puts clean text/html on the clipboard', () => {
  const dom = (html: string) => { const el = document.createElement('div'); el.innerHTML = html; document.body.appendChild(el); return el; };
  const all = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); return r; };
  const BASE = 'https://app.example.test/chat/c1';
  it('⭐the copy event carries BOTH: the plain words exactly as 5147 wrote them, and an html with the list · the bold header — and none of the page\'s classes · styles · data attributes', async () => {
    await show(MD);
    const c = await copied('공지 · 12월', '끊김');
    expect(c.plain).toBe('공지 · 12월 정기 점검\n- 일시: 12/05 02:00~04:00\n- 대상: «웹 · 앱» 전체\n- 영향: 로그인이 잠깐 끊김');
    expect(c.html).not.toBeNull();
    expect(c.html).toMatch(/<strong>공지 · 12월 정기 점검<\/strong>/);
    expect(c.html).toMatch(/<ul>\s*<li>일시: 12\/05 02:00~04:00<\/li>/);
    expect(c.html).not.toMatch(/\b(class|style|data-[a-z-]+|id|on[a-z]+)=/);
  });
  it('a link keeps its address (http · https · mailto) · a relative link of the app is made absolute · any other scheme (javascript · data · vbscript · file) is its words only', () => {
    const el = dom('<p><a href="https://e.test/a?x=1&y=2" class="c" target="_blank" onclick="x()">웹</a> <a href="mailto:a@b.test">메일</a> <a href="/projects/7">상대</a> <a href="javascript:alert(1)">js</a> <a href=" JaVaScRiPt:alert(1)">js2</a> <a href="data:text/html,<b>x</b>">data</a> <a href="vbscript:x">vb</a> <a href="file:///etc/passwd">file</a> <a>없음</a></p>');
    const html = selectionCopyHtml(all(el), el, BASE);
    expect(html).toContain('<a href="https://e.test/a?x=1&amp;y=2">웹</a>');
    expect(html).toContain('<a href="mailto:a@b.test">메일</a>');
    expect(html).toContain('<a href="https://app.example.test/projects/7">상대</a>');
    for (const dead of ['javascript', 'JaVaScRiPt', 'data:', 'vbscript', 'file:']) expect(html, dead).not.toContain(dead);
    for (const words of ['js', 'js2', 'data', 'vb', 'file', '없음']) expect(html).toContain(words);
    expect(html.match(/<a /g)?.length).toBe(3);
    expect(html).not.toMatch(/\b(class|target|onclick)=/);
    el.remove();
  });
  it('safeHref: only http · https · mailto, trimmed, resolved against the page; a garbled address is null', () => {
    expect(safeHref('https://x.test/a', BASE)).toBe('https://x.test/a');
    expect(safeHref('  http://x.test/a ', BASE)).toBe('http://x.test/a');
    expect(safeHref('mailto:a@b.test', BASE)).toBe('mailto:a@b.test');
    expect(safeHref('/p', BASE)).toBe('https://app.example.test/p');
    for (const bad of ['javascript:alert(1)', 'data:text/plain,x', 'ftp://x.test', 'tel:123', 'blob:https://x.test/1', 'http://', null]) expect(safeHref(bad as string | null, BASE), String(bad)).toBeNull();
  });
  it('what is not the message\'s words is not carried: the name · time line · a control · an icon · a hidden node; an unknown tag keeps its words and loses the tag; a numbered list keeps its start', () => {
    const el = dom('<div data-chat-meta="">미르코 12:00</div><section><ol start="3"><li>가</li><li>나 <span class="x" style="color:red">강조</span></li></ol></section><button data-copy-ui="">전문 보기</button><svg><title>t</title></svg><p hidden>숨김</p><p style="display:none">없음</p><p>끝 <script>alert(1)</script><img src="x" onerror="y()"></p>');
    const html = selectionCopyHtml(all(el), el, BASE);
    expect(html).toBe('<ol start="3"><li>가</li><li>나 강조</li></ol><p>끝 </p>');
    el.remove();
  });
  it('a range that holds no words of the message (only a control or the meta line) gives no html — as it gives no plain text', () => {
    const el = dom('<div data-chat-meta="">미르코 12:00</div>');
    expect(selectionCopyHtml(all(el), el, BASE)).toBe('');
    el.remove();
  });
  it('⭐codex 5150: text a STYLESHEET hides (a class · a hidden ancestor) is left out of the html as it is of the plain words — the html is made from the page\'s own nodes, whose computed style is known', () => {
    const style = document.createElement('style'); style.textContent = '.gone{display:none}'; document.head.appendChild(style);
    try {
      const el = dom('<p>보임 <span class="gone">비밀</span> 끝</p><div class="gone"><p>비밀2</p></div><p><strong>굵게</strong></p>');
      const html = selectionCopyHtml(all(el), el, BASE);
      expect(selectionCopyText(all(el), el)).not.toContain('비밀');
      expect(html).not.toContain('비밀');
      expect(html).toContain('<strong>굵게</strong>');
      el.remove();
    } finally { style.remove(); }
  });
  it('a range wholly INSIDE the name · time line (text only — no element of it in the range) gives no html, as it gives no plain text; so does one inside a hidden ancestor', () => {
    const el = dom('<div data-chat-meta="">미르코 오후 3:04</div><div hidden><p>숨김 글</p></div><p>본문</p>');
    const meta = el.querySelector('[data-chat-meta]')!.firstChild as Text;
    const r = document.createRange(); r.setStart(meta, 0); r.setEnd(meta, 3);
    expect(selectionCopyText(r, el)).toBe('');
    expect(selectionCopyHtml(r, el, BASE)).toBe('');
    const hid = el.querySelector('[hidden] p')!.firstChild as Text;
    const r2 = document.createRange(); r2.setStart(hid, 0); r2.setEnd(hid, 2);
    expect(selectionCopyHtml(r2, el, BASE)).toBe('');
    el.remove();
  });
  it('⭐the html is cut at the range\'s edges like the words: a part of one text · from the middle of one text into the middle of a bold one (not the whole of either)', () => {
    const el = dom('<p>가나다라 <strong>마바사아</strong> 자차</p>');
    const p = el.querySelector('p')!;
    const one = p.firstChild as Text;
    const r1 = document.createRange(); r1.setStart(one, 1); r1.setEnd(one, 3);
    expect(selectionCopyHtml(r1, el, BASE)).toBe('나다');
    const bold = el.querySelector('strong')!.firstChild as Text;
    const r2 = document.createRange(); r2.setStart(one, 1); r2.setEnd(bold, 2);
    expect(selectionCopyHtml(r2, el, BASE)).toBe('나다라 <strong>마바</strong>');
    el.remove();
  });
  it('a part of an item or a code block: the html is that part, and a code block stays a code block', () => {
    const el = dom('<pre><code>a\n  b</code></pre><p>일반 <strong>굵게</strong> 끝</p>');
    const html = selectionCopyHtml(all(el), el, BASE);
    expect(html).toBe('<pre><code>a\n  b</code></pre><p>일반 <strong>굵게</strong> 끝</p>');
    el.remove();
  });
  it('a clipboard that refuses the HTML but takes the plain words still gets the plain words (the copy is taken, nothing thrown)', async () => {
    await show(MD);
    await act(async () => { select('일시', '끊김'); });
    const got: Record<string, string> = {};
    const ev = new Event('copy', { bubbles: true, cancelable: true });
    (ev as unknown as { clipboardData: { setData: (t: string, v: string) => void } }).clipboardData = { setData: (t, v) => { if (t === 'text/html') throw new Error('refused'); got[t] = v; } };
    find('일시').node.parentElement!.dispatchEvent(ev);
    expect(got['text/plain']).toContain('- 일시: 12/05 02:00~04:00');
    expect(ev.defaultPrevented).toBe(true);
  });
});
