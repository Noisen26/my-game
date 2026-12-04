import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';
import { createApp, hashPassword, checkPassword } from '../src/server.js';

let server, base;

before(async () => {
  const game = createGame({ db: openDb(':memory:'), speed: 100, mapRadius: 15, protectionHours: 72 });
  game.ensureWorld();
  server = http.createServer(createApp({ game }));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function call(method, path, body, cookie) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

test('passwords hash and verify', () => {
  const h = hashPassword('hemligt123');
  assert.equal(checkPassword('hemligt123', h), true);
  assert.equal(checkPassword('fel', h), false);
});

test('register, play and log out through the API', async () => {
  const reg = await call('POST', '/api/register', { name: 'Sven Tveskägg', password: 'langtlosen', clan: 'danir' });
  assert.equal(reg.status, 201);
  const cookie = reg.cookie;
  assert.ok(cookie);

  const dup = await call('POST', '/api/register', { name: 'sven tveskägg', password: 'langtlosen', clan: 'danir' });
  assert.equal(dup.status, 409);

  const me = await call('GET', '/api/me', null, cookie);
  assert.equal(me.data.user.name, 'Sven Tveskägg');
  const vid = me.data.user.villages[0].id;

  const v = await call('GET', `/api/village/${vid}`, null, cookie);
  assert.equal(v.status, 200);
  assert.equal(v.data.buildings.length, 12);

  const b = await call('POST', `/api/village/${vid}/build`, { type: 'farm' }, cookie);
  assert.equal(b.status, 200);
  const bad = await call('POST', `/api/village/${vid}/build`, { type: 'stable' }, cookie);
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Kräver/);

  const map = await call('GET', `/api/map?x=0&y=0&r=5`, null, cookie);
  assert.equal(map.data.tiles.length, 121);

  const rank = await call('GET', '/api/ranking', null, cookie);
  assert.equal(rank.data.players[0].name, 'Sven Tveskägg');

  // Someone else's village is not visible.
  const other = await call('POST', '/api/register', { name: 'Knut', password: 'langtlosen', clan: 'svear' });
  const otherMe = await call('GET', '/api/me', null, other.cookie);
  const peek = await call('GET', `/api/village/${otherMe.data.user.villages[0].id}`, null, cookie);
  assert.equal(peek.status, 404);

  await call('POST', '/api/logout', {}, cookie);
  assert.equal((await call('GET', `/api/village/${vid}`, null, cookie)).status, 401);

  const login = await call('POST', '/api/login', { name: 'Sven Tveskägg', password: 'langtlosen' });
  assert.equal(login.status, 200);
  assert.equal((await call('POST', '/api/login', { name: 'Sven Tveskägg', password: 'fel-losen' })).status, 401);
});

test('API rejects non-JSON posts and static paths cannot escape public/', async () => {
  const res = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'name=a' });
  assert.equal(res.status, 415);
  const esc = await fetch(base + '/..%2fpackage.json');
  assert.equal(esc.status, 404);
  const index = await fetch(base + '/');
  assert.equal(index.status, 200);
  assert.match(await index.text(), /Runriket/);
});
