#!/usr/bin/env node
/**
 * story 5215 — the chat screens as plain files, for the window of a SECOND computer (and a phone): no web server is asked for a page.
 *
 *   cd apps/web && node scripts/build-paired-chat.mjs <out folder>
 *
 * makes  <out folder>/            index.html · a/*.js · a/*.css · fonts/* · connector-icons/* · manifest.json
 *        <out folder>.tgz         the same files in one archive (this is what is uploaded)
 * prints one JSON line            { web_commit, entry, files, file, bytes, sha256 }  ← the archive's own name · size · sha256: the values the app's pin takes
 *
 * manifest.json = { web_commit, entry, files: [{ path, content_type, bytes, sha256 }] } — every file but the manifest itself, sorted by path.
 * The out folder must not exist (or be empty) — if it holds anything the script stops with exit code 2 and one line naming the folder (it never writes into an old folder) — and the working tree must be clean: `web_commit` names what is inside. `--allow-dirty` is for tests; the commit then ends in `-dirty`.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const web = path.dirname(import.meta.dirname);
const args = process.argv.slice(2);
const allowDirty = args.includes('--allow-dirty');
const target = args.find((a) => !a.startsWith('--'));
if (!target) { console.error('usage: node scripts/build-paired-chat.mjs <out folder> [--allow-dirty]'); process.exit(2); }
const out = path.resolve(target);
// An old folder must never be mistaken for the new build (its files would carry an old build under the new commit's name): stop, name the folder, say what to do.
if (fs.existsSync(out) && (!fs.statSync(out).isDirectory() || fs.readdirSync(out).length > 0)) {
  console.error(`stop: ${out} already exists and holds files — delete it (and ${out}.tgz) and run again`);
  process.exit(2);
}
const git = (...a) => execFileSync('git', ['-C', web, ...a], { encoding: 'utf8' }).trim();
const dirty = git('status', '--porcelain') !== '';
if (dirty && !allowDirty) { console.error('the working tree has changes: commit them first (web_commit must name what is inside)'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

const CONTENT_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const entryPoint = path.join(web, 'src/paired-chat/main.tsx');
const shims = path.join(web, 'src/paired-chat/shims');
const NEXT = { 'next/navigation': 'navigation.ts', 'next/link': 'link.tsx', 'next/image': 'image.tsx', 'next/script': 'script.tsx' };

// ---- the scripts
const made = await build({
  absWorkingDir: web, entryPoints: { app: entryPoint }, outdir: path.join(out, 'a'), bundle: true, splitting: true, format: 'esm', platform: 'browser', target: 'es2022', jsx: 'automatic', minify: true, metafile: true, logLevel: 'error',
  tsconfig: path.join(web, 'tsconfig.json'), entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]',
  define: {
    'process.env.NODE_ENV': '"production"',
    'process.env.NEXT_PUBLIC_APP_URL': '"https://app.invalid"', // (the code that builds a public address refuses to run without one; nothing on these screens shows such an address)
    'process.env': '{}',
  },
  plugins: [{ name: 'no-next-server', setup(b) { b.onResolve({ filter: /^next\/(navigation|link|image|script)$/ }, (a) => ({ path: path.join(shims, NEXT[a.path]) })); } }],
});
const own = Object.keys(made.metafile.inputs).map((f) => path.resolve(web, f)).filter((f) => f.startsWith(path.join(web, 'src') + path.sep)).sort();
const entryJs = path.relative(out, path.resolve(web, Object.entries(made.metafile.outputs).find(([, o]) => o.entryPoint && path.resolve(web, o.entryPoint) === entryPoint)[0]));

// ---- the styles: globals.css as it is, but only the classes of the files that are really in the bundle
const req = createRequire(fs.realpathSync(path.join(web, 'node_modules/@tailwindcss/postcss/package.json')));
const postcss = req('postcss');
const tailwind = req('@tailwindcss/postcss');
const cssFile = path.join(web, 'src/app/globals.css');
const css = fs.readFileSync(cssFile, 'utf8');
const PLAIN_IMPORT = '@import "tailwindcss";';
if (!css.includes(PLAIN_IMPORT)) throw new Error('globals.css has no plain tailwind import');
const sources = own.filter((f) => /\.tsx?$/.test(f)).map((f) => `@source ${JSON.stringify(path.relative(path.dirname(cssFile), f))};`).join('\n');
const styled = await postcss([(tailwind.default ?? tailwind)({ base: web, optimize: { minify: true } })]).process(`${css.replace(PLAIN_IMPORT, '@import "tailwindcss" source(none);')}\n${sources}`, { from: cssFile });
const cssName = `a/app-${sha256(styled.css).slice(0, 8)}.css`;
fs.writeFileSync(path.join(out, cssName), styled.css);
fs.cpSync(path.join(web, 'public/fonts'), path.join(out, 'fonts'), { recursive: true, filter: (f) => fs.statSync(f).isDirectory() || f.endsWith('.woff2') });
fs.cpSync(path.join(web, 'public/connector-icons'), path.join(out, 'connector-icons'), { recursive: true }); // (the small mark of what an agent runs on)

// ---- the page and the list of files (no inline script or style: the window's policy is `default-src 'self'`)
const ENTRY = 'index.html';
fs.writeFileSync(path.join(out, ENTRY), `<!doctype html><html class="h-full"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Sprintable</title><link rel="stylesheet" href="/${cssName}"></head><body class="h-full"><div id="root"></div><script type="module" src="/${entryJs}"></script></body></html>\n`);
const files = fs.readdirSync(out, { recursive: true }).map((f) => String(f).split(path.sep).join('/')).filter((f) => fs.statSync(path.join(out, f)).isFile()).sort().map((f) => {
  const type = CONTENT_TYPES[path.extname(f)];
  if (!type) throw new Error(`no content type for ${f}`);
  const b = fs.readFileSync(path.join(out, f));
  return { path: f, content_type: type, bytes: b.length, sha256: sha256(b) };
});
const webCommit = git('rev-parse', 'HEAD') + (dirty ? '-dirty' : '');
fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify({ web_commit: webCommit, entry: ENTRY, files }, null, 1)}\n`);

// ---- one archive, the same bytes for the same files (no names, times or owners of this computer in it)
function tarEntry(name, body) {
  if (Buffer.byteLength(name) > 100) throw new Error(`the name is too long for the archive: ${name}`);
  const h = Buffer.alloc(512);
  const put = (at, s) => h.write(s, at, 'latin1');
  put(0, name); put(100, '0000644\0'); put(108, '0000000\0'); put(116, '0000000\0'); put(124, `${body.length.toString(8).padStart(11, '0')}\0`); put(136, '00000000000\0'); put(148, '        '); put(156, '0'); put(257, 'ustar\x0000');
  put(148, `${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `);
  return Buffer.concat([h, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
const archive = gzipSync(Buffer.concat([...['manifest.json', ...files.map((f) => f.path)].map((f) => tarEntry(f, fs.readFileSync(path.join(out, f)))), Buffer.alloc(1024)]), { level: 9 });
fs.writeFileSync(`${out}.tgz`, archive);
console.log(JSON.stringify({ web_commit: webCommit, entry: ENTRY, files: files.length, file: path.basename(`${out}.tgz`), bytes: archive.length, sha256: sha256(archive) }));
