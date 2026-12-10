// [SID:5153 · connect step C1] an INDEPENDENT reader of contracts/wp-handshake-v1.json: written from the file's own text (`normative` · `definitions` · `layout`) with node:crypto only,
// sharing no code with backend/app/services/wp_handshake.py (which builds the file). The computer (desktop-electron) and the phone consume the same file; this is the first consumer and the
// proof that the words in the file are enough to reproduce every byte of it. `node contracts/verify-wp-handshake-v1.mjs` exits 0 and prints «ok <n> checks», or exits 1 naming the first mismatch.
import { createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, createDecipheriv, hkdfSync, verify as ecVerify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const contract = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'wp-handshake-v1.json'), 'utf8'))
let checks = 0
const fail = (msg) => { console.error('MISMATCH: ' + msg); process.exit(1) }
process.on('uncaughtException', (e) => fail(`unexpected ${e && e.word ? 'refusal ' + e.word : e}`))
const same = (what, a, b) => { checks++; if (a !== b) fail(`${what}: ${a} != ${b}`) }
const hex = (b) => Buffer.from(b).toString('hex')
const unhex = (h) => Buffer.from(h, 'hex')
const sha = (...parts) => { const h = createHash('sha256'); for (const p of parts) h.update(p); return h.digest() }
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b }
const L = contract.labels
const lab = (s) => Buffer.from(s, 'ascii')
const P = 2n ** 255n - 19n
const N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551n
const SMALL = new Set([0n, 1n, P - 1n, 325606250916557431795983626356110631294008115727848805560023387167927233504n, 39382357235489614581723060781553021112529911719440698176882885853963445705823n])
const smallOrder = (pt) => {
  if (pt.length !== 32) return true
  let v = 0n
  for (let i = 31; i >= 0; i--) v = (v << 8n) | BigInt(pt[i])
  return SMALL.has((v & ((1n << 255n) - 1n)) % P)
}

class Refused extends Error { constructor(word) { super(word); this.word = word } }

const ecKey = (raw) => {
  if (raw.length !== 65 || raw[0] !== 4) throw new Refused('public_key')
  try { return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' }) } catch { throw new Refused('public_key') }
}
const sigOk = (pubRaw, sig, msg) => {
  if (sig.length !== 64) return false
  const r = BigInt('0x' + hex(sig.subarray(0, 32))), s = BigInt('0x' + hex(sig.subarray(32)))
  if (!(r >= 1n && r < N && s >= 1n && s < N)) return false
  return ecVerify('sha256', msg, { key: ecKey(pubRaw), dsaEncoding: 'ieee-p1363' }, sig)
}

// ---- the layout table: every message is the plain concatenation of fixed-length fields ----
for (const [name, row] of Object.entries(contract.layout)) same(`layout ${name} length`, row.length, row.fields.reduce((a, [, n]) => a + n, 0))

const T1 = (m1) => sha(lab(L.t1), m1)
const T2 = (t1, eH, nH, pubA, pubH, setupId, tsH) => sha(lab(L.t2), t1, eH, nH, sha(pubA), sha(pubH), setupId, u64(tsH))
const T3 = (t2, sigH) => sha(lab(L.t3), t2, sigH)

// the server's look, written again from the text of `definitions` and `normative`
function look(d) {
  const m1 = unhex(d.m1)
  if (m1.length !== contract.layout.M1.length) throw new Refused('m1_length')
  if (m1[0] !== contract.version) throw new Refused('m1_version')
  const f = { pipe: m1.subarray(1, 17), a: m1.subarray(17, 33), gen: m1.readUInt32BE(33), eA: m1.subarray(37, 69), tsA: m1.readBigUInt64BE(101), x: m1.subarray(109, 141) }
  const rec = d.record
  if (hex(f.pipe) !== rec.pipe_id || hex(f.a) !== rec.a_id || f.gen !== rec.gen || hex(f.x) !== rec.x_id) throw new Refused('m1_record')
  // M5: no clock window — ts_A and ts_H are transcript-bound values, compared with no clock (the file's `clock_rule`)
  const eH = unhex(d.e_h), nH = unhex(d.n_h)
  if (eH.length !== 32 || nH.length !== 32 || smallOrder(f.eA) || smallOrder(eH)) throw new Refused('ephemeral')
  const sigH = unhex(d.sig_h), sigA = unhex(d.sig_a)
  if (sigH.length !== 64 || sigA.length !== 64) throw new Refused('signature_length')
  const pubH = unhex(d.pub_h_raw), pubA = unhex(d.pub_a_raw)
  const t2 = T2(T1(m1), eH, nH, pubA, pubH, unhex(d.setup_id), d.ts_h_ms)
  if (!sigOk(pubH, sigH, Buffer.concat([lab(L.sigH), t2]))) throw new Refused('sig_h')
  const t3 = T3(t2, sigH)
  if (!sigOk(pubA, sigA, Buffer.concat([lab(L.sigA), t3]))) throw new Refused('sig_a')
  return t3
}

// ---- the positive vector: every value recomputed ----
const pos = contract.positive
const inp = pos.inputs
const m1 = Buffer.concat([Buffer.from([1]), unhex(inp.pipe_id), unhex(inp.A_id), u32(inp.gen), unhex(inp.E_A), unhex(inp.n_A), u64(inp.ts_A_ms), unhex(inp.x_id)])
same('M1', hex(m1), pos.M1)
same('T1', hex(T1(m1)), pos.T1)
const t2 = T2(T1(m1), unhex(inp.E_H), unhex(inp.n_H), unhex(inp.pubA_raw), unhex(inp.pubH_raw), unhex(inp.setup_id), inp.ts_H_ms)
same('T2', hex(t2), pos.T2)
same('sigH verifies over label||T2', sigOk(unhex(inp.pubH_raw), unhex(pos.sigH), Buffer.concat([lab(L.sigH), t2])), true)
const t3 = T3(t2, unhex(pos.sigH))
same('T3', hex(t3), pos.T3)
same('sigA verifies over label||T3', sigOk(unhex(inp.pubA_raw), unhex(pos.sigA), Buffer.concat([lab(L.sigA), t3])), true)
same('M2', hex(Buffer.concat([Buffer.from([1]), unhex(inp.E_H), unhex(inp.n_H), u64(inp.ts_H_ms), unhex(pos.sigH)])), pos.M2)
same('server look returns T3', hex(look(pos.server_look)), pos.T3)

// ---- the key schedule from each end's own secret ----
const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex')
const x25519 = (secretHex) => createPrivateKey({ key: Buffer.concat([PKCS8_X25519, unhex(secretHex)]), format: 'der', type: 'pkcs8' })
const rawPublicOf = (priv) => createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32)
const peerKey = (raw) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]), format: 'der', type: 'spki' })
same('E_A is the public key of the phone secret', hex(rawPublicOf(x25519(contract.secrets.eph_A_secret))), inp.E_A)
same('E_H is the public key of the computer secret', hex(rawPublicOf(x25519(contract.secrets.eph_H_secret))), inp.E_H)
const sharedA = diffieHellman({ privateKey: x25519(contract.secrets.eph_A_secret), publicKey: peerKey(unhex(inp.E_H)) })
const sharedH = diffieHellman({ privateKey: x25519(contract.secrets.eph_H_secret), publicKey: peerKey(unhex(inp.E_A)) })
same('both ends reach the same shared secret', hex(sharedA), hex(sharedH))
const expand = (label, n) => Buffer.from(hkdfSync('sha256', sharedA, t2, Buffer.concat([lab(label), Buffer.from([0]), t2]), n))
const keys = { k_a2h: expand(L.kdf.a2h, 32), k_h2a: expand(L.kdf.h2a, 32), k_cfA: expand(L.kdf.cfA, 32), k_cfH: expand(L.kdf.cfH, 32), sid: expand(L.kdf.sid, 16) }
for (const [k, v] of Object.entries(keys)) same(`key ${k}`, hex(v), pos.keys[k])
const mac = (key, label, t3b, tail) => createHmac('sha256', key).update(Buffer.concat([lab(label), t3b, Buffer.from([tail])])).digest()
same('mac_A', hex(mac(keys.k_cfA, L.macA, t3, 1)), pos.mac_A)
same('mac_H', hex(mac(keys.k_cfH, L.macH, t3, 2)), pos.mac_H)
same('M3', hex(Buffer.concat([unhex(pos.sigA), mac(keys.k_cfA, L.macA, t3, 1)])), pos.M3)
same('M4', hex(mac(keys.k_cfH, L.macH, t3, 2)), pos.M4)

// ---- records ----
const open = (key, direction, counter, sealed) => {
  if (direction !== 1 && direction !== 2) throw new Refused('direction')
  if (counter < 0 || counter >= 2 ** 32) throw new Refused('counter')
  if (sealed.length < 16) throw new Refused('record')
  const nonce = Buffer.concat([Buffer.alloc(4), u64(counter)])
  const d = createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 })
  d.setAAD(Buffer.concat([Buffer.from([direction]), u32(sealed.length), keys.sid]))
  d.setAuthTag(sealed.subarray(sealed.length - 16))
  try { return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]) } catch { throw new Refused('record') }
}
same('record a2h_0', hex(open(keys.k_a2h, 1, 0, unhex(pos.records.a2h_0.sealed))), pos.records.a2h_0.plaintext)
same('record h2a_0', hex(open(keys.k_h2a, 2, 0, unhex(pos.records.h2a_0.sealed))), pos.records.h2a_0.plaintext)
const keyOf = { k_a2h: keys.k_a2h, k_h2a: keys.k_h2a }
for (const v of contract.record_negatives) {
  let word = null
  try { open(keyOf[v.key], v.direction, v.counter, unhex(v.sealed)) } catch (e) { if (e instanceof Refused) word = e.word; else throw e }
  same(`record negative «${v.name}»`, word, v.expect)
}

// ---- the host key proof ----
const hk = contract.hostkey_proof
const msg = Buffer.concat([lab(L.hostkey), unhex(hk.setup_id), unhex(hk.pubH_raw), u64(hk.ts_ms)])
same('host key proof message', hex(msg), hk.message)
same('host key proof verifies', sigOk(unhex(hk.pubH_raw), unhex(hk.sig), msg), true)

// ---- every negative vector reaches its word ----
for (const v of contract.negatives) {
  const input = JSON.parse(JSON.stringify(pos.server_look))
  for (const [k, val] of Object.entries(v.replace)) {
    if (k.startsWith('record_')) input.record[k.slice('record_'.length)] = val
    else input[k] = val
  }
  let word = null
  try { look(input) } catch (e) { if (e instanceof Refused) word = e.word; else throw e }
  same(`negative «${v.name}»`, word, v.expect)
}
// ---- M5: every clock situation the old window refused passes, and returns exactly the T3 the file says ----
same('the file has no ts_window_ms', 'ts_window_ms' in contract, false)
same('the file lists clock positives', contract.clock_positives.length > 0, true)
for (const v of contract.clock_positives) {
  const input = JSON.parse(JSON.stringify(pos.server_look))
  for (const [k, val] of Object.entries(v.replace)) {
    if (k.startsWith('record_')) input.record[k.slice('record_'.length)] = val
    else input[k] = val
  }
  let t3 = null
  try { t3 = hex(look(input)) } catch (e) { if (e instanceof Refused) t3 = 'refused:' + e.word; else throw e }
  same(`clock positive «${v.name}»`, t3, v.T3)
}
console.log(`ok ${checks} checks`)
