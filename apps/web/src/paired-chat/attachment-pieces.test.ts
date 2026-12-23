import { describe, expect, it, vi } from 'vitest';
import { FILE_MAX_BYTES, PIECE_BYTES, pieceLength, pieceUrl, receiveFile, type Saver } from './attachment-pieces';

const SUM = 'a'.repeat(64);
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64'); // (not `btoa(String.fromCharCode(...u))`: a spread of 700 KiB overflows the stack)
const fileOf = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) % 251);

/** a main computer that answers like the server: pieces of `bytes`; `tweak(n, answer)` may spoil an answer */
function mainComputer(bytes: Uint8Array, o: { tweak?: (n: number, a: Record<string, unknown>) => Record<string, unknown> | Response; name?: string } = {}) {
  const asked: string[] = []; let live = 0; let most = 0;
  const fetchIt = vi.fn(async (url: string) => {
    asked.push(url); live++; most = Math.max(most, live);
    await Promise.resolve();
    live--;
    const n = Number(new URL(url, 'http://x').searchParams.get('piece'));
    const of = Math.max(1, Math.ceil(bytes.length / PIECE_BYTES));
    const answer = { kind: 'piece', name: o.name ?? '회의록 12월.pdf', content_type: 'application/pdf', size: bytes.length, reason: null, n, of, sum: n === 0 ? SUM : null, data_base64: b64(bytes.subarray(n * PIECE_BYTES, (n + 1) * PIECE_BYTES)) };
    const out = o.tweak ? o.tweak(n, answer) : answer;
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  });
  return { fetchIt, asked, most: () => most };
}

function saver(finish: Awaited<ReturnType<Saver['finish']>> = { ok: true, openable: true }) {
  const log: string[] = []; const got: Uint8Array[] = [];
  const s: Saver = {
    begin: vi.fn(async (id, f) => { log.push(`begin ${id} ${f.name} ${f.size} ${f.of} ${f.sum}`); }),
    piece: vi.fn(async (_id, n, bytes) => { log.push(`piece ${n}`); got.push(bytes); }),
    finish: vi.fn(async () => { log.push('finish'); return finish; }),
    abort: vi.fn(async () => { log.push('abort'); }),
    open: vi.fn(async () => true),
    reveal: vi.fn(async () => undefined),
  };
  return { s, log, got };
}

const run = (m: ReturnType<typeof mainComputer>, s: Saver, signal?: AbortSignal) => receiveFile({ fetchIt: m.fetchIt, conversationId: 'c/1', messageId: 'm1', index: 2, saver: s, id: 'r1', signal });

describe('receiveFile (story 5232 C)', () => {
  it('asks the pieces one by one, in order, and hands each one to the saver — then the saver finishes it', async () => {
    const bytes = fileOf(PIECE_BYTES * 2 + 17);
    const m = mainComputer(bytes); const { s, log, got } = saver();
    const r = await run(m, s);
    expect(r).toEqual({ ok: true, id: 'r1', name: '회의록 12월.pdf', contentType: 'application/pdf', size: bytes.length, openable: true });
    expect(log).toEqual([`begin r1 회의록 12월.pdf ${bytes.length} 3 ${SUM}`, 'piece 0', 'piece 1', 'piece 2', 'finish']);
    expect(Buffer.concat(got).equals(Buffer.from(bytes))).toBe(true); // (not `toEqual` on 1.4 million numbers: that alone took 1.2 s here and over 5 s on the CI runner)
    expect(m.asked).toEqual([0, 1, 2].map((n) => `/api/conversations/c%2F1/messages/m1/attachments/2/content?piece=${n}`));
    expect(m.most()).toBe(1);                                                    // (never two at once)
  });

  it('a file of one byte and a file of exactly one piece are one piece', async () => {
    for (const size of [1, PIECE_BYTES]) {
      const m = mainComputer(fileOf(size)); const { s, log } = saver();
      expect((await run(m, s)).ok).toBe(true);
      expect(log.filter((l) => l.startsWith('piece'))).toEqual(['piece 0']);
    }
  });

  it('an older main computer answers its old answer (no piece): the file is «not available» and the saver is never begun nor asked to drop anything', async () => {
    const m = mainComputer(fileOf(10), { tweak: () => ({ kind: 'meta', name: 'a.pdf', content_type: 'application/pdf', size: 10, reason: 'unsupported' }) }); const { s } = saver();
    expect(await run(m, s)).toEqual({ ok: false, why: 'not_available' });
    expect([s.begin, s.piece, s.finish, s.abort].map((f) => (f as ReturnType<typeof vi.fn>).mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it('a file over the main computer\'s own 100 MB is «too large»', async () => {
    const m = mainComputer(fileOf(10), { tweak: () => ({ kind: 'meta', name: 'a.mov', content_type: 'video/quicktime', size: 200_000_000, reason: 'too_large' }) });
    expect(await run(m, saver().s)).toEqual({ ok: false, why: 'too_large' });
  });

  it.each([
    ['another name', (n: number, a: Record<string, unknown>) => (n === 1 ? { ...a, name: 'other.pdf' } : a)],
    ['another kind', (n: number, a: Record<string, unknown>) => (n === 1 ? { ...a, content_type: 'text/html' } : a)],
    ['another size', (n: number, a: Record<string, unknown>) => (n === 1 ? { ...a, size: (a.size as number) + 1 } : a)],
    ['another count', (n: number, a: Record<string, unknown>) => (n === 1 ? { ...a, of: 5 } : a)],
    ['a piece of another place', (n: number, a: Record<string, unknown>) => (n === 1 ? { ...a, n: 2 } : a)],
    ['a sum in a later piece', (n: number, a: Record<string, unknown>) => (n === 1 ? { ...a, sum: SUM } : a)],
    ['bytes of another length', (n: number, a: Record<string, unknown>) => (n === 1 ? { ...a, data_base64: btoa('xx') } : a)],
    ['letters that are not base64', (n: number, a: Record<string, unknown>) => (n === 1 ? { ...a, data_base64: '!!!!' } : a)],
    ['no bytes', (n: number, a: Record<string, unknown>) => (n === 1 ? { ...a, data_base64: null } : a)],
    ['an error line', (n: number, a: Record<string, unknown>) => (n === 1 ? new Response('{}', { status: 502 }) : a)],
    ['a piece that is not JSON', (n: number, a: Record<string, unknown>) => (n === 1 ? new Response('<html>', { status: 200 }) : a)],
    ['the old answer in the middle', (n: number, a: Record<string, unknown>) => (n === 1 ? { kind: 'meta', reason: 'unsupported' } : a)],
  ] as [string, (n: number, a: Record<string, unknown>) => Record<string, unknown> | Response][])('%s → failed, and the saver is told to drop what it holds', async (_what, tweak) => {
    const bytes = fileOf(PIECE_BYTES * 3);
    const m = mainComputer(bytes, { tweak });
    const { s, log } = saver();
    expect(await run(m, s)).toEqual({ ok: false, why: 'failed' });
    expect(log.at(-1)).toBe('abort');
    expect(log).not.toContain('finish');
  });

  it('a first piece with a bad sum letter-shape, or with a count that does not fit the size, is refused before the saver begins', async () => {
    for (const bad of [{ sum: 'xyz' }, { sum: null }, { sum: SUM.toUpperCase() }, { of: 9 }]) {
      const m = mainComputer(fileOf(PIECE_BYTES + 5), { tweak: (n, a) => (n === 0 ? { ...a, ...bad } : a) }); const { s } = saver();
      expect(await run(m, s)).toEqual({ ok: false, why: 'failed' });
      expect((s.begin as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
    }
  });

  it('the app says the joined file is not the one that was meant → «bad sum» (the app has deleted it: the page asks nothing more of it)', async () => {
    const m = mainComputer(fileOf(100)); const { s, log } = saver({ ok: false, why: 'bad_sum' });
    expect(await run(m, s)).toEqual({ ok: false, why: 'bad_sum' });
    expect(log).not.toContain('abort');
  });

  it('a person who leaves stops it between pieces', async () => {
    const bytes = fileOf(PIECE_BYTES * 4); const ctl = new AbortController();
    const m = mainComputer(bytes, { tweak: (n, a) => { if (n === 1) ctl.abort(); return a; } }); const { s, log } = saver();
    expect(await run(m, s, ctl.signal)).toEqual({ ok: false, why: 'failed' });
    expect(m.asked.length).toBe(2);
    expect(log.at(-1)).toBe('abort');
  });

  it('a saver that throws is a failure, not a throw', async () => {
    const m = mainComputer(fileOf(100)); const { s } = saver();
    (s.piece as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('disk full'));
    expect(await run(m, s)).toEqual({ ok: false, why: 'failed' });
    expect((s.abort as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  it('a file of no bytes is one empty piece and reaches the saver', async () => {
    const m = mainComputer(new Uint8Array(0)); const { s, log } = saver();
    expect(await run(m, s)).toEqual({ ok: true, id: 'r1', name: '회의록 12월.pdf', contentType: 'application/pdf', size: 0, openable: true });
    expect(log).toEqual([`begin r1 회의록 12월.pdf 0 1 ${SUM}`, 'piece 0', 'finish']);
  });

  it('an older server that says «too large» for its picture cap (far below 100 MB) keeps the old line, not a «too large» row', async () => {
    const m = mainComputer(fileOf(10), { tweak: () => ({ kind: 'meta', name: 'a.jpg', content_type: 'video/mp4', size: 31 * 1024 * 1024, reason: 'too_large' }) });
    expect(await run(m, saver().s)).toEqual({ ok: false, why: 'not_available' });
  });

  it('a piece whose letters are longer than a piece can be is refused before they are decoded', async () => {
    const m = mainComputer(fileOf(100), { tweak: (_n, a) => ({ ...a, data_base64: 'A'.repeat(PIECE_BYTES * 2) }) });
    const { s } = saver(); const atob0 = vi.spyOn(globalThis, 'atob');
    expect(await run(m, s)).toEqual({ ok: false, why: 'failed' });
    expect(atob0).not.toHaveBeenCalled();
    atob0.mockRestore();
  });

  it('a `begin` that throws after it staged a file is told to drop it', async () => {
    const m = mainComputer(fileOf(100)); const { s, log } = saver();
    (s.begin as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { throw new Error('disk full'); });
    expect(await run(m, s)).toEqual({ ok: false, why: 'failed' });
    expect(log).toEqual(['abort']);
  });

  it('a main computer that says the file is over 100 MB (or the count is far beyond its size) is refused before the saver begins', async () => {
    for (const bad of [{ size: FILE_MAX_BYTES + 1, of: Math.ceil((FILE_MAX_BYTES + 1) / PIECE_BYTES) }, { size: 71_680_000_000, of: 100_000 }, { size: -1, of: 1 }, { size: 1.5, of: 1 }]) {
      const m = mainComputer(fileOf(10), { tweak: (n, a) => (n === 0 ? { ...a, ...bad } : a) }); const { s } = saver();
      expect(await run(m, s)).toEqual({ ok: false, why: 'failed' });
      expect((s.begin as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
    }
  });

  it('a finish that fails (not bad_sum) tells the app to drop what it may still hold, once; bad_sum does not (the app has deleted it)', async () => {
    const m = mainComputer(fileOf(100)); const a = saver({ ok: false, why: 'failed' });
    expect(await run(m, a.s)).toEqual({ ok: false, why: 'failed' });
    expect(a.log.filter((l) => l === 'abort')).toHaveLength(1);
    const b = saver({ ok: false, why: 'bad_sum' });
    expect(await run(mainComputer(fileOf(100)), b.s)).toEqual({ ok: false, why: 'bad_sum' });
    expect(b.log).not.toContain('abort');
  });

  it('a file of exactly the cap is received, piece after piece', async () => {
    const m = mainComputer(new Uint8Array(FILE_MAX_BYTES)); const { s, log } = saver();
    expect((await run(m, s)).ok).toBe(true);
    expect(log.filter((l) => l.startsWith('piece'))).toHaveLength(Math.ceil(FILE_MAX_BYTES / PIECE_BYTES));
  }, 60_000);

  it('a person who leaves while the app finishes: what the app holds is dropped, not left behind', async () => {
    const ctl = new AbortController(); const m = mainComputer(fileOf(100)); const { s, log } = saver();
    (s.finish as ReturnType<typeof vi.fn>).mockImplementation(async () => { ctl.abort(); return { ok: true, openable: true }; });
    expect(await run(m, s, ctl.signal)).toEqual({ ok: false, why: 'failed' });
    expect(log.at(-1)).toBe('abort');
    expect(log.filter((l) => l === 'abort')).toHaveLength(1);
  });

  it('a person who leaves after the last piece, before finish, never reaches finish', async () => {
    const ctl = new AbortController(); const m = mainComputer(fileOf(100)); const { s, log } = saver();
    (s.piece as ReturnType<typeof vi.fn>).mockImplementation(async () => { ctl.abort(); });
    expect(await run(m, s, ctl.signal)).toEqual({ ok: false, why: 'failed' });
    expect(log).not.toContain('finish');
  });

  it('the piece length and the address', () => {
    expect([pieceLength(PIECE_BYTES * 2 + 17, 0), pieceLength(PIECE_BYTES * 2 + 17, 2), pieceLength(PIECE_BYTES, 0)]).toEqual([PIECE_BYTES, 17, PIECE_BYTES]);
    expect(pieceUrl('a/b', 'm?', 0, 4)).toBe('/api/conversations/a%2Fb/messages/m%3F/attachments/0/content?piece=4');
  });
});
