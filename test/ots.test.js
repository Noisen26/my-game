import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseOts, serializeOts, attestations, upgrade, verifyBitcoin, TAGS } from '../src/ots.js';
import { startApp, artwork } from './helpers.js';

const real = readFileSync(new URL('./fixtures/pending-real.ots', import.meta.url));

test('a real OpenTimestamps receipt parses and re-serialises byte for byte', () => {
  const p = parseOts(real);
  assert.ok(serializeOts(p).equals(real));
  const pend = attestations(p.timestamp).filter((a) => a.tag === TAGS.pending).map((a) => a.uri).sort();
  assert.deepEqual(pend, ['https://alice.btc.calendar.opentimestamps.org', 'https://bob.btc.calendar.opentimestamps.org']);
  assert.throws(() => parseOts(Buffer.concat([real, Buffer.from([0])])), /Trailing data/);
  assert.throws(() => parseOts(Buffer.from('not a proof')), /Not an OpenTimestamps proof|Truncated/);
});

test('only well-known calendars are contacted, whatever a proof says', async () => {
  const p = parseOts(real);
  attestations(p.timestamp)[0].node.attestations[0].uri = 'https://evil.example';
  const asked = [];
  await upgrade(p, { fetchCalendar: async (uri) => (asked.push(uri), null) });
  assert.deepEqual(asked, ['https://bob.btc.calendar.opentimestamps.org']);
});

test('a Bitcoin attestation only counts if it matches the block header', async () => {
  const msg = Buffer.alloc(32, 7);
  const header = Buffer.alloc(80);
  msg.copy(header, 36);
  header.writeUInt32LE(1700000000, 68);
  assert.deepEqual(await verifyBitcoin([{ height: 5, msg }], { fetchHeader: async () => header }), { height: 5, time: '2023-11-14T22:13:20.000Z' });
  assert.equal(await verifyBitcoin([{ height: 5, msg: Buffer.alloc(32, 8) }], { fetchHeader: async () => header }), null);
  assert.equal(await verifyBitcoin([{ height: 5, msg }], { fetchHeader: async () => null }), null);
});

let env, anna, id;
before(async () => {
  env = await startApp();
  anna = env.client();
  await anna.signup('anna');
  id = (await anna.upload('/dashboard/upload', { title: 'Evening light' }, await artwork())).headers.get('location').match(/\/a\/([\w-]+)/)[1];
  await env.ctx.monitor.stampPending();
});
after(() => env.stop());

test('receipts stay pending until the calendar has a Bitcoin proof', async () => {
  assert.equal(await env.ctx.monitor.confirmTimestamps({ minAgeMinutes: 0, recheckMinutes: 0 }), 0);
  const a = env.ctx.artworks.get(id);
  assert.equal(a.ots_status, 'pending');
  assert.ok(a.ots_checked_at);
  assert.match((await anna.text(`/a/${id}`)).html, /waiting for confirmation in Bitcoin/);
});

test('once confirmed, the complete proof is stored, verified against the block and shown', async () => {
  env.calendar.confirmed = true;
  assert.equal(await env.ctx.monitor.confirmTimestamps({ minAgeMinutes: 0, recheckMinutes: 0 }), 1);
  const a = env.ctx.artworks.get(id);
  assert.equal(a.ots_status, 'confirmed');
  assert.equal(a.ots_block_height, 900000);
  assert.equal(a.ots_block_time, '2025-11-29T12:40:00.000Z');

  const proof = parseOts(Buffer.from(await (await env.client().get(`/a/${id}/proof.ots`)).arrayBuffer()));
  assert.equal(proof.digest.toString('hex'), a.sha256, 'proof is for the original file');
  const btc = attestations(proof.timestamp).filter((x) => x.tag === TAGS.bitcoin);
  assert.deepEqual(btc.map((x) => x.height), [900000]);

  const page = (await anna.text(`/a/${id}`)).html;
  assert.match(page, /Confirmed<\/span> in Bitcoin block/);
  assert.match(page, /#900000/);
  assert.match(page, /Bitcoin timestamp proof \(\.ots\)/);
  const cert = await (await env.client().get(`/a/${id}/certificate.json`)).json();
  assert.deepEqual(cert.bitcoinTimestamp, { status: 'confirmed', blockHeight: 900000, blockTime: '2025-11-29T12:40:00.000Z', proof: `http://localhost:3999/a/${id}/proof.ots` });
});

test('a proof whose block header does not match is not accepted', async () => {
  const id2 = (await anna.upload('/dashboard/upload', { title: 'Second' }, await artwork(2))).headers.get('location').match(/\/a\/([\w-]+)/)[1];
  env.calendar.confirmed = false;
  await env.ctx.monitor.stampPending();
  env.calendar.confirmed = true;
  const realSet = env.calendar.blocks.set.bind(env.calendar.blocks);
  env.calendar.blocks.set = (h) => realSet(h, Buffer.alloc(32, 1)); // a block that does not contain our commitment
  try {
    assert.equal(await env.ctx.monitor.confirmTimestamps({ minAgeMinutes: 0, recheckMinutes: 0 }), 0);
    assert.equal(env.ctx.artworks.get(id2).ots_status, 'pending');
  } finally {
    env.calendar.blocks.set = realSet;
  }
});
