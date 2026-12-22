// story #5223 — a backend called straight over `http://` is uvicorn, which closes an idle connection after 5 s and never announces it. If the web server keeps
// the connection longer, a POST sent as it closes never reaches the backend (503). These cells check the ORDER — the web server closes first — on real sockets,
// not the odds of hitting the few-millisecond window. uvicorn's own number is pinned in backend/tests/test_5223_web_closes_idle_backend_connection_first.py.
import { afterEach, describe, expect, it } from 'vitest';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Agent } from 'undici';

import { BFF_DIRECT_KEEPALIVE_MS, BFF_KEEPALIVE_MAX_MS, BFF_KEEPALIVE_MS, backendIdleOptions, createBffDispatcher } from './server-dispatcher';

const UVICORN_IDLE_CLOSE_MS = 5_000;
const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });

/** answers like uvicorn (no `Keep-Alive` hint unless `hint` is given) and closes an idle connection 5 s after each answer. Says who closed each connection first. */
async function uvicornLike(hint = '') {
  const firstToClose: Promise<'web' | 'backend'>[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    let idle: NodeJS.Timeout | undefined;
    firstToClose.push(new Promise((resolve) => {
      socket.on('data', () => {
        clearTimeout(idle);
        socket.write(`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\n${hint}\r\n{}`);
        // both ends share this process: after a long pause both timers are due at once, so a close by the web side gets a moment to arrive first
        idle = setTimeout(() => { idle = setTimeout(() => { resolve('backend'); socket.end(); }, 100); }, UVICORN_IDLE_CLOSE_MS);
      });
      socket.on('end', () => { clearTimeout(idle); resolve('web'); });
    }));
    socket.on('error', () => undefined);
    socket.on('close', () => { clearTimeout(idle); sockets.delete(socket); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => new Promise<void>((r) => { server.close(() => r()); for (const s of sockets) s.destroy(); }));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, firstToClose };
}

const post = async (agent: Agent, origin: string) => {
  const res = await agent.request({ origin, path: '/api/v2/agents', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  await res.body.text();
};

describe('an http:// backend: the web server closes an idle connection before the backend does', () => {
  it('after a POST, and again after the connection was used a second time', async () => {
    const backend = await uvicornLike();
    const agent = createBffDispatcher(backend.url);
    cleanups.push(() => agent.destroy());
    await post(agent, backend.url);
    await new Promise((r) => setTimeout(r, 200)); // undici marks the connection free a moment after the answer ends
    await post(agent, backend.url);
    expect(backend.firstToClose).toHaveLength(1); // the second POST went down the same connection, so it is still reused while warm
    expect(await backend.firstToClose[0]).toBe('web');
  }, 20_000);

  it('also when the answer carries a longer `Keep-Alive` hint', async () => {
    const backend = await uvicornLike('keep-alive: timeout=60\r\n');
    const agent = createBffDispatcher(backend.url);
    cleanups.push(() => agent.destroy());
    await post(agent, backend.url);
    expect(await backend.firstToClose[0]).toBe('web');
  }, 20_000);
});

describe('which backends get the short idle time', () => {
  it.each(['http://127.0.0.1:8000', 'http://backend:8000', 'http://localhost:8000/'])('%s: uvicorn answers directly', (url) => {
    expect(backendIdleOptions(url)).toEqual({ keepAliveTimeout: BFF_DIRECT_KEEPALIVE_MS, keepAliveMaxTimeout: BFF_DIRECT_KEEPALIVE_MS });
  });

  it.each(['https://backend.example.run.app', 'https://api.example.com/'])('%s: a front end holds the connection, so it keeps 60 s', (url) => {
    expect(backendIdleOptions(url)).toEqual({ keepAliveTimeout: BFF_KEEPALIVE_MS, keepAliveMaxTimeout: BFF_KEEPALIVE_MAX_MS });
  });

  it('an address that cannot be read keeps the general value', () => {
    expect(backendIdleOptions('').keepAliveTimeout).toBe(BFF_KEEPALIVE_MS);
  });
});
