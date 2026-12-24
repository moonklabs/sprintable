// story 5215 — the bundle is really built here: what the app's window needs of it (it answers `nosniff` and `default-src 'self'`) is read from the files themselves.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const script = path.join(import.meta.dirname, 'build-paired-chat.mjs');
interface Manifest { web_commit: string; entry: string; files: { path: string; content_type: string; bytes: number; sha256: string }[] }
let tmp: string; let out: string; let said: { file: string; bytes: number; sha256: string; files: number }; let manifest: Manifest;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const read = (f: string) => fs.readFileSync(path.join(out, f));

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paired-chat-'));
  out = path.join(tmp, 'one');
  const run = (to: string) => promisify(execFile)(process.execPath, [script, to, '--allow-dirty'], { env: { ...process.env, NODE_ENV: 'production' } });
  const [first] = await Promise.all([run(out), run(path.join(tmp, 'two'))]);
  said = JSON.parse(first.stdout.trim().split('\n').at(-1)!);
  manifest = JSON.parse(read('manifest.json').toString());
}, 120_000);
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('the chat bundle', () => {
  it('manifest.json names every file with its type, size and sha256, and the first page', () => {
    const onDisk = fs.readdirSync(out, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(out, f)).isFile() && f !== 'manifest.json').sort();
    expect(manifest.files.map((f) => f.path)).toEqual(onDisk);
    expect(manifest.web_commit).toMatch(/^[0-9a-f]{40}(-dirty)?$/);
    expect(manifest.entry).toBe('index.html');
    expect(onDisk).toContain(manifest.entry);
    for (const f of manifest.files) {
      const b = read(f.path);
      expect([f.bytes, f.sha256]).toEqual([b.length, sha(b)]);
      expect(f.content_type).toBe({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' }[path.extname(f.path)]);
    }
  });

  it("the page has nothing inline and asks only its own files (the window's policy is default-src 'self')", () => {
    const html = read(manifest.entry).toString();
    expect(html).not.toMatch(/<style|style=|\son\w+=/);
    for (const m of html.matchAll(/<script([^>]*)>([^<]*)/g)) { expect(m[1]).toContain('src="/a/'); expect(m[2]).toBe(''); }
    for (const m of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) expect(manifest.files.map((f) => f.path)).toContain(m[1]);
    const css = manifest.files.filter((f) => f.content_type.startsWith('text/css')).map((f) => read(f.path).toString()).join('');
    const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(manifest.files.map((f) => `/${f.path}`)).toContain(u);
  });

  it('every picture of the web a script of these screens names is inside (a missing one is a broken picture beside a name)', () => {
    const have = new Set(manifest.files.map((f) => `/${f.path}`));
    const named = new Set(manifest.files.filter((f) => f.path.endsWith('.js')).flatMap((f) => [...read(f.path).toString().matchAll(/["'`](\/[\w./-]+\.(?:png|jpe?g|svg|webp|gif|ico))["'`]/g)].map((m) => m[1]!)));
    expect([...named].filter((n) => n.startsWith('/connector-icons/')).length).toBeGreaterThan(0);
    const NOT_DRAWN = ['/favicon.ico', '/icon.svg']; // the picture of a system notification the bell raises (no bell here) · a word in a source note
    expect([...named].filter((n) => !have.has(n) && !NOT_DRAWN.includes(n))).toEqual([]);
  });

  it('no server module is inside', () => {
    for (const f of manifest.files.filter((x) => x.path.endsWith('.js'))) expect(read(f.path).toString()).not.toMatch(/(?:from|import)\s*\(?["']node:/);
  });

  it('the archive holds those files, its printed size and sha256 are its own, and a second build makes the same bytes', () => {
    const tgz = fs.readFileSync(`${out}.tgz`);
    expect([said.bytes, said.sha256, said.files]).toEqual([tgz.length, sha(tgz), manifest.files.length]);
    const names = execFileSync('tar', ['tzf', `${out}.tgz`], { encoding: 'utf8' }).trim().split('\n').sort();
    expect(names).toEqual(['manifest.json', ...manifest.files.map((f) => f.path)].sort());
    expect(sha(fs.readFileSync(path.join(tmp, 'two.tgz')))).toBe(said.sha256);
  });

  /** every file under a folder, with its bytes and its modification time (so a rewrite with the same bytes is seen too) */
  const snapshot = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).sort().map((n) => {
    const full = path.join(dir, n); const st = fs.statSync(full, { bigint: true });
    return { n, dir: st.isDirectory(), mtime: st.mtimeNs, bytes: st.isDirectory() ? '' : sha(fs.readFileSync(full)) };
  });
  /** the whole contract of the stop: exit 2 · nothing on stdout · stderr is exactly one line (one newline, no blank lines) that names the path, says delete it and its .tgz, and run again */
  const expectStop = (r: { status: number | null; stdout: string; stderr: string }, target: string) => {
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr.endsWith('\n')).toBe(true);
    const lines = r.stderr.slice(0, -1).split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(target);
    expect(lines[0]).toMatch(/delete it/);
    expect(lines[0]).toContain(`${target}.tgz`);
    expect(lines[0]).toMatch(/run again/);
  };

  it('stops on a folder that already holds something: exit 2, one line that names the folder and says delete and run again, nothing written, nothing printed on stdout', () => {
    const before = { files: snapshot(out), archive: fs.readFileSync(`${out}.tgz`), archiveMtime: fs.statSync(`${out}.tgz`, { bigint: true }).mtimeNs };
    const r = spawnSync(process.execPath, [script, out, '--allow-dirty'], { encoding: 'utf8' });
    expectStop(r, out);
    // (nothing of the old build was touched — bytes AND modification times — and nothing new was written into it)
    expect(snapshot(out)).toEqual(before.files);
    expect(fs.readFileSync(`${out}.tgz`).equals(before.archive)).toBe(true);
    expect(fs.statSync(`${out}.tgz`, { bigint: true }).mtimeNs).toBe(before.archiveMtime);
  });

  it('stops the same way when the out path is a file, not a folder', () => {
    const file = path.join(tmp, 'a-file');
    fs.writeFileSync(file, 'x');
    const before = fs.statSync(file, { bigint: true }).mtimeNs;
    const r = spawnSync(process.execPath, [script, file, '--allow-dirty'], { encoding: 'utf8' });
    expectStop(r, file);
    expect(fs.readFileSync(file, 'utf8')).toBe('x');
    expect(fs.statSync(file, { bigint: true }).mtimeNs).toBe(before);
    expect(fs.existsSync(`${file}.tgz`)).toBe(false);
  });
});
