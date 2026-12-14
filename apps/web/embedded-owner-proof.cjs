'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- plain CommonJS on purpose: copied next to Next's standalone server.js and run by the app without a build step */
// story 5152 (AC6, web half) — the OWNERSHIP PROOF of the desktop app's own web server. The app's gateway hands a phone's request to «the web» on a loopback port; before it sends ONE byte of a real
// request on a new connection it asks this door «prove you are the web I started» — `GET /__owner-proof/v1?n=<32 hex>` — and sends nothing else until the answer is right. A stranger that took the port
// first has no key, so it cannot answer, and the phone's cookies and the gateway's own credentials never reach it.
//
// The key: the app creates a new random key for each start of the web and hands it over the channel the app opened to this process (Electron `utilityProcess` → `process.parentPort`; a plain Node child →
// IPC `process.on('message')`) — never an environment variable, an argument or a file. It is held here in memory only and never written to a response, a log or an error text. The FIRST valid message wins:
// a second message (another key) is ignored — a start has one key.
//
// The answer: HMAC-SHA256 over `sprintable-owner-proof/v1 \0 boot_id \0 127.0.0.1 \0 port \0 n` with the key (the same bytes as desktop-electron/src/embedded-server/owner-proof.ts `proofMac`; the known-answer test
// in embedded-owner-proof.test.ts holds both halves to one value), in the header `x-sprintable-owner`, on a 200 with `Content-Length: 0`. `port` is the port this server is REALLY bound to (asked of the server at
// request time), and it must also be the port the app named in the message.
//
// This door does NOT trust the Host guard that wraps it (embedded-host-guard.cjs judges first, but a door that relied on that would be one edit from open): it checks for itself that the connection came in on
// 127.0.0.1, that `Host` is exactly `127.0.0.1:<bound port>`, that the request is a plain GET with exactly one query parameter `n` of 32 lower-case hex digits, and that no browser header (`Origin`,
// `Sec-Fetch-Site`) is present — a page never gets this answer. Everything else — any other path, in any spelling — is not touched here: the request goes on to the next layer as if this file were not there.
//
// Installed FIRST by embedded-entry.cjs (its `message` listener is the first thing the process does: a message that arrives before a late listener is lost by a Node child).
const http = require('node:http');
const crypto = require('node:crypto');

const PROOF_PATH = '/__owner-proof/v1';
const PROOF_LABEL = 'sprintable-owner-proof/v1';
const PROOF_HEADER = 'x-sprintable-owner';
const HANDSHAKE_TYPE = 'sprintable-owner-proof/v1';
const LOOPBACK = '127.0.0.1';
const INSTALLED = Symbol.for('sprintable.embeddedOwnerProof');
const ANSWERED = Symbol('sprintable.ownerProofAnswered'); // on a socket that has been given its one proof

/** the one message the app sends: `{ type, key (64 lower-case hex = 32 bytes), boot_id (printable, 1..128), port (1..65535) }` — anything else is no message of ours */
function parseHandshake(m) {
  if (!m || typeof m !== 'object' || m.type !== HANDSHAKE_TYPE) return null;
  if (typeof m.key !== 'string' || !/^[0-9a-f]{64}$/.test(m.key)) return null;
  if (typeof m.boot_id !== 'string' || !/^[\x21-\x7e]{1,128}$/.test(m.boot_id)) return null;
  if (!Number.isInteger(m.port) || m.port < 1 || m.port > 65535) return null;
  return { key: Buffer.from(m.key, 'hex'), bootId: m.boot_id, port: m.port };
}

/** the answer's value (same bytes as the app's `proofMac`) */
function proofMac(key, bootId, localAddress, port, nonce) {
  return crypto.createHmac('sha256', key).update(`${PROOF_LABEL}\0${bootId}\0${localAddress}\0${port}\0${nonce}`, 'utf8').digest('hex');
}

function finish(res, status) {
  res.statusCode = status;
  res.setHeader('Content-Length', '0');
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

/** `proc` = the process to listen on (tests pass a fake with `parentPort` / `send` / `on`) */
function install(env = process.env, target = http.Server.prototype, proc = process) {
  if (env['SPRINTABLE_EMBEDDED'] !== '1') return false;
  if (target[INSTALLED]) return true;
  let held = null; // { key, bootId, port } — set once, by the first valid message

  // THE FIRST THING: listen. (Both channels; whichever the app opened is the one that speaks.)
  const accept = (m) => { if (held === null) { const h = parseHandshake(m); if (h !== null) held = h; } };
  if (proc.parentPort && typeof proc.parentPort.on === 'function') proc.parentPort.on('message', (e) => accept(e && e.data));
  if (typeof proc.send === 'function' && typeof proc.on === 'function') proc.on('message', accept);

  const original = target.emit;
  target.emit = function ownerProofEmit(event, ...args) {
    if (event === 'request' && args[0] && args[1] && typeof args[0].url === 'string') {
      const req = args[0];
      const q = req.url.indexOf('?');
      if ((q < 0 ? req.url : req.url.slice(0, q)) === PROOF_PATH) {
        try { answer(this, req, args[1], held); } catch { try { if (!args[1].headersSent) finish(args[1], 500); else args[1].destroy(); } catch { /* the connection is gone */ } }
        return true;
      }
    }
    return original.call(this, event, ...args);
  };
  target[INSTALLED] = true;
  return true;
}

function answer(server, req, res, held) {
  if (held === null) return finish(res, 503); // no key yet (the message has not come, or never will): nothing is proved
  const bound = typeof server.address === 'function' ? server.address() : null;
  const port = bound && typeof bound === 'object' && typeof bound.port === 'number' ? bound.port : 0;
  const local = req.socket && req.socket.localAddress;
  if (req.method !== 'GET') return finish(res, 405);
  if (port === 0 || port !== held.port || local !== LOOPBACK || req.headers['host'] !== `${LOOPBACK}:${port}`) return finish(res, 400);
  if (req.headers['origin'] !== undefined || req.headers['sec-fetch-site'] !== undefined) return finish(res, 403);
  // the gateway's challenge is ONE exact shape: HTTP/1.1 and ONE header, `Host` — so a request with a second Host (Node keeps the first), a credential, a body header or any other header is not the gateway and gets no proof
  const raw = req.rawHeaders;
  if (req.httpVersion !== '1.1' || !Array.isArray(raw) || raw.length !== 2 || String(raw[0]).toLowerCase() !== 'host') return finish(res, 400);
  const m = /^\/__owner-proof\/v1\?n=([0-9a-f]{32})$/.exec(req.url);
  if (!m) return finish(res, 400);
  // ONE proof per connection (the gateway asks once on a new connection, then sends its real request on it): a second challenge on a connection that has been answered is not the gateway
  if (req.socket[ANSWERED] === true) return finish(res, 400);
  req.socket[ANSWERED] = true;
  res.setHeader(PROOF_HEADER, proofMac(held.key, held.bootId, LOOPBACK, port, m[1]));
  finish(res, 200);
}

module.exports = { install, parseHandshake, proofMac, PROOF_PATH, HANDSHAKE_TYPE };
