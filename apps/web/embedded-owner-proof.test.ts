// story 5152 (AC6, web half) — the ownership proof of the desktop app's own web server (embedded-owner-proof.cjs). Real http servers and raw sockets: what is asserted is what the wire does.
//  · before the key: 503 · with the key: the HMAC the app computes (one known-answer value held by BOTH repos) · the key never leaves (no response, no log)
//  · the door checks for itself: loopback address · Host exactly 127.0.0.1:<bound port> · a plain GET with one `n` of 32 lower-case hex · no browser header
//  · every other path goes on to the next layer untouched · the first valid message wins · both channels (utilityProcess `parentPort`, Node IPC)
//  · a REAL child started the way the app starts it: the key sent right after the spawn is not lost, and the Host guard still judges first
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require_ = createRequire(import.meta.url);
const proof = require_('./embedded-owner-proof.cjs') as {
  install: (env?: Record<string, string | undefined>, target?: unknown, proc?: unknown) => boolean;
  parseHandshake: (m: unknown) => { key: Buffer; bootId: string; port: number } | null;
  proofMac: (key: Buffer, bootId: string, localAddress: string, port: number, nonce: string) => string;
  PROOF_PATH: string;
  HANDSHAKE_TYPE: string;
};

const KEY_HEX = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join(''); // 000102…1f
const BOOT = 'boot-1';
const NONCE = '0123456789abcdef0123456789abcdef';
/** the SAME value is pinned in the app's repo (desktop-electron/test/owner-proof-web-vector-5152.test.ts) — change one half and the other half's test is red */
const KNOWN_ANSWER = 'c01aeaeacd74825b75d4eb41947d731446e1bb029787c3620d323dd40c34ad1c'; // key 000102…1f · boot-1 · 127.0.0.1 · 4321 · NONCE
const expected = (port: number, nonce = NONCE, key = KEY_HEX, boot = BOOT): string => createHmac('sha256', Buffer.from(key, 'hex')).update(['sprintable-owner-proof/v1', boot, '127.0.0.1', String(port), nonce].join('\0'), 'utf8').digest('hex');
const message = (port: number, over: Record<string, unknown> = {}) => ({ type: 'sprintable-owner-proof/v1', key: KEY_HEX, boot_id: BOOT, port, ...over });

interface Reply { status: number; headers: Record<string, string>; rawHead: string; rest: string }
/** sends exactly these bytes and reads until the peer closes or the head + its body are in (the door answers with Content-Length 0 — or the next layer's reply) */
function raw(port: number, bytes: string, ms = 1500): Promise<Reply> {
  return new Promise((resolveReply, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(bytes));
    let buf = '';
    const done = () => {
      s.destroy();
      const end = buf.indexOf('\r\n\r\n');
      const head = end < 0 ? buf : buf.slice(0, end);
      const lines = head.split('\r\n');
      const headers: Record<string, string> = {};
      for (const l of lines.slice(1)) { const i = l.indexOf(':'); if (i > 0) headers[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim(); }
      resolveReply({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(lines[0] ?? '')?.[1] ?? 0), headers, rawHead: head, rest: end < 0 ? '' : buf.slice(end + 4) });
    };
    const t = setTimeout(done, ms);
    s.on('data', (d) => { buf += d.toString('latin1'); const end = buf.indexOf('\r\n\r\n'); if (end >= 0) { const m = /content-length:\s*(\d+)/i.exec(buf.slice(0, end)); if (m && buf.length >= end + 4 + Number(m[1])) { clearTimeout(t); done(); } } });
    s.on('error', (e) => { clearTimeout(t); reject(e); });
    s.on('close', () => { clearTimeout(t); done(); });
  });
}
const challenge = (port: number, n = NONCE, host = `127.0.0.1:${port}`, extra = '', method = 'GET', url = `${proof.PROOF_PATH}?n=${n}`) => raw(port, `${method} ${url} HTTP/1.1\r\nHost: ${host}\r\n${extra}\r\n`);

interface Rig { port: number; hits: string[]; proc: EventEmitter & { parentPort: EventEmitter; send: () => void }; close: () => Promise<void> }
const rigs: Rig[] = [];
/** a server class of its own (the door is installed on ITS prototype, not on every http server of the test run) */
async function rig(env: Record<string, string | undefined> = { SPRINTABLE_EMBEDDED: '1' }): Promise<Rig> {
  class OwnServer extends http.Server {}
  const hits: string[] = [];
  const server = new OwnServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.statusCode = 200; res.end('next'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as net.AddressInfo).port;
  const proc = Object.assign(new EventEmitter(), { parentPort: new EventEmitter(), send: () => undefined });
  proof.install(env, OwnServer.prototype, proc);
  const r: Rig = { port, hits, proc, close: () => new Promise((res) => { server.closeAllConnections(); server.close(() => res()); }) };
  rigs.push(r);
  return r;
}
const give = (r: Rig, m: unknown, how: 'ipc' | 'parentPort' = 'ipc'): void => { if (how === 'ipc') r.proc.emit('message', m); else r.proc.parentPort.emit('message', { data: m, ports: [] }); };
afterEach(async () => { while (rigs.length) await (rigs.pop() as Rig).close(); vi.restoreAllMocks(); });

describe('the app and the web agree on the answer (story 5152)', () => {
  it('one known-answer value: key 000102…1f · boot-1 · 127.0.0.1 · 4321 · a fixed nonce', () => {
    expect(proof.proofMac(Buffer.from(KEY_HEX, 'hex'), BOOT, '127.0.0.1', 4321, NONCE)).toBe(KNOWN_ANSWER);
  });
  it('the handshake is read strictly: only the exact shape is a message of the app', () => {
    expect(proof.parseHandshake(message(4321))).toEqual({ key: Buffer.from(KEY_HEX, 'hex'), bootId: BOOT, port: 4321 });
    for (const bad of [null, undefined, 'x', 7, {}, message(4321, { type: 'other' }), message(4321, { type: undefined }), message(4321, { key: KEY_HEX.toUpperCase() }), message(4321, { key: KEY_HEX.slice(2) }), message(4321, { key: `${KEY_HEX}00` }), message(4321, { key: Buffer.from(KEY_HEX, 'hex') }),
      message(4321, { boot_id: '' }), message(4321, { boot_id: 'has space' }), message(4321, { boot_id: 'x'.repeat(129) }), message(4321, { boot_id: 5 }), message(0), message(65536), message(1.5), message(-1), message('4321' as unknown as number), message(4321, { port: null })]) {
      expect(proof.parseHandshake(bad)).toBeNull();
    }
  });
});

describe('the door answers for the key it was given (story 5152)', () => {
  it('before any key: 503 and no proof header — nothing is proved', async () => {
    const r = await rig();
    const a = await challenge(r.port);
    expect(a.status).toBe(503);
    expect(a.headers['x-sprintable-owner']).toBeUndefined();
    expect(r.hits).toEqual([]); // the challenge never reaches the next layer
  });

  it('with the key: 200, Content-Length 0, one proof header with the HMAC of THIS server\'s port and the nonce asked — on either channel', async () => {
    for (const how of ['ipc', 'parentPort'] as const) {
      const r = await rig();
      give(r, message(r.port), how);
      const a = await challenge(r.port);
      expect(a.status).toBe(200);
      expect(a.headers['content-length']).toBe('0');
      expect(a.headers['x-sprintable-owner']).toBe(expected(r.port));
      expect(a.rest).toBe('');
      expect(a.rawHead.length).toBeLessThanOrEqual(1024); // the app refuses a longer head
      for (const banned of ['set-cookie', 'transfer-encoding', 'upgrade']) expect(a.headers[banned]).toBeUndefined();
      expect(r.hits).toEqual([]);
      // another nonce, another answer; each challenge is on a new connection (the app asks once per connection)
      const b = await challenge(r.port, 'f'.repeat(32));
      expect(b.headers['x-sprintable-owner']).toBe(expected(r.port, 'f'.repeat(32)));
      expect(b.headers['x-sprintable-owner']).not.toBe(a.headers['x-sprintable-owner']);
    }
  });

  it('the key never appears in an answer, a log or a console line', async () => {
    const spies = [vi.spyOn(process.stdout, 'write'), vi.spyOn(process.stderr, 'write'), vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')];
    const r = await rig();
    give(r, message(r.port));
    const seen = [await challenge(r.port), await challenge(r.port, 'zz'), await challenge(r.port, NONCE, 'evil.example'), await challenge(r.port, NONCE, undefined, '', 'POST')];
    const spellings = [KEY_HEX, Buffer.from(KEY_HEX, 'hex').toString('base64'), Buffer.from(KEY_HEX, 'hex').toString('base64url'), Buffer.from(KEY_HEX, 'hex').toString('latin1'), Buffer.from(KEY_HEX, 'hex').reverse().toString('hex')];
    for (const a of seen) for (const k of spellings) expect(`${a.rawHead}${a.rest}`).not.toContain(k);
    for (const s of spies) for (const k of spellings) expect(JSON.stringify(s.mock.calls)).not.toContain(k);
    const src = readFileSync(resolve(__dirname, 'embedded-owner-proof.cjs'), 'utf8').replace(/\/\/.*$/gm, '');
    expect(src).not.toMatch(/console\.|process\.std(out|err)|writeFile|appendFile|\.write\(/); // the file cannot print or save anything
  });

  it('the door checks for itself — a wrong Host, port, method, query or a browser header gets no proof', async () => {
    const r = await rig();
    give(r, message(r.port));
    const none = async (a: Promise<Reply>, status: number) => { const x = await a; expect(x.status).toBe(status); expect(x.headers['x-sprintable-owner']).toBeUndefined(); };
    await none(challenge(r.port, NONCE, `localhost:${r.port}`), 400);
    await none(challenge(r.port, NONCE, '127.0.0.1'), 400);
    await none(challenge(r.port, NONCE, `127.0.0.1:${r.port + 1}`), 400);
    await none(challenge(r.port, NONCE, `127.0.0.1:${r.port}.evil.example`), 400);
    await none(challenge(r.port, NONCE, `[::1]:${r.port}`), 400);
    await none(challenge(r.port, NONCE, 'evil.example'), 400);
    await none(challenge(r.port, NONCE, undefined, '', 'POST'), 405);
    await none(challenge(r.port, NONCE, undefined, '', 'HEAD'), 405);
    await none(challenge(r.port, NONCE, undefined, 'Origin: http://evil.example\r\n'), 403);
    await none(challenge(r.port, NONCE, undefined, 'Sec-Fetch-Site: same-origin\r\n'), 403);
    for (const n of ['', 'abc', NONCE.slice(1), `${NONCE}0`, NONCE.toUpperCase(), `${NONCE.slice(1)}g`, `${NONCE}&x=1`, `${NONCE}&n=${NONCE}`, `${NONCE}%20`]) await none(challenge(r.port, n), 400);
    await none(challenge(r.port, NONCE, undefined, '', 'GET', `${proof.PROOF_PATH}`), 400); // no query
    await none(challenge(r.port, NONCE, undefined, '', 'GET', `${proof.PROOF_PATH}?x=${NONCE}`), 400);
    await none(challenge(r.port, NONCE, undefined, '', 'GET', `${proof.PROOF_PATH}?n=${NONCE}#frag`), 400);
    // the challenge is ONE exact shape (HTTP/1.1 · the Host header and nothing else): anything more is not the gateway
    await none(raw(r.port, `GET ${proof.PROOF_PATH}?n=${NONCE} HTTP/1.0\r\nHost: 127.0.0.1:${r.port}\r\n\r\n`), 400);
    await none(raw(r.port, `GET ${proof.PROOF_PATH}?n=${NONCE} HTTP/1.1\r\nHost: 127.0.0.1:${r.port}\r\nHost: evil.example\r\n\r\n`), 400); // Node keeps the FIRST Host: a second one must not be let through
    await none(raw(r.port, `GET ${proof.PROOF_PATH}?n=${NONCE} HTTP/1.1\r\nHost: evil.example\r\nHost: 127.0.0.1:${r.port}\r\n\r\n`), 400);
    for (const extra of ['Cookie: session=secret\r\n', 'Authorization: Bearer x\r\n', 'X-Org-Id: o\r\n', 'Content-Length: 0\r\n', 'Connection: close\r\n', 'User-Agent: x\r\n']) await none(challenge(r.port, NONCE, undefined, extra), 400);
    expect(r.hits).toEqual([]);
  });

  it('ONE proof per connection: a second challenge on a connection that was answered (keep-alive · pipelined) gets none', async () => {
    const r = await rig();
    give(r, message(r.port));
    const one = `GET ${proof.PROOF_PATH}?n=${NONCE} HTTP/1.1\r\nHost: 127.0.0.1:${r.port}\r\n\r\n`;
    const text = await new Promise<string>((res, rej) => {
      const s = net.connect(r.port, '127.0.0.1', () => s.write(one + one.replace(NONCE, 'f'.repeat(32))));
      let buf = ''; const t = setTimeout(() => { s.destroy(); res(buf); }, 1500);
      s.on('data', (d) => { buf += d.toString('latin1'); if ((buf.match(/HTTP\/1\.1 \d{3}/g) ?? []).length >= 2) { clearTimeout(t); s.destroy(); res(buf); } });
      s.on('error', (e) => { clearTimeout(t); rej(e); });
    });
    expect(text.match(/x-sprintable-owner:/gi)).toHaveLength(1); // the first answered
    expect(text).toContain('HTTP/1.1 200');
    expect(text).toContain('HTTP/1.1 400'); // the second did not
  });

  it('a challenge in the absolute form (a full URL as the target) is not the proof path: it goes on to the next layer and gets no proof', async () => {
    const r = await rig();
    give(r, message(r.port));
    const a = await challenge(r.port, NONCE, undefined, '', 'GET', `http://127.0.0.1:${r.port}${proof.PROOF_PATH}?n=${NONCE}`);
    expect(a.headers['x-sprintable-owner']).toBeUndefined();
    expect(r.hits).toHaveLength(1);
  });

  it('a message that names another port than the one this server is bound to proves nothing', async () => {
    const r = await rig();
    give(r, message(r.port === 65535 ? 65534 : r.port + 1));
    const a = await challenge(r.port);
    expect(a.status).toBe(400);
    expect(a.headers['x-sprintable-owner']).toBeUndefined();
  });

  it('every other path goes on to the next layer, in any spelling, and gets no proof header', async () => {
    const r = await rig();
    give(r, message(r.port));
    const paths = ['/', '/__owner-proof/v1/', '/__owner-proof/v1/x', '/__owner-proof/v2', '/__owner-proof/v10', '/__owner-proof', '/__OWNER-PROOF/V1', '/%5f%5fowner-proof/v1', '/__owner-proof/v1/?n=' + NONCE, '//__owner-proof/v1', '/a/../__owner-proof/v1', '/api/v2/anything'];
    for (const p of paths) {
      const a = await raw(r.port, `GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${r.port}\r\n\r\n`);
      expect(a.status, p).toBe(200);
      expect(a.headers['x-sprintable-owner'], p).toBeUndefined();
    }
    expect(r.hits).toEqual(paths.map((p) => `GET ${p}`));
  });

  it('the first valid message wins — a later key, or anything that is not the message, changes nothing', async () => {
    const r = await rig();
    for (const junk of [null, 'hello', { type: 'other' }, message(r.port, { key: 'zz' }), message(r.port, { port: 'x' })]) give(r, junk);
    expect((await challenge(r.port)).status).toBe(503); // junk is no key
    give(r, message(r.port));
    const OTHER = 'ff'.repeat(32);
    give(r, message(r.port, { key: OTHER, boot_id: 'boot-2' }), 'parentPort');
    give(r, message(r.port, { key: OTHER, boot_id: 'boot-2' }));
    const a = await challenge(r.port);
    expect(a.headers['x-sprintable-owner']).toBe(expected(r.port));
    expect(a.headers['x-sprintable-owner']).not.toBe(expected(r.port, NONCE, OTHER, 'boot-2'));
  });

  it('without SPRINTABLE_EMBEDDED=1 it does nothing: no listener, no wrapped emit', async () => {
    const r = await rig({});
    expect(r.proc.listenerCount('message')).toBe(0);
    expect(r.proc.parentPort.listenerCount('message')).toBe(0);
    give(r, message(r.port));
    const a = await challenge(r.port);
    expect(a.status).toBe(200); expect(a.headers['x-sprintable-owner']).toBeUndefined(); expect(r.hits).toEqual([`GET ${proof.PROOF_PATH}?n=${NONCE}`]); // plain next layer
  });
});

describe('the entry installs it first, and a real child keeps the key it was sent right after the spawn (story 5152)', () => {
  it('structure: the ownership proof is the first thing the entry loads — before the relay, the Host guard and server.js', () => {
    const src = readFileSync(resolve(__dirname, 'embedded-entry.cjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const order = ['./embedded-owner-proof.cjs', './embedded-api-relay.cjs', './embedded-host-guard.cjs', './server.js'].map((f) => src.indexOf(`require('${f}')`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(src.indexOf('require(')).toBe(order[0]); // nothing is required before it
    expect(src).toMatch(/require\('\.\/embedded-owner-proof\.cjs'\)\.install\(\);/);
  });

  const children: Array<() => void> = [];
  afterEach(() => { while (children.length) (children.pop() as () => void)(); });
  async function freePort(): Promise<number> { return await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); }); }

  it('the REAL entry started as a Node child with an IPC channel: `child.send` the line after `spawn` is answered correctly; the Host guard still comes first; a plain request reaches the web', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'owner-proof-5152-'));
    children.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const f of ['embedded-entry.cjs', 'embedded-host-guard.cjs', 'embedded-api-relay.cjs', 'embedded-owner-proof.cjs']) copyFileSync(resolve(__dirname, f), join(dir, f));
    // a stand-in for Next's server.js: it listens on PORT and answers «next»; it is slow to start on purpose (a late `listen` must not lose the key)
    writeFileSync(join(dir, 'server.js'), "const http=require('node:http');setTimeout(()=>{http.createServer((q,r)=>r.end('next')).listen(Number(process.env.PORT),'127.0.0.1',()=>console.log('LISTENING'));},300);\n");
    const port = await freePort();
    const child = spawn(process.execPath, [join(dir, 'embedded-entry.cjs')], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] as ['ignore', 'pipe', 'pipe', 'ipc'], env: { PATH: process.env['PATH'] ?? '', SPRINTABLE_EMBEDDED: '1', PORT: String(port) } as unknown as NodeJS.ProcessEnv });
    children.push(() => child.kill('SIGKILL'));
    child.send(message(port)); // right after the spawn — before the child has run a line
    let out = '';
    child.stdout?.on('data', (d) => { out += d.toString(); });
    let err = '';
    child.stderr?.on('data', (d) => { err += d.toString(); });
    const t0 = Date.now();
    while (!out.includes('LISTENING')) { if (Date.now() - t0 > 8000) throw new Error(`the child did not start: ${err}`); await new Promise((r) => setTimeout(r, 25)); }
    const ok = await challenge(port);
    expect(ok.status).toBe(200);
    expect(ok.headers['x-sprintable-owner']).toBe(expected(port));
    const wrongHost = await challenge(port, NONCE, 'evil.example');
    expect(wrongHost.status).toBe(400); // the Host guard judged first (its own text)
    expect(wrongHost.headers['x-sprintable-owner']).toBeUndefined();
    const page = await raw(port, `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
    expect(page.status).toBe(200); expect(page.rest).toBe('next');
    expect(out + err).not.toContain(KEY_HEX);
  }, 20_000);

  it('the same child without any message answers 503 — a start that was never handed a key proves nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'owner-proof-5152-'));
    children.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const f of ['embedded-entry.cjs', 'embedded-host-guard.cjs', 'embedded-api-relay.cjs', 'embedded-owner-proof.cjs']) copyFileSync(resolve(__dirname, f), join(dir, f));
    writeFileSync(join(dir, 'server.js'), "const http=require('node:http');http.createServer((q,r)=>r.end('next')).listen(Number(process.env.PORT),'127.0.0.1',()=>console.log('LISTENING'));\n");
    const port = await freePort();
    const child = spawn(process.execPath, [join(dir, 'embedded-entry.cjs')], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] as ['ignore', 'pipe', 'pipe', 'ipc'], env: { PATH: process.env['PATH'] ?? '', SPRINTABLE_EMBEDDED: '1', PORT: String(port) } as unknown as NodeJS.ProcessEnv });
    children.push(() => child.kill('SIGKILL'));
    let out = '';
    child.stdout?.on('data', (d) => { out += d.toString(); });
    const t0 = Date.now();
    while (!out.includes('LISTENING')) { if (Date.now() - t0 > 8000) throw new Error('the child did not start'); await new Promise((r) => setTimeout(r, 25)); }
    const a = await challenge(port);
    expect(a.status).toBe(503);
    expect(a.headers['x-sprintable-owner']).toBeUndefined();
  }, 20_000);
});
