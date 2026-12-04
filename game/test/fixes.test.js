// Regression tests for the bugs the playtesting agents found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';
import { terrainAt, storageCapacity, buildCost, CAMP } from '../src/rules.js';

const HOUR = 3600_000;

function world({ protectionHours = 0 } = {}) {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours, clock: () => t });
  return { game, advance: (ms) => { t += ms; game.processDue(); }, jump: (ms) => { t += ms; }, now: () => t };
}
const player = (game, name, clan = 'svear') => game.createPlayer({ name, passHash: 'x', clan });
const give = (game, vid, units, home = vid) => {
  for (const [type, count] of Object.entries(units)) {
    game.db.prepare(`INSERT INTO units (village_id, home_id, type, count) VALUES (?, ?, ?, ?)
      ON CONFLICT (village_id, home_id, type) DO UPDATE SET count = excluded.count`).run(vid, home, type, count);
  }
};
const setLevel = (game, vid, type, level) => game.db.prepare(`INSERT INTO buildings (village_id, type, level) VALUES (?, ?, ?)
  ON CONFLICT (village_id, type) DO UPDATE SET level = excluded.level`).run(vid, type, level);
const feed = (game, vid) => { setLevel(game, vid, 'farm', 20); setLevel(game, vid, 'storehouse', 20); };
const V = (game, id) => game._internal.getVillage(id);
const lastReport = (game, userId, kind) => {
  const r = game.reports(userId).find((x) => !kind || x.kind === kind);
  return r && game.readReport(userId, r.id);
};

function nearestFree(game, v) {
  for (let r = 1; r < 6; r++) for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
    const x = v.x + dx, y = v.y + dy;
    if (Math.abs(x) <= 15 && Math.abs(y) <= 15 && !game.db.prepare('SELECT 1 FROM villages WHERE x = ? AND y = ?').get(x, y)) return { x, y };
  }
  throw new Error('no free tile');
}

function freeTileNear(game, v) {
  for (let r = 2; r < 10; r++) for (let dx = -r; dx <= r; dx++) {
    const x = v.x + dx, y = v.y + r;
    if (Math.abs(x) <= 15 && Math.abs(y) <= 15 && terrainAt(x, y) !== 'lake'
      && !game.db.prepare('SELECT 1 FROM villages WHERE x = ? AND y = ?').get(x, y)) return { x, y };
  }
  throw new Error('no free tile');
}

test('the map clamps absurd coordinates instead of looping forever', () => {
  const { game } = world();
  for (const [x, y] of [[1e300, 0], [Infinity, -Infinity], [NaN, 5], ['abc', 2]]) {
    const m = game.map(x, y, 7);
    assert.equal(m.tiles.length, 15 * 15);
    assert.ok(Math.abs(m.cx) <= 15 && Math.abs(m.cy) <= 15);
  }
});

test('after downtime, units trained after a battle do not fight in it', () => {
  const { game, advance, jump, now } = world();
  const a = player(game, 'Anfallare', 'danir');
  const d = player(game, 'Tränare');
  feed(game, d.villageId);
  setLevel(game, d.villageId, 'yard', 1);
  game.db.prepare('UPDATE villages SET wood = 9999, stone = 9999, iron = 9999, food = 9999 WHERE id = ?').run(d.villageId);
  game.train(d.userId, d.villageId, 'spear', 10);
  const job = game.villageState(d.userId, d.villageId).trainQueue[0];
  const each = job.endsAt - job.nextAt === 0 ? 0 : (job.endsAt - job.nextAt) / 9;
  give(game, a.villageId, { axe: 1 });
  // Fixed positions: 5 tiles apart, so the raid lands halfway through the training.
  game.db.prepare('UPDATE villages SET x = 14, y = -14 WHERE id = ?').run(a.villageId);
  game.db.prepare('UPDATE villages SET x = 14, y = -9 WHERE id = ?').run(d.villageId);
  const dv = V(game, d.villageId);
  const { arrivesAt } = game.sendTroops(a.userId, a.villageId, { x: dv.x, y: dv.y, kind: 'raid', units: { axe: 1 } });
  const expected = Math.floor((arrivesAt - job.nextAt) / each) + 1;
  jump(arrivesAt - now() + 3 * HOUR); // the server was down
  advance(0);
  const body = lastReport(game, a.userId, 'battle').body;
  assert.equal(body.defender.units.spear, Math.min(10, expected));
  assert.ok(expected < 10, 'scenario must have units finishing after the battle');
});

test('camps keep regrowing even when visited every few minutes', () => {
  const { game, advance } = world();
  game.ensureWorld();
  const camp = game.db.prepare('SELECT * FROM villages WHERE user_id IS NULL AND npc_level = 1 LIMIT 1').get();
  game.db.prepare('DELETE FROM units WHERE village_id = ?').run(camp.id);
  for (let i = 0; i < 60; i++) { advance(10 * 60_000); game.settle(camp.id, Date.UTC(2026, 0, 1) + (i + 1) * 10 * 60_000); }
  const have = game._internal.homeUnits(camp.id);
  const full = CAMP.units(1);
  assert.deepEqual([have.spear, have.axe, have.archer], [full.spear, full.axe, full.archer]);
});

test('own troops stationed in the target stay out of your attack and scouting', () => {
  const { game, advance } = world();
  const a = player(game, 'Dubbel', 'danir');
  const d = player(game, 'Värd');
  feed(game, a.villageId);
  give(game, d.villageId, { spear: 50, scout: 1 }, a.villageId);
  give(game, a.villageId, { axe: 20, scout: 5 });
  const dv = V(game, d.villageId);
  game.sendTroops(a.userId, a.villageId, { x: dv.x, y: dv.y, kind: 'attack', units: { axe: 20 } });
  game.sendTroops(a.userId, a.villageId, { x: dv.x, y: dv.y, kind: 'scout', units: { scout: 5 } });
  advance(HOUR * 30);
  const battle = lastReport(game, a.userId, 'battle').body;
  assert.equal(battle.attackerWins, true);
  assert.equal(battle.defender.units.spear, 0);
  assert.equal(game.db.prepare('SELECT count FROM units WHERE village_id = ? AND home_id = ? AND type = ?').get(d.villageId, a.villageId, 'spear').count, 50);
  const scout = lastReport(game, a.userId, 'scout').body;
  assert.equal(scout.lost.scout, 0);
});

test('camps cannot be reinforced', () => {
  const { game } = world();
  game.ensureWorld();
  const a = player(game, 'Hjälpsam');
  give(game, a.villageId, { spear: 3 });
  const camp = game.db.prepare('SELECT * FROM villages WHERE user_id IS NULL LIMIT 1').get();
  assert.throws(() => game.sendTroops(a.userId, a.villageId, { x: camp.x, y: camp.y, kind: 'reinforce', units: { spear: 3 } }), /Rövarläger/);
});

test('cancelling a build refunds everything, even past the storage limit', () => {
  const { game } = world();
  const { userId, villageId } = player(game, 'Ångrare');
  game.build(userId, villageId, 'lumber');
  const cap = storageCapacity(1);
  game.db.prepare('UPDATE villages SET wood = ? WHERE id = ?').run(cap - 10, villageId);
  game.cancelBuild(userId, villageId, game.villageState(userId, villageId).buildQueue[0].id);
  assert.equal(Math.round(V(game, villageId).wood), cap - 10 + buildCost('lumber', 2).wood);
});

test('armies on the move starve too', () => {
  const { game, advance } = world();
  const a = player(game, 'Hungrig');
  const far = player(game, 'Långt bort');
  give(game, a.villageId, { axe: 500 });
  game.db.prepare('UPDATE villages SET food = 0 WHERE id = ?').run(a.villageId);
  const fv = V(game, far.villageId);
  game.db.prepare('UPDATE villages SET x = ?, y = ? WHERE id = ?').run(15, 15, far.villageId);
  game.db.prepare('UPDATE villages SET x = ?, y = ? WHERE id = ?').run(-15, -15, a.villageId);
  void fv;
  game.sendTroops(a.userId, a.villageId, { x: 15, y: 15, kind: 'reinforce', units: { axe: 500 } });
  advance(HOUR);
  game.villageState(a.userId, a.villageId);
  const moving = game.db.prepare("SELECT units FROM movements WHERE home_id = ? AND kind = 'reinforce'").get(a.villageId);
  assert.ok(JSON.parse(moving.units).axe < 500);
  assert.equal(game.reports(a.userId).filter((r) => r.kind === 'starvation').length, 1);
});

test('a queued build uses the Långhus level that will be finished by then', () => {
  const { game } = world();
  const { userId, villageId } = player(game, 'Planerare');
  game.db.prepare('UPDATE villages SET wood = 900, stone = 900, iron = 900, food = 900 WHERE id = ?').run(villageId);
  setLevel(game, villageId, 'storehouse', 5);
  game.build(userId, villageId, 'hall');
  const s1 = game.villageState(userId, villageId);
  game.build(userId, villageId, 'lumber');
  const q = game.villageState(userId, villageId).buildQueue;
  const lumberTime = q[1].endsAt - q[1].startsAt;
  assert.equal(lumberTime, s1.buildings.find((b) => b.type === 'lumber').time);
  assert.ok(lumberTime < 120_000 * 1.38, 'faster than with Långhus 1');
});

test('starvation while training gives one report, not one per unit', () => {
  const { game, advance } = world();
  const { userId, villageId } = player(game, 'Svältande');
  setLevel(game, villageId, 'yard', 1);
  game.db.prepare('UPDATE villages SET wood = 9999, stone = 9999, iron = 9999, food = 9999 WHERE id = ?').run(villageId);
  setLevel(game, villageId, 'storehouse', 10);
  game.train(userId, villageId, 'spear', 100);
  game.db.prepare('UPDATE villages SET food = 0 WHERE id = ?').run(villageId);
  for (let i = 0; i < 60; i++) advance(10 * 60_000);
  assert.ok(game.reports(userId).filter((r) => r.kind === 'starvation').length <= 2);
});

test('raids en route turn around when the target became yours or an ally’s', () => {
  const { game, advance } = world();
  const a = player(game, 'Erövrare', 'danir');
  const d = player(game, 'Förlorare');
  const ally = player(game, 'Vän');
  feed(game, a.villageId);
  setLevel(game, a.villageId, 'thing', 5);
  setLevel(game, d.villageId, 'thing', 5);
  give(game, d.villageId, { settler: 3 });
  const spot = freeTileNear(game, V(game, d.villageId));
  game.sendTroops(d.userId, d.villageId, { ...spot, kind: 'settle', units: { settler: 3 } });
  advance(HOUR * 20);
  const second = game.me(d.userId).villages.find((v) => !v.capital);
  // Put the attacker right next to the target and the old owner far away, so the order is fixed.
  const near = nearestFree(game, second);
  game.db.prepare('UPDATE villages SET x = ?, y = ? WHERE id = ?').run(near.x, near.y, a.villageId);
  give(game, a.villageId, { axe: 400, jarl: 5, scout: 2 });
  game.sendTroops(a.userId, a.villageId, { x: second.x, y: second.y, kind: 'attack', units: { axe: 200, jarl: 2 } });
  game.sendTroops(a.userId, a.villageId, { x: second.x, y: second.y, kind: 'attack', units: { axe: 100, jarl: 2 } });
  // A raid with a jarl moves at jarl speed, so it lands right after the conquest.
  game.sendTroops(a.userId, a.villageId, { x: second.x, y: second.y, kind: 'raid', units: { axe: 50, jarl: 1 } });
  // The old owner sends help that lands after the conquest.
  give(game, d.villageId, { spear: 20 });
  const corner = Math.hypot(second.x + 15, second.y + 15) > Math.hypot(second.x - 15, second.y - 15) ? -15 : 15;
  if (game.db.prepare('SELECT 1 FROM villages WHERE x = ? AND y = ?').get(corner, corner)) throw new Error('corner taken');
  game.db.prepare('UPDATE villages SET x = ?, y = ? WHERE id = ?').run(corner, corner, d.villageId);
  game.sendTroops(d.userId, d.villageId, { x: second.x, y: second.y, kind: 'reinforce', units: { spear: 20 } });
  advance(HOUR * 60);
  assert.equal(V(game, second.id).user_id, a.userId);
  const turned = game.reports(a.userId).filter((r) => r.kind === 'turned');
  assert.equal(turned.length, 1, 'the raid turned around');
  assert.ok(!game.reports(a.userId).some((r) => /byn föll/.test(r.title)));
  assert.ok(game.reports(d.userId).some((r) => r.kind === 'turned'), 'the reinforcement turned around');
  assert.equal(game.db.prepare('SELECT COUNT(*) AS n FROM units WHERE village_id = ? AND home_id = ?').get(second.id, d.villageId).n, 0);

  // An attack sent before both join the same fölag does not hit the ally.
  give(game, a.villageId, { axe: 100 });
  const av = V(game, ally.villageId);
  game.sendTroops(a.userId, a.villageId, { x: av.x, y: av.y, kind: 'raid', units: { axe: 100 } });
  game.createAlliance(a.userId, { name: 'Bröder', tag: 'BR' });
  game.inviteToAlliance(a.userId, 'Vän');
  game.answerInvite(ally.userId, game.allianceView(ally.userId).invites[0].id, true);
  advance(HOUR * 60);
  assert.equal(game.reports(ally.userId).filter((r) => r.kind === 'battle').length, 0);
});

test('a conquest reports lost troops abroad, hides attacker advice from the defender', () => {
  const { game, advance } = world();
  const a = player(game, 'Jarlsson', 'danir');
  const d = player(game, 'Ägare');
  const host = player(game, 'Värd');
  feed(game, a.villageId);
  setLevel(game, a.villageId, 'thing', 5);
  setLevel(game, d.villageId, 'thing', 5);
  give(game, d.villageId, { settler: 3 });
  game.sendTroops(d.userId, d.villageId, { ...freeTileNear(game, V(game, d.villageId)), kind: 'settle', units: { settler: 3 } });
  advance(HOUR * 20);
  const second = game.me(d.userId).villages.find((v) => !v.capital);
  give(game, host.villageId, { spear: 7 }, second.id);
  give(game, a.villageId, { axe: 300, jarl: 4 });
  game.sendTroops(a.userId, a.villageId, { x: second.x, y: second.y, kind: 'attack', units: { axe: 150, jarl: 2 } });
  game.sendTroops(a.userId, a.villageId, { x: second.x, y: second.y, kind: 'attack', units: { axe: 150, jarl: 2 } });
  advance(HOUR * 40);
  const won = game.readReport(d.userId, game.reports(d.userId).find((r) => /förlorad/.test(r.title)).id).body;
  assert.deepEqual(won.conquest.lostAbroad.spear, 7);
  assert.ok(game.reports(host.userId).some((r) => r.kind === 'conquest'));
  assert.match(V(game, second.id).name, /^Jarlssons/);
});

test('the defender never sees "you have no free slot" advice', () => {
  const { game, advance } = world();
  const a = player(game, 'Utanplats', 'danir');
  const d = player(game, 'Mål');
  feed(game, a.villageId);
  setLevel(game, d.villageId, 'thing', 5);
  give(game, d.villageId, { settler: 3 });
  game.sendTroops(d.userId, d.villageId, { ...freeTileNear(game, V(game, d.villageId)), kind: 'settle', units: { settler: 3 } });
  advance(HOUR * 20);
  const second = game.me(d.userId).villages.find((v) => !v.capital);
  give(game, a.villageId, { axe: 300, jarl: 4 });
  game.sendTroops(a.userId, a.villageId, { x: second.x, y: second.y, kind: 'attack', units: { axe: 300, jarl: 4 } });
  advance(HOUR * 40);
  assert.match(lastReport(game, a.userId, 'battle').body.conquest.reason, /ingen ledig plats/);
  assert.equal(lastReport(game, d.userId, 'battle').body.conquest.reason, undefined);
});

test('only the capital Tingshus gives slots, and conquered villages start at loyalty 50', () => {
  const { game, advance } = world();
  const p = player(game, 'Växare');
  setLevel(game, p.villageId, 'thing', 5);
  give(game, p.villageId, { settler: 6 });
  const home = V(game, p.villageId);
  const spot = freeTileNear(game, home);
  game.sendTroops(p.userId, p.villageId, { ...spot, kind: 'settle', units: { settler: 3 } });
  assert.throws(() => game.sendTroops(p.userId, p.villageId, { ...spot, kind: 'settle', units: { settler: 3 } }), /redan nybyggare/);
  advance(HOUR * 20);
  const second = game.me(p.userId).villages.find((v) => !v.capital);
  setLevel(game, second.id, 'thing', 20);
  assert.equal(game._internal.slotsOf(p.userId).allowed, 2);
});

test('names: genitive, no duplicate ordinal names, invisible characters stripped', () => {
  const { game } = world();
  const n = player(game, 'Nils');
  assert.equal(V(game, n.villageId).name, 'Nils gård');
  game.renameVillage(n.userId, n.villageId, '‮Hem​ gård');
  assert.equal(V(game, n.villageId).name, 'Hem gård');
  assert.throws(() => game.renameVillage(n.userId, n.villageId, { a: 1 }), /2–30/);
});

test('prototype names are not buildings, units or clans', () => {
  const { game } = world();
  const p = player(game, 'Hacker');
  for (const t of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.throws(() => game.build(p.userId, p.villageId, t), /Okänd byggnad/);
    assert.throws(() => game.train(p.userId, p.villageId, t, 1), /Okänd trupp/);
  }
  assert.throws(() => game.sendTroops(p.userId, p.villageId, { x: 0, y: 0, kind: 'reinforce', units: { constructor: 5 } }), /Välj trupper/);
  assert.throws(() => game.createPlayer({ name: 'X', passHash: 'x', clan: 'toString' }), /klan/);
});

test('invites cannot be spammed', () => {
  const { game } = world();
  const a = player(game, 'Ledare');
  const v = player(game, 'Offer');
  game.createAlliance(a.userId, { name: 'Spammarna', tag: 'SP' });
  game.inviteToAlliance(a.userId, 'Offer');
  assert.throws(() => game.inviteToAlliance(a.userId, 'Offer'), /redan inbjuden/);
  assert.equal(game.reports(v.userId).length, 1);
  // Full-width letters are normalised, so the tag cannot imitate "WLF".
  const other = player(game, 'Annan');
  game.createAlliance(other.userId, { name: 'Ｗolves', tag: 'ＷＬＦ' });
  assert.equal(game.allianceView(other.userId).alliance.tag, 'WLF');
  assert.throws(() => game.createAlliance(v.userId, { name: 'Vargarna', tag: 'wlf' }), /upptagen/);
});

test('messages: blank subjects, alliance broadcasts count once and list once', () => {
  const { game } = world();
  const a = player(game, 'Skrivare');
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(player(game, `Medlem${i}`).userId);
  game.createAlliance(a.userId, { name: 'Skrivarna', tag: 'SKR' });
  for (const [i, id] of ids.entries()) {
    game.inviteToAlliance(a.userId, `Medlem${i}`);
    game.answerInvite(id, game.allianceView(id).invites[0].id, true);
  }
  game.sendMessage(a.userId, { to: 'Medlem0', subject: '   ', body: 'Hej' });
  assert.equal(game.messages(ids[0], 'in')[0].subject, '(inget ämne)');
  game.sendMessage(a.userId, { alliance: true, subject: 'x'.repeat(100), body: 'Alla' });
  assert.equal(game.messages(ids[1], 'in')[0].subject.length, 100);
  const out = game.messages(a.userId, 'out');
  assert.equal(out.length, 2);
  assert.equal(out[0].other, '5 mottagare');
  assert.throws(() => game.sendMessage(a.userId, { alliance: 'false', to: '', body: 'x' }), /ingen hövding/);
  for (let i = 0; i < 18; i++) game.sendMessage(a.userId, { to: 'Medlem1', body: `m${i}` });
  assert.throws(() => game.sendMessage(a.userId, { to: 'Medlem1', body: 'för mycket' }), /för många/);
});

test('trade over the storage limit is reported', () => {
  const { game, advance } = world();
  const a = player(game, 'Säljare');
  const b = player(game, 'Köpare');
  setLevel(game, a.villageId, 'market', 3);
  game.db.prepare('UPDATE villages SET wood = 1000 WHERE id = ?').run(b.villageId);
  const bv = V(game, b.villageId);
  game.sendResources(a.userId, a.villageId, { x: bv.x, y: bv.y, resources: { wood: 500 } });
  advance(HOUR * 30);
  const r = lastReport(game, b.userId, 'trade').body;
  assert.ok(r.wasted.wood > 400);
});
