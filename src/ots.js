// OpenTimestamps proofs (.ots): parse, serialise, upgrade from pending to a
// complete Bitcoin proof, and verify that proof against the Bitcoin block
// header. Format reference: python-opentimestamps (opentimestamps/core).
//
// A proof is a tree. Each node has a message (bytes), a set of attestations,
// and operations (sha256, append, ...) leading to child nodes whose message
// is the operation applied to the parent's message.
import { createHash } from 'node:crypto';

export const MAGIC = Buffer.from('004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294', 'hex');
const TAG = { pending: '83dfe30d2ef90c8e', bitcoin: '0588960d73d71901', litecoin: '06869a0d73d71b45', ethereum: '30fe8087b5c7ead7' };
const UNARY = { 0x08: 'sha256', 0x02: 'sha1', 0x03: 'ripemd160', 0x67: 'keccak256', 0xf2: 'reverse', 0xf3: 'hexlify' };
const BINARY = { 0xf0: 'append', 0xf1: 'prepend' };

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }
  bytes(n) {
    if (this.pos + n > this.buf.length) throw new Error('Truncated proof');
    const b = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }
  byte() {
    return this.bytes(1)[0];
  }
  varuint() {
    let value = 0n;
    let shift = 0n;
    for (;;) {
      const b = this.byte();
      value |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return Number(value);
      shift += 7n;
      if (shift > 63n) throw new Error('varuint too long');
    }
  }
  varbytes(max = 8192) {
    const n = this.varuint();
    if (n > max) throw new Error('Field too long');
    return this.bytes(n);
  }
}

const varuint = (n) => {
  const out = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return Buffer.from(out);
};
const varbytes = (b) => Buffer.concat([varuint(b.length), b]);

function applyOp(op, msg) {
  switch (op.name) {
    case 'sha256':
      return createHash('sha256').update(msg).digest();
    case 'sha1':
      return createHash('sha1').update(msg).digest();
    case 'ripemd160':
      return createHash('ripemd160').update(msg).digest();
    case 'append':
      return Buffer.concat([msg, op.arg]);
    case 'prepend':
      return Buffer.concat([op.arg, msg]);
    case 'reverse':
      return Buffer.from(msg).reverse();
    case 'hexlify':
      return Buffer.from(msg.toString('hex'));
    default:
      throw new Error(`Unsupported operation ${op.name}`); // keccak256 is not used by Bitcoin calendars
  }
}

const opBytes = (op) => (op.arg ? Buffer.concat([Buffer.from([op.tag]), varbytes(op.arg)]) : Buffer.from([op.tag]));
const attBytes = (a) => Buffer.concat([Buffer.from(a.tag, 'hex'), varbytes(a.payload)]);

function readAttestation(r) {
  const tag = r.bytes(8).toString('hex');
  const payload = Buffer.from(r.varbytes());
  const a = { tag, payload };
  if (tag === TAG.pending) a.uri = new Reader(payload).varbytes(1000).toString('utf8');
  if (tag === TAG.bitcoin) a.height = new Reader(payload).varuint();
  return a;
}

function readTimestamp(r, msg) {
  const node = { msg, attestations: [], ops: [] };
  const handle = (tag) => {
    if (tag === 0x00) return node.attestations.push(readAttestation(r));
    const name = UNARY[tag] || BINARY[tag];
    if (!name) throw new Error(`Unknown operation 0x${tag.toString(16)}`);
    const op = { tag, name, arg: BINARY[tag] ? Buffer.from(r.varbytes(4096)) : null };
    node.ops.push({ op, child: readTimestamp(r, applyOp(op, msg)) });
  };
  let tag = r.byte();
  while (tag === 0xff) {
    handle(r.byte());
    tag = r.byte();
  }
  handle(tag);
  return node;
}

function writeTimestamp(node) {
  const atts = [...node.attestations].sort((a, b) => Buffer.compare(attBytes(a), attBytes(b)));
  const ops = [...node.ops].sort((a, b) => Buffer.compare(opBytes(a.op), opBytes(b.op)));
  const parts = [];
  if (!ops.length) {
    if (!atts.length) throw new Error('Empty timestamp node');
    atts.slice(0, -1).forEach((a) => parts.push(Buffer.from([0xff, 0x00]), attBytes(a)));
    parts.push(Buffer.from([0x00]), attBytes(atts.at(-1)));
  } else {
    atts.forEach((a) => parts.push(Buffer.from([0xff, 0x00]), attBytes(a)));
    ops.slice(0, -1).forEach(({ op, child }) => parts.push(Buffer.from([0xff]), opBytes(op), writeTimestamp(child)));
    const last = ops.at(-1);
    parts.push(opBytes(last.op), writeTimestamp(last.child));
  }
  return Buffer.concat(parts);
}

/** Parses a detached .ots file. */
export function parseOts(buf) {
  const r = new Reader(Buffer.from(buf));
  if (!r.bytes(MAGIC.length).equals(MAGIC)) throw new Error('Not an OpenTimestamps proof');
  const version = r.varuint();
  if (version !== 1) throw new Error(`Unsupported proof version ${version}`);
  const fileOp = r.byte();
  if (fileOp !== 0x08) throw new Error('Only SHA-256 file digests are supported');
  const digest = Buffer.from(r.bytes(32));
  const timestamp = readTimestamp(r, digest);
  if (r.pos !== r.buf.length) throw new Error('Trailing data in proof');
  return { digest, timestamp };
}

export const serializeOts = ({ digest, timestamp }) => Buffer.concat([MAGIC, varuint(1), Buffer.from([0x08]), digest, writeTimestamp(timestamp)]);

/** Every attestation in the tree with the message it commits to. */
export function attestations(node, out = []) {
  for (const a of node.attestations) out.push({ ...a, msg: node.msg, node });
  for (const { child } of node.ops) attestations(child, out);
  return out;
}

/** Merges a timestamp (for the same message) into a node, like python-opentimestamps' Timestamp.merge. */
export function merge(into, from) {
  if (!into.msg.equals(from.msg)) throw new Error('Cannot merge timestamps for different messages');
  for (const a of from.attestations) if (!into.attestations.some((b) => attBytes(b).equals(attBytes(a)))) into.attestations.push(a);
  for (const { op, child } of from.ops) {
    const existing = into.ops.find((o) => opBytes(o.op).equals(opBytes(op)));
    if (existing) merge(existing.child, child);
    else into.ops.push({ op, child });
  }
}

/** Parses a timestamp (without file header) as returned by a calendar for `msg`. */
export const parseTimestamp = (buf, msg) => {
  const r = new Reader(Buffer.from(buf));
  const t = readTimestamp(r, Buffer.from(msg));
  if (r.pos !== r.buf.length) throw new Error('Trailing data in calendar response');
  return t;
};

// Only well-known calendars are contacted, whatever a proof says (no SSRF via crafted proofs).
const CALENDAR_RE = /^https:\/\/([a-z0-9-]+\.)*calendar\.opentimestamps\.org$|^https:\/\/([a-z0-9-]+\.)?(pool\.opentimestamps\.org|calendar\.eternitywall\.com|btc\.calendar\.catallaxy\.com)$/;

/**
 * Tries to upgrade every pending attestation in the proof. Returns the
 * (possibly) upgraded proof and the Bitcoin attestations it now contains.
 * `fetchCalendar(uri, commitmentHex)` returns Buffer | null (null = still pending).
 */
export async function upgrade(proof, { fetchCalendar, allowCalendar = (u) => CALENDAR_RE.test(u) }) {
  let changed = false;
  for (const a of attestations(proof.timestamp).filter((x) => x.tag === TAG.pending)) {
    if (!a.uri || !allowCalendar(a.uri.replace(/\/$/, ''))) continue;
    let body;
    try {
      body = await fetchCalendar(a.uri.replace(/\/$/, ''), a.msg.toString('hex'));
    } catch {
      continue;
    }
    if (!body) continue;
    merge(a.node, parseTimestamp(body, a.msg));
    changed = true;
  }
  return { proof, changed, bitcoin: attestations(proof.timestamp).filter((x) => x.tag === TAG.bitcoin) };
}

/**
 * Verifies Bitcoin attestations against block headers.
 * `fetchHeader(height)` returns the 80-byte raw block header.
 * Returns the earliest verified { height, time } or null.
 */
export async function verifyBitcoin(bitcoinAttestations, { fetchHeader }) {
  let best = null;
  for (const a of bitcoinAttestations) {
    const header = await fetchHeader(a.height);
    if (!header || header.length !== 80) continue;
    // The attested message must equal the block's merkle root (bytes 36..68, internal byte order).
    if (!header.subarray(36, 68).equals(a.msg)) continue;
    const time = header.readUInt32LE(68);
    if (!best || a.height < best.height) best = { height: a.height, time: new Date(time * 1000).toISOString() };
  }
  return best;
}

export const TAGS = TAG;
