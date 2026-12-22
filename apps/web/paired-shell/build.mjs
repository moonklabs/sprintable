// node paired-shell/build.mjs <out folder> — bundles the web's chat pages into plain files, and says how big they are.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs'; import path from 'node:path'; import { gzipSync } from 'node:zlib'; import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process';
const here = import.meta.dirname; const web = path.dirname(here); const out = path.resolve(process.argv[2]); const t0 = Date.now();
if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error('the out folder is not empty');
fs.mkdirSync(out, { recursive: true });
const shim = { 'next/navigation': 'navigation.ts', 'next/link': 'link.tsx', 'next/image': 'image.tsx', 'next/script': 'script.tsx' };
const r = await build({
  entryPoints: { app: path.join(here, 'main.tsx') }, outdir: path.join(out, 'a'), bundle: true, splitting: true, format: 'esm', platform: 'browser', target: 'es2022', jsx: 'automatic', minify: true, metafile: true,
  tsconfig: path.join(web, 'tsconfig.json'), entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]', logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.invalid"', 'process.env': '{}' },
  plugins: [{ name: 'next', setup(b) { b.onResolve({ filter: /^next\/(navigation|link|image|script)$/ }, (a) => ({ path: path.join(here, 'shims', shim[a.path]) })); } }],
});
const inputs = Object.keys(r.metafile.inputs).map((f) => path.resolve(f)); const own = inputs.filter((f) => f.startsWith(path.join(web, 'src')));
const req = createRequire(fs.realpathSync(path.join(web, 'node_modules/@tailwindcss/postcss/package.json')));
const postcss = req('postcss'); const tw = req('@tailwindcss/postcss');
const cssFile = path.join(web, 'src/app/globals.css'); const line = '@import "tailwindcss";'; const css = fs.readFileSync(cssFile, 'utf8');
if (!css.includes(line)) throw new Error('globals.css has no plain tailwind import');
const sources = [...own.filter((f) => /\.tsx?$/.test(f)), path.join(here, 'main.tsx')].map((f) => `@source ${JSON.stringify(path.relative(path.dirname(cssFile), f))};`).join('\n');
const done = await postcss([(tw.default ?? tw)({ base: web, optimize: { minify: true } })]).process(css.replace(line, `@import "tailwindcss" source(none);`) + '\n' + sources, { from: cssFile });
const h = (b) => createHash('sha256').update(b).digest('hex'); const cssName = `a/app-${h(done.css).slice(0, 8)}.css`; fs.writeFileSync(path.join(out, cssName), done.css);
fs.cpSync(path.join(web, 'public/fonts'), path.join(out, 'fonts'), { recursive: true });
const entry = path.relative(out, path.resolve(Object.entries(r.metafile.outputs).find(([, o]) => o.entryPoint?.endsWith('main.tsx'))[0]));
fs.writeFileSync(path.join(out, 'index.html'), `<!doctype html><html class="h-full"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/${cssName}"></head><body class="h-full"><div id="root"></div><script type="module" src="/${entry}"></script></body></html>`);
const files = fs.readdirSync(out, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(out, f)).isFile()).sort(); const size = (f) => fs.readFileSync(path.join(out, f));
const man = { web_commit: execFileSync('git', ['-C', web, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), files: files.map((f) => ({ path: f, bytes: size(f).length, sha256: h(size(f)) })) };
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(man, null, 1)); fs.writeFileSync(out + '.meta.json', JSON.stringify(r.metafile));
const sum = (re) => { const l = files.filter((f) => re.test(f)); return { n: l.length, bytes: l.reduce((a, f) => a + size(f).length, 0), gz: l.reduce((a, f) => a + gzipSync(size(f)).length, 0), max: Math.max(...l.map((f) => size(f).length)) }; };
console.log(JSON.stringify({ ms: Date.now() - t0, js: sum(/\.js$/), css: sum(/\.css$/), fonts: sum(/woff2$/), all: sum(/./), webFiles: own.length, chatFiles: own.filter((f) => f.includes('/chat')).length, manifest: h(fs.readFileSync(path.join(out, 'manifest.json'))) }, null, 1));
