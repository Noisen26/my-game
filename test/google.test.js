import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { startApp } from './helpers.js';

// A stand-in for Google's token endpoint. Each code maps to the claims Google would put in the ID token.
const codes = new Map();
const seen = [];
let google, env;
const CLIENT = 'test-client.apps.googleusercontent.com';
const jwt = (claims) => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');

before(async () => {
  google = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const p = new URLSearchParams(body);
      seen.push(p);
      const c = codes.get(p.get('code'));
      if (!c || p.get('client_secret') !== 'shh' || createHash('sha256').update(p.get('code_verifier')).digest('base64url') !== c.challenge)
        return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"invalid_grant"}');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id_token: jwt(c.claims) }));
    });
  });
  await new Promise((r) => google.listen(0, '127.0.0.1', r));
  env = await startApp({
    googleClientId: CLIENT,
    googleClientSecret: 'shh',
    googleAuthUrl: 'https://accounts.example/auth',
    googleTokenUrl: `http://127.0.0.1:${google.address().port}/token`,
  });
});
after(() => {
  env.stop();
  google.close();
});

/** Runs the whole round trip: our redirect to Google, Google's redirect back with a code. */
async function viaGoogle(client, claims, start = '/auth/google', { tamper } = {}) {
  const r = await client.get(start);
  assert.equal(r.status, 303);
  const url = new URL(r.headers.get('location'));
  assert.equal(url.origin + url.pathname, 'https://accounts.example/auth');
  assert.equal(url.searchParams.get('client_id'), CLIENT);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:3999/auth/google/callback');
  const code = `code-${Math.random()}`;
  codes.set(code, {
    challenge: url.searchParams.get('code_challenge'),
    claims: { iss: 'https://accounts.google.com', aud: CLIENT, exp: Math.floor(Date.now() / 1000) + 600, nonce: url.searchParams.get('nonce'), email_verified: true, ...claims },
  });
  const state = tamper === 'state' ? 'forged' : url.searchParams.get('state');
  return client.get(`/auth/google/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`);
}

test('login and signup pages offer Google; nothing is shown when it is not configured', async () => {
  const c = env.client();
  assert.match((await c.text('/login')).html, /Continue with Google/);
  assert.match((await c.text('/signup')).html, /Sign up with Google/);
  const plain = await startApp();
  try {
    assert.doesNotMatch((await plain.client().text('/login')).html, /Continue with Google/);
    assert.equal((await plain.client().get('/auth/google')).status, 404);
  } finally {
    plain.stop();
  }
});

test('a new person signs up with Google: picks a profile address, accepts the terms, e-mail is confirmed', async () => {
  const c = env.client();
  const r = await viaGoogle(c, { sub: 'g-111', email: 'Nora.Lind@gmail.com', name: 'Nora Lind' });
  assert.equal(r.headers.get('location'), '/signup/google');
  const page = (await c.text('/signup/google')).html;
  assert.match(page, /nora\.lind@gmail\.com/);
  assert.match(page, /value="NoraLind"|value="noralind"/i);
  assert.equal((await c.post('/signup/google', { display_name: 'Nora Lind', handle: 'nora' })).status, 400, 'terms required');
  const done = await c.post('/signup/google', { display_name: 'Nora Lind', handle: 'nora', terms: '1' });
  assert.equal(done.headers.get('location'), '/dashboard?msg=welcome');
  const u = env.ctx.db.one(`SELECT * FROM users WHERE handle = 'nora'`);
  assert.equal(u.email, 'nora.lind@gmail.com');
  assert.equal(u.google_sub, 'g-111');
  assert.equal(u.password_hash, '');
  assert.ok(u.email_verified_at);
  assert.equal(u.plan, 'studio', 'beta plan applies as for e-mail sign-ups');
  assert.equal((await c.get('/dashboard')).status, 200);

  // the pending sign-up cannot be reused
  assert.equal((await c.get('/signup/google')).headers.get('location'), '/signup');

  // signing in again later goes straight to the dashboard
  const again = env.client();
  assert.equal((await viaGoogle(again, { sub: 'g-111', email: 'nora.lind@gmail.com' })).headers.get('location'), '/dashboard');
  // a password login for a Google-only account explains what to do
  const pw = await again.post('/login', { email: 'nora.lind@gmail.com', password: 'whatever-long' });
  assert.match(await pw.text(), /signs in with Google/);
});

test('forged state, a wrong audience, a replayed nonce and unverified e-mail are refused', async () => {
  const c = env.client();
  assert.equal((await viaGoogle(c, { sub: 'x1', email: 'x1@example.com' }, '/auth/google', { tamper: 'state' })).headers.get('location'), '/login?google=failed');
  assert.equal((await viaGoogle(c, { sub: 'x2', email: 'x2@example.com', aud: 'someone-else' })).headers.get('location'), '/login?google=failed');
  assert.equal((await viaGoogle(c, { sub: 'x3', email: 'x3@example.com', nonce: 'other' })).headers.get('location'), '/login?google=failed');
  assert.equal((await viaGoogle(c, { sub: 'x4', email: 'x4@example.com', iss: 'https://evil.example' })).headers.get('location'), '/login?google=failed');
  assert.equal((await viaGoogle(c, { sub: 'x5', email: 'x5@example.com', email_verified: false })).headers.get('location'), '/login?msg=google-unverified');
  assert.match((await c.text('/login?google=failed')).html, /did not work/);
  // a callback from another browser (no state cookie) is refused
  const r = await c.get('/auth/google');
  const state = new URL(r.headers.get('location')).searchParams.get('state');
  assert.equal((await env.client().get(`/auth/google/callback?state=${state}&code=abc`)).headers.get('location'), '/login?google=failed');
  assert.equal(env.ctx.db.one(`SELECT COUNT(*) n FROM users WHERE email LIKE 'x_@example.com'`).n, 0);
});

test('an existing confirmed account is linked when Google confirms the same address', async () => {
  const c = env.client();
  await c.signup('emil');
  const fresh = env.client();
  assert.equal((await viaGoogle(fresh, { sub: 'g-emil', email: 'emil@example.com' })).headers.get('location'), '/dashboard');
  const u = env.ctx.db.one(`SELECT * FROM users WHERE handle = 'emil'`);
  assert.equal(u.google_sub, 'g-emil');
  assert.ok(u.password_hash.startsWith('scrypt$'), 'password kept');
  // a different Google account with the same address cannot take it over
  assert.equal((await viaGoogle(env.client(), { sub: 'g-other', email: 'emil@example.com' })).headers.get('location'), '/login?msg=google-other-account');
});

test('an unconfirmed account squatting an address loses its password when the real owner signs in with Google', async () => {
  const squatter = env.client();
  await squatter.signup('squat', { verify: false });
  assert.equal((await squatter.get('/dashboard')).status, 200);
  await viaGoogle(env.client(), { sub: 'g-owner', email: 'squat@example.com' });
  const u = env.ctx.db.one(`SELECT * FROM users WHERE handle = 'squat'`);
  assert.equal(u.password_hash, '');
  assert.ok(u.email_verified_at);
  assert.equal((await squatter.get('/dashboard')).status, 303, 'squatter signed out');
  assert.equal((await env.client().post('/login', { email: 'squat@example.com', password: 'correct horse battery' })).status, 401);
});

test('Google-only accounts confirm with Google before deleting, and can link/unlink from settings', async () => {
  const c = env.client();
  await viaGoogle(c, { sub: 'g-del', email: 'del@gmail.com', name: 'Del' });
  await c.post('/signup/google', { display_name: 'Del', handle: 'delme', terms: '1' });
  const settings = (await c.text('/dashboard/settings')).html;
  assert.match(settings, /confirm with Google/);
  assert.match(settings, /Set a password before you can unlink Google/);
  assert.equal((await c.post('/dashboard/settings/delete', {})).status, 400);
  assert.ok(env.ctx.db.one(`SELECT 1 FROM users WHERE handle = 'delme'`));

  // confirming with a different Google account does not count
  assert.equal((await viaGoogle(c, { sub: 'g-not-me', email: 'del@gmail.com' }, '/auth/google?intent=confirm')).headers.get('location'), '/dashboard/settings?msg=google-other-account');
  assert.equal((await viaGoogle(c, { sub: 'g-del', email: 'del@gmail.com' }, '/auth/google?intent=confirm')).headers.get('location'), '/dashboard/settings?msg=google-confirmed');
  assert.match((await c.text('/dashboard/settings')).html, /Confirmed with Google/);
  // set a password, then unlink
  assert.equal((await c.post('/dashboard/settings/password', { password: 'a brand new password' })).headers.get('location'), '/dashboard/settings?msg=password-changed');
  await c.post('/dashboard/settings/google/unlink');
  assert.equal(env.ctx.db.one(`SELECT google_sub FROM users WHERE handle = 'delme'`).google_sub, null);
  // a password account links Google from settings
  await c.get('/auth/google?intent=link');
  assert.equal((await viaGoogle(c, { sub: 'g-del2', email: 'whatever@gmail.com' }, '/auth/google?intent=link')).headers.get('location'), '/dashboard/settings?msg=google-linked');
  assert.equal(env.ctx.db.one(`SELECT google_sub FROM users WHERE handle = 'delme'`).google_sub, 'g-del2');
  // and deletes with its password
  assert.equal((await c.post('/dashboard/settings/delete', { password: 'a brand new password' })).headers.get('location'), '/?msg=deleted');
  assert.equal(env.ctx.db.one(`SELECT 1 x FROM users WHERE handle = 'delme'`), undefined);
});

test('suspended accounts cannot sign in with Google', async () => {
  const c = env.client();
  await c.signup('banned');
  env.ctx.db.run(`UPDATE users SET suspended_at = '2026-01-01', google_sub = 'g-banned' WHERE handle = 'banned'`);
  assert.equal((await viaGoogle(env.client(), { sub: 'g-banned', email: 'banned@example.com' })).headers.get('location'), '/login?msg=account-suspended');
});
