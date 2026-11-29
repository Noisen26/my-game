// Regression tests for problems found by the independent test agents.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { startApp, artwork, otherArtwork } from './helpers.js';
import { syncPlan, PLANS } from '../src/plans.js';
import { loadConfig } from '../src/config.js';

const stops = [];
after(async () => {
  for (const s of stops) await s();
});
const app = async (o) => {
  const e = await startApp(o);
  stops.push(() => e.stop());
  return e;
};

test('deleting an account leaves no personal data in the database files', async () => {
  const env = await app();
  const c = env.client();
  await c.signup('vanishing', { name: 'Very Unique Name' });
  await c.post('/dashboard/settings/legal', { legal_name: 'Zebulon Quintavalle', postal_address: 'Qwertyuiop Street 42' });
  await env.client().post('/a/none/dispute', { name: 'x', email: 'vanishing@example.com', message: 'm' }); // 404, but harmless
  await c.post('/dashboard/settings/delete', { password: 'correct horse battery' });
  const blob = readdirSync(env.dir).filter((f) => f.startsWith('artguard.db')).map((f) => readFileSync(join(env.dir, f)).toString('latin1')).join('');
  for (const s of ['vanishing@example.com', 'Zebulon Quintavalle', 'Qwertyuiop Street', 'Very Unique Name']) assert.ok(!blob.includes(s), s);
});

test('Studio gets the 100 monitored pages it promises (no lower hidden cap)', () => {
  assert.equal(PLANS.studio.watches, 100);
  assert.ok(loadConfig().maxWatchesPerUser >= 100);
});

test('after a downgrade, close watch is trimmed to the new plan', async () => {
  const env = await app();
  const c = env.client();
  await c.signup('downgrader');
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await c.upload('/dashboard/upload', { title: `W${i}` }, await sharp(await (i ? otherArtwork() : artwork())).rotate(i * 90).modulate({ hue: i * 90 }).png().toBuffer())).headers.get('location')?.match(/\/a\/([\w-]+)/)?.[1]);
  const { db } = env.ctx;
  const uid = db.one(`SELECT id FROM users WHERE handle = 'downgrader'`).id;
  db.run(`UPDATE artworks SET hot_until = ? WHERE user_id = ?`, new Date(Date.now() + 864e5).toISOString(), uid);
  db.run(`UPDATE users SET comp_plan = NULL WHERE id = ?`, uid);
  assert.equal(syncPlan(db, uid), 'free');
  assert.equal(db.one('SELECT COUNT(*) n FROM artworks WHERE user_id = ? AND hot_until IS NOT NULL', uid).n, 0);
});

test('the beta ends when BETA_PLAN is removed; admin grants stay', async () => {
  const env = await app();
  const a = env.client();
  await a.signup('betauser');
  const b = env.client();
  await b.signup('granted');
  const { db } = env.ctx;
  db.run(`UPDATE users SET comp_source = 'admin' WHERE handle = 'granted'`);
  // restart the same data directory without BETA_PLAN
  const { createApp } = await import('../src/app.js');
  const again = await createApp({ dataDir: env.dir, scheduler: false, quiet: true, signupPlan: null, baseUrl: 'http://localhost:3999' });
  try {
    const rows = again.locals.ctx.db.all(`SELECT handle, plan FROM users ORDER BY handle`).map((r) => ({ ...r }));
    assert.deepEqual(rows, [{ handle: 'betauser', plan: 'free' }, { handle: 'granted', plan: 'studio' }]);
    assert.match(again.locals.ctx.mailer.outbox.at(-1).subject, /the beta has ended/);
  } finally {
    again.close();
  }
});

test('changing e-mail or password notifies the account holder', async () => {
  const env = await app();
  const c = env.client();
  await c.signup('secure');
  await c.post('/dashboard/settings/password', { current: 'correct horse battery', password: 'another good password' });
  assert.match(env.ctx.mailer.outbox.findLast((m) => m.to === 'secure@example.com').subject, /password was changed/);
  await c.post('/dashboard/settings/email', { email: 'new-secure@example.com', password: 'another good password' });
  await c.verifyEmail('new-secure@example.com');
  assert.match(env.ctx.mailer.outbox.findLast((m) => m.to === 'secure@example.com').subject, /e-mail address was changed/);
});

test('works of unconfirmed accounts are not featured in the gallery or on the home page', async () => {
  const env = await app();
  const c = env.client();
  await c.signup('unconfirmed', { verify: false });
  await c.upload('/dashboard/upload', { title: 'Spammy thing' }, await artwork());
  for (const p of ['/', '/gallery']) assert.ok(!(await env.client().text(p)).html.includes('Spammy thing'), p);
});
