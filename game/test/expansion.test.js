import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';
import { terrainAt } from '../src/rules.js';

const HOUR = 3600_000;

function world() {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 0, clock: () => t });
  return { game, advance: (ms) => { t += ms; game.processDue(); } };
}
const player = (game, name, clan = 'svear') => game.createPlayer({ name, passHash: 'x', clan });
const give = (game, vid, units) => {
  for (const [type, count] of Object.entries(units)) {
    game.db.prepare(`INSERT INTO units (village_id, home_id, type, count) VALUES (?, ?, ?, ?)
      ON CONFLICT (village_id, home_id, type) DO UPDATE SET count = excluded.count`).run(vid, vid, type, count);
  }
};
const setLevel = (game, vid, type, level) => game.db.prepare(`INSERT INTO buildings (village_id, type, level) VALUES (?, ?, ?)
  ON CONFLICT (village_id, type) DO UPDATE SET level = excluded.level`).run(vid, type, level);

// Big test armies would starve on a level 1 farm.
function feed(game, vid) {
  setLevel(game, vid, 'farm', 20);
  setLevel(game, vid, 'storehouse', 20);
}

function freeTileNear(game, v) {
  for (let r = 2; r < 10; r++) for (let dx = -r; dx <= r; dx++) {
    const x = v.x + dx, y = v.y + r;
    if (Math.abs(x) <= 15 && Math.abs(y) <= 15 && terrainAt(x, y) !== 'lake'
      && !game.db.prepare('SELECT 1 FROM villages WHERE x = ? AND y = ?').get(x, y)) return { x, y };
  }
  throw new Error('no free tile');
}

test('settlers need a slot from the Tingshus and found a new village', () => {
  const { game, advance } = world();
  const { userId, villageId } = player(game, 'Grundare');
  const home = game._internal.getVillage(villageId);
  assert.equal(home.is_capital, 1);
  give(game, villageId, { settler: 3 });
  const spot = freeTileNear(game, home);
  assert.throws(() => game.sendTroops(userId, villageId, { ...spot, kind: 'settle', units: { settler: 3 } }), /ledig plats/);
  setLevel(game, villageId, 'thing', 5);
  assert.throws(() => game.sendTroops(userId, villageId, { ...spot, kind: 'settle', units: { settler: 2 } }), /exakt 3/);
  game.sendTroops(userId, villageId, { ...spot, kind: 'settle', units: { settler: 3 } });
  // The slot is reserved while the settlers travel.
  assert.equal(game._internal.slotsOf(userId).free, 0);
  advance(HOUR * 20);
  const me = game.me(userId);
  assert.equal(me.villages.length, 2);
  const nv = me.villages.find((v) => v.id !== villageId);
  assert.deepEqual({ x: nv.x, y: nv.y }, spot);
  assert.equal(nv.capital, 0);
  assert.match(game.reports(userId)[0].title, /Ny by grundad/);
});

test('jarls lower loyalty and conquer a village; capitals cannot be taken', () => {
  const { game, advance } = world();
  const a = player(game, 'Erövrare', 'danir');
  const d = player(game, 'Offer');
  setLevel(game, a.villageId, 'thing', 5);
  feed(game, a.villageId);
  // The defender gets a second village we can take.
  const dHome = game._internal.getVillage(d.villageId);
  setLevel(game, d.villageId, 'thing', 5);
  give(game, d.villageId, { settler: 3 });
  const spot = freeTileNear(game, dHome);
  game.sendTroops(d.userId, d.villageId, { ...spot, kind: 'settle', units: { settler: 3 } });
  advance(HOUR * 20);
  const second = game.me(d.userId).villages.find((v) => !v.capital);

  // The capital only loses loyalty-free: nothing happens to its owner.
  give(game, a.villageId, { axe: 200, jarl: 4 });
  game.sendTroops(a.userId, a.villageId, { x: dHome.x, y: dHome.y, kind: 'attack', units: { axe: 50, jarl: 1 } });
  advance(HOUR * 30);
  let body = game.readReport(a.userId, game.reports(a.userId)[0].id).body;
  assert.equal(body.conquest.taken, false);
  assert.match(body.conquest.reason, /Huvudgård/);

  // Two waves that land back to back: three jarls take loyalty 100 → 25, the fourth takes the village.
  give(game, a.villageId, { axe: 200, jarl: 4 });
  game.sendTroops(a.userId, a.villageId, { x: second.x, y: second.y, kind: 'attack', units: { axe: 100, jarl: 3 } });
  game.sendTroops(a.userId, a.villageId, { x: second.x, y: second.y, kind: 'attack', units: { axe: 100, jarl: 1 } });
  advance(HOUR * 40);
  const [last, first] = game.reports(a.userId).filter((r) => r.kind === 'battle');
  assert.equal(game.readReport(a.userId, first.id).body.conquest.loyalty, 25);
  body = game.readReport(a.userId, last.id).body;
  assert.equal(body.conquest.taken, true);
  assert.equal(game._internal.getVillage(second.id).user_id, a.userId);
  assert.equal(game.me(a.userId).villages.length, 2);
  assert.equal(game.me(d.userId).villages.length, 1);
  assert.ok(game.reports(d.userId).some((r) => /förlorad/.test(r.title)));
});

test('a raid never conquers, and camps can be conquered', () => {
  const { game, advance } = world();
  game.ensureWorld();
  const a = player(game, 'Lägerjägare', 'danir');
  setLevel(game, a.villageId, 'thing', 5);
  feed(game, a.villageId);
  const home = game._internal.getVillage(a.villageId);
  const camp = game.db.prepare('SELECT * FROM villages WHERE user_id IS NULL ORDER BY (x-?)*(x-?)+(y-?)*(y-?) LIMIT 1').get(home.x, home.x, home.y, home.y);
  give(game, a.villageId, { axe: 2000, jarl: 8 });
  game.sendTroops(a.userId, a.villageId, { x: camp.x, y: camp.y, kind: 'raid', units: { axe: 500, jarl: 4 } });
  advance(HOUR * 60);
  assert.equal(game._internal.getVillage(camp.id).user_id, null);
  game.sendTroops(a.userId, a.villageId, { x: camp.x, y: camp.y, kind: 'attack', units: { axe: 1000, jarl: 4 } });
  advance(HOUR * 60);
  const taken = game._internal.getVillage(camp.id);
  assert.equal(taken.user_id, a.userId);
  assert.equal(taken.npc_level, 0);
  assert.equal(game._internal.homeUnits(a.villageId).jarl, 7);
});

test('messages between players and to the whole alliance', () => {
  const { game } = world();
  const a = player(game, 'Skald');
  const b = player(game, 'Lyssnare');
  const c = player(game, 'Tredje');
  game.sendMessage(a.userId, { to: 'lyssnare', subject: 'Hej', body: 'Vill du handla?' });
  assert.equal(game.me(b.userId).unreadMessages, 1);
  const [m] = game.messages(b.userId, 'in');
  assert.equal(m.other, 'Skald');
  assert.equal(game.readMessage(b.userId, m.id).body, 'Vill du handla?');
  assert.equal(game.me(b.userId).unreadMessages, 0);
  assert.throws(() => game.readMessage(c.userId, m.id), /hittades inte/);
  assert.equal(game.messages(a.userId, 'out').length, 1);
  game.deleteMessage(b.userId, m.id);
  assert.equal(game.messages(b.userId, 'in').length, 0);
  assert.equal(game.messages(a.userId, 'out').length, 1);

  assert.throws(() => game.sendMessage(a.userId, { alliance: true, body: 'x' }), /inte med/);
  game.createAlliance(a.userId, { name: 'Järnbröderna', tag: 'JB' });
  game.inviteToAlliance(a.userId, 'Tredje');
  game.answerInvite(c.userId, game.allianceView(c.userId).invites[0].id, true);
  assert.equal(game.sendMessage(a.userId, { alliance: true, subject: 'Möte', body: 'Ikväll' }).sent, 1);
  assert.match(game.messages(c.userId, 'in')[0].subject, /^\[JB\] Möte/);
});

test('alliances: invite, protect members from each other, leadership passes on', () => {
  const { game } = world();
  const a = player(game, 'Ledare');
  const b = player(game, 'Medlem');
  const x = player(game, 'Utomstående');
  game.createAlliance(a.userId, { name: 'Ulvarna', tag: 'ULV' });
  assert.throws(() => game.createAlliance(x.userId, { name: 'ulvarna', tag: 'XX' }), /upptagen/);
  assert.throws(() => game.inviteToAlliance(b.userId, 'Ledare'), /inte med/);
  game.inviteToAlliance(a.userId, 'Medlem');
  const aid = game.allianceView(b.userId).invites[0].id;
  game.answerInvite(b.userId, aid, true);
  const view = game.allianceView(a.userId).alliance;
  assert.equal(view.members.length, 2);
  assert.equal(game.allianceRanking()[0].tag, 'ULV');

  give(game, a.villageId, { axe: 10 });
  const bv = game._internal.getVillage(b.villageId);
  assert.throws(() => game.sendTroops(a.userId, a.villageId, { x: bv.x, y: bv.y, kind: 'raid', units: { axe: 10 } }), /fölag/);

  assert.throws(() => game.kickMember(b.userId, a.userId), /ledare/);
  game.leaveAlliance(a.userId);
  assert.equal(game.allianceView(b.userId).alliance.role, 'leader');
  game.leaveAlliance(b.userId);
  assert.equal(game.allianceRanking().length, 0);
});
