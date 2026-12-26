// story 5172 — the local-storage route (/api/storage/local/...) is left out of the proxy: the proxy buffers request bodies up to Next's default 10 MB, so a bigger attachment was saved as its
// first 10 MB while the upload answered 200 (5171 gap 3, measured on the Mac copy). The exclusion is exactly that prefix — a neighbour that only shares letters still goes through the proxy.
// Next's own matcher test helper is used (what the server does with `config.matcher`), not a hand-made regex. Removing the exclusion, or widening it to `/api/storage`, turns a case red.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config } from './proxy';

const matches = (path: string): boolean => unstable_doesMiddlewareMatch({ config, url: `https://app.example.com${path}` });

describe('the proxy matcher leaves out exactly the local-storage prefix (story 5172)', () => {
  it('the signed PUT and GET of the local-storage route do not go through the proxy (their bodies are not buffered at 10 MB)', () => {
    for (const path of [
      '/api/storage/local/attachments/t/100mb.bin?exp=1&sig=a',
      '/api/storage/local/avatars/x.png',
      '/api/storage/local/sprintable-memo-attachments/a/b/c.pdf?disposition=attachment',
      '/api/storage/local/a/b',
    ]) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('a neighbour that only shares letters, and the other storage routes, still go through the proxy', () => {
    for (const path of [
      '/api/storage/localx/a/b',
      '/api/storage/local-2/a/b',
      '/api/storage/local',
      '/api/storage/other/a/b',
      '/api/storage',
      '/api/attachments/sign',
      '/storage/local/a/b',
      '/api/v2/stories',
      '/p/board',
    ]) {
      expect(matches(path), path).toBe(true);
    }
  });

  it('the static exclusions are still there', () => {
    for (const path of ['/_next/static/chunk.js', '/_next/image', '/favicon.ico', '/manifest.webmanifest', '/logo.svg']) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('the embedded build keeps its own body limit; nothing here widens it for the other builds (story 5172 · AC4)', () => {
    const src = readFileSync(resolve(__dirname, '..', 'next.config.ts'), 'utf8');
    expect(src).toContain("...(EMBEDDED_BUILD ? { experimental: { proxyClientMaxBodySize: EMBEDDED_PROXY_BODY_LIMIT, isrFlushToDisk: false } } : {}),");
  });
});
