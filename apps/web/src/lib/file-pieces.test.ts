// story 5232 (5215) — one file in pieces: the nine answers of the contract (§3), the order, and what the person taking it away does.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MESSAGE_BODY_CAP } from './paired-composer';
import { FILE_MAX_BYTES as CONTRACT_FILE_MAX_BYTES } from '@/paired-chat/attachment-pieces-contract';
import { ATTACHMENT_MAX_BYTES } from './attachment-limit';
import { cutName, FILE_MAX_BYTES, FileSendError, OLD_MAIN_FILE_MAX_BYTES, PIECE_BYTES, sendFile, STUCK_MS, UPLOADING_MAX_MS } from './file-pieces';

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + (i >> 8)) & 255);
const file = (n: number) => new File([bytes(n)], 'a.jpg', { type: 'image/jpeg' });
const STORED = { url: 'org/o/chat/c/paired/x.jpg', name: 'a.jpg', content_type: 'image/jpeg', size: 9 };
const say = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
interface Piece { upload: string; n: number; of: number; bytes: number; sum: string; body: Uint8Array; url: string; keys: string[]; name: string | null }

/** the main computer's app as the contract has it; `answer` may speak first */
function main(answer: (p: Piece, turn: number) => Response | Promise<Response> | null = () => null) {
  const got: Piece[] = []; let live = 0; let most = 0;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url, 'http://x'); const q = u.searchParams;
    expect([init.method, new Headers(init.headers).get('content-type')]).toEqual(['POST', 'application/octet-stream']);
    const p: Piece = { upload: q.get('upload')!, n: Number(q.get('n')), of: Number(q.get('of')), bytes: Number(q.get('bytes')), sum: q.get('sum')!, body: init.body as Uint8Array, url: u.pathname, keys: [...q.keys()], name: q.get('name') };
    got.push(p); live += 1; most = Math.max(most, live);
    try { await Promise.resolve(); return (await answer(p, got.length)) ?? (p.n === p.of - 1 ? say(200, STORED) : say(200, { data: { next: p.n + 1 } })); } finally { live -= 1; }
  });
  return { got, fetch, most: () => most };
}
const send = (f: File, m: { fetch: (url: string, init: RequestInit) => Promise<Response> }, more: { signal?: AbortSignal; onProgress?: (n: number) => void } = {}) => sendFile('c1', f, { signal: new AbortController().signal, ...more, fetch: m.fetch });
const kind = async (p: Promise<unknown>) => p.then(() => 'sent', (e: unknown) => (e instanceof FileSendError ? e.kind : (e as Error).name));
/** the sum is worked out off the test's clock: the clock is moved only once the first piece is out */
const begun = async (m: { got: Piece[] }) => { while (m.got.length === 0) await new Promise((r) => { setImmediate(r); }); };

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
afterEach(() => { vi.useRealTimers(); });

describe('a file in pieces', () => {
  it('⭐a piece nobody answers is cut and the picture is given up — also after pieces that were answered; the person taking it away meanwhile is still that', async () => {
    const never = (init: RequestInit) => new Promise<Response>((_, no) => { init.signal!.addEventListener('abort', () => no(init.signal!.reason)); });
    const silent = (from: number) => { const m = main(); return { got: m.got, fetch: (url: string, init: RequestInit) => (m.got.length >= from ? (m.got.push({ n: -1 } as Piece), never(init)) : m.fetch(url, init)) }; };
    const m = silent(1); const sent = kind(send(file(PIECE_BYTES * 3), m)); await begun(m);
    await vi.advanceTimersByTimeAsync(STUCK_MS - 1000); expect(await Promise.race([sent, Promise.resolve('waiting')])).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1000); expect(await sent).toBe('failed'); expect(m.got).toHaveLength(2);
    const gone = new AbortController(); const m2 = silent(0); const cut = kind(send(file(9), m2, { signal: gone.signal })); await begun(m2);
    gone.abort(); expect(await cut).toBe('AbortError'); expect(vi.getTimerCount()).toBe(0);
  });
  it('⭐goes in order, one at a time, whole, under one number, and its progress is what the main computer said it has', async () => {
    const m = main(); const seen: number[] = [];
    const size = PIECE_BYTES * 2 + 5;
    expect(await send(file(size), m, { onProgress: (p) => seen.push(p) })).toEqual(STORED);
    expect(m.got.map((p) => [p.url, p.n, p.of, p.bytes, p.body.length])).toEqual([0, 1, 2].map((n) => ['/api/conversations/c1/picture-pieces', n, 3, size, n < 2 ? PIECE_BYTES : 5]));
    expect(Buffer.concat(m.got.map((p) => p.body)).equals(Buffer.from(bytes(size)))).toBe(true);
    expect(new Set(m.got.map((p) => p.upload)).size).toBe(1);
    expect(m.got[0]!.sum).toBe(createHash('sha256').update(bytes(size)).digest('hex'));
    expect(m.most()).toBe(1);
    expect(seen).toEqual([0, 1 / 3, 2 / 3, 1]);
  });

  it('⭐the main computer\'s size: the limit is 100MB (not the 750 KB of the pictures), one byte more or none is not begun, a few MB is begun', async () => {
    expect(FILE_MAX_BYTES).toBe(100 * 1024 * 1024);
    const m = main();
    await send(file(5 * 1024 * 1024), m);
    expect(m.got).toHaveLength(Math.ceil(5 * 1024 * 1024 / PIECE_BYTES));
    const none = main();
    expect(await kind(send(new File([new Blob([], {})], 'big.mov'), none))).toBe('empty');
    const big = new File([new Uint8Array(1)], 'big.mov'); Object.defineProperty(big, 'size', { value: FILE_MAX_BYTES + 1 });
    expect(await kind(send(big, none))).toBe('too_large');
    expect(none.got).toEqual([]);
  });

  it('⭐a name is cut to 255 units without a lone half of a pair left over (the query and the message must both carry well-formed text)', () => {
    const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    for (const name of ['😀'.repeat(255), `${'x'.repeat(254)}😀`, `${'x'.repeat(253)}😀😀`, `${'x'.repeat(255)}😀`, '가'.repeat(300)]) {
      const cut = cutName(name); expect([cut.length <= 255, LONE.test(cut), name.startsWith(cut)]).toEqual([true, false, true]);
    }
    expect([cutName('x'.repeat(255)).length, cutName('😀'.repeat(127)).length, cutName(`${'x'.repeat(254)}😀`).length, cutName('abc', 2)]).toEqual([255, 254, 254, 'ab']);
  });
  it('⭐every piece carries the five keys and the person\'s file name (cut at 255, nothing else); the old way carries the five keys only', async () => {
    const m = main();
    await send(new File([bytes(PIECE_BYTES + 1)], '화면 녹화 2026.mov', { type: 'video/quicktime' }), m);
    expect(m.got.map((p) => [p.keys, p.name])).toEqual([[['upload', 'n', 'of', 'bytes', 'sum', 'name'], '화면 녹화 2026.mov'], [['upload', 'n', 'of', 'bytes', 'sum', 'name'], '화면 녹화 2026.mov']]);
    const long = main(); await send(new File([bytes(3)], 'x'.repeat(300)), long);
    expect(long.got[0]!.name).toBe('x'.repeat(255));
    const emoji = main(); await send(new File([bytes(3)], `${'x'.repeat(254)}😀tail`), emoji);
    expect(emoji.got[0]!.name, 'a letter made of two units is dropped whole, never cut through').toBe('x'.repeat(254));
    const none = main(); await send(new File([bytes(3)], ''), none);
    expect(none.got[0]!.name).toBe('file');
    const plain = main(); await sendFile('c1', new File([bytes(3)], 'a.pdf'), { signal: new AbortController().signal, fetch: plain.fetch, plain: true });
    expect(plain.got.map((p) => [p.keys, p.name])).toEqual([[['upload', 'n', 'of', 'bytes', 'sum'], null]]);
  });

  it('⭐a main computer that still has the old app: it refuses a piece with a name or over 750 KB (this computer\'s app says 501 main_too_old) — told apart from a failure; the old way (five keys) is taken by it', async () => {
    const tooOld = () => say(501, { error: { code: 'main_too_old' } });
    // (the old main, as its code reads: exactly the five keys and a whole of at most 750 KB, else refused without a word)
    const old = (p: Piece) => (p.keys.length !== 5 || p.bytes > OLD_MAIN_FILE_MAX_BYTES ? tooOld() : null);
    const named = main(old);
    expect(await kind(send(file(3), named))).toBe('old_main'); // (a name alone is enough)
    expect(named.got).toHaveLength(1);
    const asked = main(old);
    expect(await sendFile('c1', file(OLD_MAIN_FILE_MAX_BYTES), { signal: new AbortController().signal, fetch: asked.fetch, plain: true })).toEqual(STORED);
    // …the old way over 750 KB, or by a main older still (no pieces at all), is only «update the main computer»
    const big = main(old);
    expect(await kind(sendFile('c1', file(OLD_MAIN_FILE_MAX_BYTES + 1), { signal: new AbortController().signal, fetch: big.fetch, plain: true }))).toBe('main_too_old');
    // …and nothing else is taken for «old»: another refusal, a busy or broken road, a refusal of a later piece
    for (const status of [400, 403, 404, 413, 429, 500, 502, 503]) expect(await kind(send(file(3), main(() => say(status, {})))), String(status)).toBe(status === 413 ? 'too_large' : 'failed');
    expect(await kind(send(file(PIECE_BYTES * 2), main((p) => (p.n === 1 ? say(403, {}) : null))))).toBe('failed');
  });

  it('⭐a piece that was skipped is sent, from the number the main computer names', async () => {
    const m = main((p, turn) => (turn === 3 ? say(409, { error: { code: 'piece_expected', next: 1 } }) : null));
    await send(file(PIECE_BYTES * 3), m);
    expect(m.got.map((p) => p.n)).toEqual([0, 1, 2, 1, 2]);
  });

  it.each([[409, 'piece_mismatch'], [422, 'sum_mismatch']])('⭐%i %s: the whole picture once more under a new number, and only once', async (status, code) => {
    const m = main((_p, turn) => (turn === 2 ? say(status, { error: { code } }) : null));
    expect(await send(file(PIECE_BYTES * 2), m)).toEqual(STORED);
    expect(m.got.map((p) => p.n)).toEqual([0, 1, 0, 1]);
    expect(new Set(m.got.map((p) => p.upload)).size).toBe(2);
    const never = main((p) => (p.n === 1 ? say(status, { error: { code } }) : null));
    expect(await kind(send(file(PIECE_BYTES * 2), never))).toBe('failed');
    expect(never.got).toHaveLength(4);
  });

  it('⭐«later» is not a failure: the same piece again after the time it names', async () => {
    const at: number[] = [];
    const m = main((_p, turn) => { at.push(Date.now()); return turn === 2 ? say(503, { error: { code: 'later', retry_after_ms: 41_000 } }) : turn === 3 ? say(503, { error: { code: 'later' } }) : null; });
    const p = send(file(PIECE_BYTES * 2), m);
    await begun(m);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await p).toEqual(STORED);
    expect(m.got.map((x) => x.n)).toEqual([0, 1, 1, 1]);
    expect([at[2]! - at[1]!, at[3]! - at[2]!]).toEqual([41_000, 2000]);
    expect(new Set(m.got.map((x) => x.upload)).size).toBe(1);
  });

  it('⭐the count of a minute is waited out and the same piece goes again; the count of a day is said at once', async () => {
    const at: number[] = [];
    const m = main((p) => { if (p.n === 1) at.push(Date.now()); return p.n === 1 && at.length === 1 ? say(429, { error: { code: 'too_many_pictures', retry_after_seconds: 42 } }) : null; });
    const p = send(file(PIECE_BYTES * 2), m);
    await begun(m);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(await p).toEqual(STORED);
    expect([m.got.map((x) => x.n), at[1]! - at[0]!]).toEqual([[0, 1, 1], 42_000]);
    const day = main((x) => (x.n === 1 ? say(429, { error: { code: 'too_many_pictures', retry_after_seconds: 7200 } }) : null));
    expect(await kind(send(file(PIECE_BYTES * 2), day))).toBe('day_limit');
    expect(day.got).toHaveLength(2);
  });

  it('⭐…but not for ever', async () => {
    const m = main(() => say(503, { error: { code: 'later' } }));
    const p = kind(send(file(10), m));
    await begun(m);
    await vi.advanceTimersByTimeAsync(STUCK_MS + 10_000);
    expect(await p).toBe('failed');
  });

  it('⭐the main computer is still handing the whole file to its web («later» + uploading): that is progress, the same last piece is asked again and the file is not given up after STUCK_MS — but not for ever', async () => {
    const LATER = () => say(503, { error: { code: 'later', retry_after_ms: 2000, uploading: true } });
    let left = 0; const m = main((p) => (p.n === p.of - 1 && left-- > 0 ? LATER() : null));
    left = Math.ceil((STUCK_MS * 2.5) / 2000); // (two and a half times the time a silent piece may take)
    const p = send(file(PIECE_BYTES * 2), m); await begun(m);
    await vi.advanceTimersByTimeAsync(STUCK_MS * 2.5 + 5000);
    expect(await p).toEqual(STORED);
    const last = m.got.filter((x) => x.n === x.of - 1); expect(last.length).toBe(Math.ceil((STUCK_MS * 2.5) / 2000) + 1);
    expect(new Set(last.map((x) => x.upload)).size, 'the same file, asked again').toBe(1);
    // a main computer that says it for ever ends after UPLOADING_MAX_MS (plus the one silent stretch)
    const never = main((x) => (x.n === x.of - 1 ? LATER() : null)); const q = kind(send(file(PIECE_BYTES * 2), never)); await begun(never);
    await vi.advanceTimersByTimeAsync(UPLOADING_MAX_MS + STUCK_MS + 10_000);
    expect(await q).toBe('failed');
  });

  it.each([
    [501, { error: { code: 'main_too_old' } }, 'old_main'], [422, { error: { code: 'X', message: 'invalid' } }, 'failed'], [413, {}, 'too_large'], [403, {}, 'failed'], [429, {}, 'failed'], [502, {}, 'failed'], [503, {}, 'failed'],
    [200, {}, 'failed'], [200, { data: { next: 0 } }, 'failed'], [200, { data: { next: 99 } }, 'failed'], [409, { error: { code: 'piece_expected', next: 0 } }, 'failed'], [409, { error: { code: 'piece_expected' } }, 'failed'],
  ])('%i %j ends as «%s», asked once', async (status, body, want) => {
    const m = main(() => say(status, body));
    expect(await kind(send(file(PIECE_BYTES * 2), m))).toBe(want);
    expect(m.got).toHaveLength(1);
  });

  it('⭐taken away: the piece on its way is cut and nothing more goes out — also while it waits', async () => {
    const away = new AbortController();
    const m = main((_p, turn) => (turn === 2 ? new Promise<Response>((_, no) => { away.signal.addEventListener('abort', () => no(away.signal.reason as Error)); away.abort(); }) : null));
    expect(await kind(send(file(PIECE_BYTES * 3), m, { signal: away.signal }))).toBe('AbortError');
    expect(m.got).toHaveLength(2);
    const away2 = new AbortController();
    const m2 = main(() => say(503, { error: { code: 'later', retry_after_ms: 30_000 } }));
    const p = kind(send(file(10), m2, { signal: away2.signal }));
    await begun(m2);
    await vi.advanceTimersByTimeAsync(1000);
    away2.abort();
    expect(await p).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(m2.got).toHaveLength(1);
  });
});

it('⭐the numbers of the screen are the numbers of the allow table', () => {
  interface Row { method: string; path: string; query: string[]; content_kind: string; body_cap_bytes: number; hands_on_to?: { file_cap_bytes: number } }
  const table = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as { allow: Row[]; app_rows: Row[] };
  const pieces = table.app_rows.find((r) => r.path === '/api/conversations/{conversation_id}/picture-pieces')!;
  expect([pieces.method, pieces.content_kind, pieces.query, pieces.body_cap_bytes, pieces.hands_on_to!.file_cap_bytes])
    .toEqual(['POST', 'application/octet-stream', ['upload', 'n', 'of', 'bytes', 'sum', 'name'], PIECE_BYTES, FILE_MAX_BYTES]);
  expect(table.allow.find((r) => r.method === 'POST' && r.path === '/api/conversations/{conversation_id}/messages')!.body_cap_bytes).toBe(MESSAGE_BODY_CAP);
});

// story 5263 — the received-file contract (the page's side of the pieces) takes its limit from the one place too: a limit typed a second time would reject, on the receiving computer, a file the upload took
describe('one attachment limit (5263)', () => {
  it('⭐ the upload route\'s pieces, and the received-file contract, are the one limit', () => {
    expect(FILE_MAX_BYTES).toBe(ATTACHMENT_MAX_BYTES);
    expect(CONTRACT_FILE_MAX_BYTES).toBe(ATTACHMENT_MAX_BYTES);
  });
  it('⭐ and each of them TAKES it from the one place (a second typed number of the same value would pass the line above and drift later)', () => {
    const here = path.resolve(__dirname, '..');
    for (const file of ['lib/file-pieces.ts', 'paired-chat/attachment-pieces-contract.ts', 'app/api/conversations/[conversation_id]/attachments/route.ts']) {
      const src = readFileSync(path.join(here, file), 'utf8');
      expect(src, file).toMatch(/from '(\.\/|@\/lib\/)attachment-limit'/); // reverted (the number typed again) → no import → RED
      expect(src, file).not.toMatch(/=\s*100\s*\*\s*1024\s*\*\s*1024/);
    }
  });
});
