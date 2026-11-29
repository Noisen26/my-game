import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { startApp, artwork, otherArtwork } from './helpers.js';

const idFrom = (r) => r.headers.get('location')?.match(/\/a\/([\w-]+)/)?.[1];
let env, owner, thief, art;

// A poster in a frame on a textured wall, filling about 45% of the photo.
async function wallMockup(buf, frac = 0.45) {
  const W = 1600;
  const H = 1200;
  const noise = Buffer.alloc(W * H * 3);
  let s = 7;
  for (let i = 0; i < W * H; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const n = (s >>> 24) % 20;
    noise[i * 3] = 210 + n;
    noise[i * 3 + 1] = 200 + n;
    noise[i * 3 + 2] = 182 + n;
  }
  const poster = await sharp(buf).resize(Math.round(W * frac)).png().toBuffer();
  const m = await sharp(poster).metadata();
  const framed = await sharp(poster).extend({ top: 24, bottom: 24, left: 24, right: 24, background: '#151515' }).png().toBuffer();
  return sharp(noise, { raw: { width: W, height: H, channels: 3 } })
    .composite([{ input: framed, left: Math.round((W - m.width) / 2) - 120, top: Math.round((H - m.height) / 2) - 40 }])
    .jpeg({ quality: 80 })
    .toBuffer();
}

before(async () => {
  env = await startApp();
  owner = env.client();
  await owner.signup('painter');
  thief = env.client();
  await thief.signup('copycat');
  art = idFrom(await owner.upload('/dashboard/upload', { title: 'Original' }, await artwork()));
});
after(() => env.stop());

test('a framed poster on a wall, a 90° rotation and a one-sided crop are found by "Find copies"', async () => {
  const a = await artwork();
  const variants = {
    mockup: await wallMockup(a),
    rot90: await sharp(a).rotate(90).jpeg().toBuffer(),
    oneSide: await sharp(a).extract({ left: 0, top: 0, width: 1360, height: 2000 }).jpeg().toBuffer(),
    flipV: await sharp(a).flip().jpeg().toBuffer(),
  };
  for (const [name, buf] of Object.entries(variants)) {
    const html = await (await env.client().upload('/check', {}, buf)).text();
    assert.match(html, /registered artwork(s)? match/, name);
    assert.ok(html.includes(`/a/${art}`), name);
  }
  assert.match(await (await env.client().upload('/check', {}, await otherArtwork())).text(), /No registered artwork matches/);
});

test('claim-jacking: mirrored, cropped and mock-up copies of another artist\'s work cannot be registered', async () => {
  const a = await artwork();
  for (const [name, buf] of Object.entries({
    mirrored: await sharp(a).flop().png().toBuffer(),
    oneSideCrop: await sharp(a).extract({ left: 240, top: 0, width: 1360, height: 2000 }).png().toBuffer(),
    rotated: await sharp(a).rotate(90).png().toBuffer(),
    mockup: await wallMockup(a, 0.42),
  })) {
    const r = await thief.upload('/dashboard/upload', { title: `Stolen ${name}` }, buf);
    assert.equal(r.status, 400, name);
    assert.match(await r.text(), /already registered by another artist/, name);
  }
  // the owner cannot register the same work twice either
  const again = await owner.upload('/dashboard/upload', { title: 'Again' }, await sharp(a).resize(900).jpeg().toBuffer());
  assert.match(await again.text(), /already registered this artwork/);
});

test('an owner cannot re-upload a work that moderators removed', async () => {
  env.ctx.db.run('UPDATE artworks SET hidden_at = ? WHERE id = ?', new Date().toISOString(), art);
  const r = await owner.upload('/dashboard/upload', { title: 'Back again' }, await sharp(await artwork()).resize(800).jpeg({ quality: 70 }).toBuffer());
  assert.equal(r.status, 400);
  assert.match(await r.text(), /removed by our moderators/);
  // ...while someone else (the real author, after a dispute) can
  const real = env.client();
  await real.signup('realauthor');
  assert.equal((await real.upload('/dashboard/upload', { title: 'Mine' }, await artwork())).status, 303);
});

test("hidden works are not matched in the owner's own monitor", async () => {
  const { monitor, db } = env.ctx;
  const uid = db.one(`SELECT id FROM users WHERE handle = 'painter'`).id;
  const r = await monitor.checkImages([{ pageUrl: 'https://shop.example/p', imageUrl: 'https://shop.example/x.jpg', buf: await sharp(await artwork()).resize(700).jpeg().toBuffer() }], { userId: uid });
  assert.equal(r.created.filter((m) => m.artworkId === art).length, 0);
});

test('older artworks get a v2 signature in the background', async () => {
  const { db, artworks } = env.ctx;
  const id = db.one(`SELECT id FROM artworks WHERE title = 'Mine'`).id;
  db.run('UPDATE artworks SET sig = NULL WHERE id = ?', id);
  assert.equal(await artworks.backfillSignatures(), 1);
  assert.match(db.one('SELECT sig FROM artworks WHERE id = ?', id).sig, /"v":2/);
});
