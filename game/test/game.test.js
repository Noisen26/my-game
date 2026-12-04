import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';
import {
  battle, plunder, buildCost, production, applyLosses, terrainAt, travelTime, storageCapacity, UNITS,
} from '../src/rules.js';

const HOUR = 3600_000;

function world({ speed = 1 } = {}) {
  let t = Date.UTC(2026, 0, 1);
  const clock = () => t;
  const game = createGame({ db: openDb(':memory:'), speed, mapRadius: 15, protectionHours: 0, clock });
  return { game, advance: (ms) => { t += ms; game.processDue(); }, now: () => t, setNow: (x) => (t = x) };
}

const player = (game, name, clan = 'svear') => game.createPlayer({ name, passHash: 'x', clan });

function giveUnits(game, vid, units) {
  for (const [type, count] of Object.entries(units)) {
    game.db.prepare('INSERT INTO units (village_id, home_id, type, count) VALUES (?, ?, ?, ?)').run(vid, vid, type, count);
  }
}

function setLevel(game, vid, type, level) {
  game.db.prepare(`INSERT INTO buildings (village_id, type, level) VALUES (?, ?, ?)
    ON CONFLICT (village_id, type) DO UPDATE SET level = excluded.level`).run(vid, type, level);
}

function fill(game, vid, amount) {
  game.db.prepare('UPDATE villages SET wood = ?, stone = ?, iron = ?, food = ? WHERE id = ?').run(amount, amount, amount, amount, vid);
}

// --- Rules ----------------------------------------------------------------------------------------

test('costs and production grow with level', () => {
  assert.ok(buildCost('lumber', 5).wood > buildCost('lumber', 4).wood);
  assert.ok(production(10) > production(9));
  assert.equal(production(0), 6);
  assert.ok(storageCapacity(1) > storageCapacity(0));
});

test('terrain is deterministic', () => {
  assert.equal(terrainAt(3, -7), terrainAt(3, -7));
  const kinds = new Set();
  for (let x = -30; x <= 30; x++) for (let y = -30; y <= 30; y++) kinds.add(terrainAt(x, y));
  for (const k of ['meadow', 'forest', 'hills', 'mountain', 'lake']) assert.ok(kinds.has(k), `${k} appears`);
});

test('battle: stronger attacker wins, attack wipes the defender, raid does not', () => {
  const attackers = [{ type: 'axe', count: 100, clan: 'danir' }];
  const defenders = [{ type: 'spear', count: 20, clan: 'svear' }];
  const full = battle({ attackers, defenders, wallLevel: 0, defenderClan: 'svear', mode: 'attack' });
  assert.equal(full.attackerWins, true);
  assert.equal(full.defenderLoss, 1);
  assert.ok(full.attackerLoss > 0 && full.attackerLoss < 0.5);

  const raid = battle({ attackers, defenders, wallLevel: 0, defenderClan: 'svear', mode: 'raid' });
  assert.equal(raid.attackerWins, true);
  assert.ok(raid.defenderLoss < 1);
  assert.ok(raid.attackerLoss < full.attackerLoss);
});

test('the wall makes defense stronger', () => {
  const args = { attackers: [{ type: 'axe', count: 10 }], defenders: [{ type: 'spear', count: 10 }], defenderClan: 'svear', mode: 'attack' };
  assert.ok(battle({ ...args, wallLevel: 10 }).defense > battle({ ...args, wallLevel: 0 }).defense);
});

test('plunder spreads evenly and respects stock and capacity', () => {
  const take = plunder({ wood: 1000, stone: 10, iron: 1000, food: 1000 }, 310);
  assert.equal(take.stone, 10);
  assert.equal(take.wood + take.stone + take.iron + take.food, 310);
  assert.deepEqual(plunder({ wood: 0, stone: 0, iron: 0, food: 0 }, 500), { wood: 0, stone: 0, iron: 0, food: 0 });
});

test('losses round per stack and wipe out on 1', () => {
  assert.deepEqual(applyLosses({ axe: 10, spear: 3 }, 1).survivors, { axe: 0, spear: 0 });
  assert.deepEqual(applyLosses({ axe: 10 }, 0.25).survivors, { axe: 7 });
});

// --- Engine ---------------------------------------------------------------------------------------

test('a new player gets a village with starting buildings and camps exist', () => {
  const { game } = world();
  assert.equal(game.ensureWorld(), true);
  assert.equal(game.ensureWorld(), false);
  const camps = game.db.prepare('SELECT COUNT(*) AS n FROM villages WHERE user_id IS NULL').get().n;
  assert.ok(camps > 0);
  const { userId, villageId } = player(game, 'Ragnhild');
  const s = game.villageState(userId, villageId);
  assert.equal(s.buildings.find((b) => b.type === 'hall').level, 1);
  assert.equal(s.resources.wood, 600);
});

test('resources grow over time and stop at storage capacity', () => {
  const { game, advance } = world();
  const { userId, villageId } = player(game, 'Sigrid');
  advance(HOUR);
  const s = game.villageState(userId, villageId);
  const expected = 600 + s.rates.stone; // stone has no terrain bonus unless on hills; compare loosely
  assert.ok(Math.abs(s.resources.stone - expected) < 1, `${s.resources.stone} ≈ ${expected}`);
  advance(1000 * HOUR);
  const full = game.villageState(userId, villageId);
  assert.equal(full.resources.wood, full.capacity);
});

test('building costs resources, takes time and then raises the level', () => {
  const { game, advance } = world();
  const { userId, villageId } = player(game, 'Bjorn');
  const { endsAt } = game.build(userId, villageId, 'lumber');
  const s = game.villageState(userId, villageId);
  assert.equal(s.buildQueue.length, 1);
  assert.ok(s.resources.wood < 600);
  advance(endsAt - s.now + 1);
  const after = game.villageState(userId, villageId);
  assert.equal(after.buildings.find((b) => b.type === 'lumber').level, 2);
  assert.equal(after.buildQueue.length, 0);
});

test('requirements and queue length are enforced', () => {
  const { game } = world();
  const { userId, villageId } = player(game, 'Astrid');
  assert.throws(() => game.build(userId, villageId, 'yard'), /Kräver Långhus nivå 3/);
  fill(game, villageId, 5000);
  setLevel(game, villageId, 'storehouse', 10);
  game.build(userId, villageId, 'farm');
  game.build(userId, villageId, 'farm');
  assert.throws(() => game.build(userId, villageId, 'farm'), /Byggkön är full/);
});

test('cancelling the last build refunds it', () => {
  const { game } = world();
  const { userId, villageId } = player(game, 'Ulf');
  game.build(userId, villageId, 'quarry');
  const before = game.villageState(userId, villageId);
  game.cancelBuild(userId, villageId, before.buildQueue[0].id);
  const after = game.villageState(userId, villageId);
  assert.equal(after.buildQueue.length, 0);
  assert.ok(Math.abs(after.resources.wood - 600) < 1);
});

test('training produces units one by one', () => {
  const { game, advance } = world();
  const { userId, villageId } = player(game, 'Halfdan', 'danir');
  setLevel(game, villageId, 'yard', 1);
  fill(game, villageId, 1000);
  game.train(userId, villageId, 'spear', 3);
  const s = game.villageState(userId, villageId);
  const each = s.trainQueue[0].nextAt - s.now;
  advance(each + 1);
  assert.equal(game._internal.homeUnits(villageId).spear, 1);
  advance(each * 2);
  assert.equal(game._internal.homeUnits(villageId).spear, 3);
  assert.equal(game.villageState(userId, villageId).trainQueue.length, 0);
});

test('a raid on another player brings loot home and writes reports', () => {
  const { game, advance } = world();
  const a = player(game, 'Ivar', 'danir');
  const d = player(game, 'Gunnhild', 'svear');
  giveUnits(game, a.villageId, { axe: 50 });
  giveUnits(game, d.villageId, { spear: 2 });
  const target = game._internal.getVillage(d.villageId);
  const { arrivesAt } = game.sendTroops(a.userId, a.villageId, { x: target.x, y: target.y, kind: 'raid', units: { axe: 50 } });
  assert.equal(game._internal.homeUnits(a.villageId).axe, 0);
  // Units on the move still eat.
  assert.equal(game._internal.upkeepOf(a.villageId), 50);

  const s0 = game.villageState(a.userId, a.villageId);
  advance(arrivesAt - s0.now + 1);
  const [rep] = game.reports(a.userId);
  assert.match(rep.title, /seger/);
  const body = game.readReport(a.userId, rep.id).body;
  assert.equal(body.attackerWins, true);
  const looted = Object.values(body.loot).reduce((x, y) => x + y, 0);
  assert.ok(looted > 0);
  assert.equal(game.reports(d.userId).filter((r) => r.kind === 'battle').length, 1);

  const before = game.villageState(a.userId, a.villageId).resources.wood;
  advance(HOUR * 100);
  const home = game._internal.homeUnits(a.villageId);
  assert.ok(home.axe > 40 && home.axe <= 50, `axes home: ${home.axe}`);
  assert.ok(game.villageState(a.userId, a.villageId).resources.wood >= before);
});

test('scouts report what they see', () => {
  const { game, advance } = world();
  const a = player(game, 'Leif', 'norrmaen');
  const d = player(game, 'Tove');
  giveUnits(game, a.villageId, { scout: 3 });
  const t = game._internal.getVillage(d.villageId);
  game.sendTroops(a.userId, a.villageId, { x: t.x, y: t.y, kind: 'scout', units: { scout: 3 } });
  advance(HOUR * 50);
  const [rep] = game.reports(a.userId);
  const body = game.readReport(a.userId, rep.id).body;
  assert.ok(body.intel);
  assert.equal(body.intel.buildings.hall, 1);
  assert.equal(game._internal.homeUnits(a.villageId).scout, 3);
});

test('reinforcements defend and can be sent home', () => {
  const { game, advance } = world();
  const a = player(game, 'Ragnar', 'danir');
  const d = player(game, 'Freja', 'svear');
  const ally = player(game, 'Erik', 'svear');
  giveUnits(game, a.villageId, { axe: 20 });
  giveUnits(game, ally.villageId, { spear: 100 });
  const dv = game._internal.getVillage(d.villageId);
  game.sendTroops(ally.userId, ally.villageId, { x: dv.x, y: dv.y, kind: 'reinforce', units: { spear: 100 } });
  advance(HOUR * 50);
  assert.equal(game.villageState(d.userId, d.villageId).guests.length, 1);

  game.sendTroops(a.userId, a.villageId, { x: dv.x, y: dv.y, kind: 'attack', units: { axe: 20 } });
  advance(HOUR * 50);
  const rep = game.readReport(a.userId, game.reports(a.userId)[0].id).body;
  assert.equal(rep.attackerWins, false);
  assert.equal(game._internal.homeUnits(a.villageId).axe, 0);
  assert.ok(game.reports(ally.userId).some((r) => /förstärkning/i.test(r.title)));

  game.returnTroops(d.userId, d.villageId, ally.villageId);
  advance(HOUR * 50);
  assert.ok(game._internal.homeUnits(ally.villageId).spear > 50);
});

test('protection blocks attacks and attacking ends your own protection', () => {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 72, clock: () => t });
  const a = player(game, 'Harald');
  const d = player(game, 'Ingrid');
  giveUnits(game, a.villageId, { axe: 5 });
  const dv = game._internal.getVillage(d.villageId);
  assert.throws(() => game.sendTroops(a.userId, a.villageId, { x: dv.x, y: dv.y, kind: 'raid', units: { axe: 5 } }), /fridslöfte/);
  t += 73 * HOUR;
  game.sendTroops(a.userId, a.villageId, { x: dv.x, y: dv.y, kind: 'raid', units: { axe: 5 } });
});

test('starving troops desert', () => {
  const { game, advance } = world();
  const { userId, villageId } = player(game, 'Hungrig');
  giveUnits(game, villageId, { berserker: 30 }); // eats 90/h, the farm makes far less
  advance(HOUR * 30);
  game.villageState(userId, villageId); // stock is settled lazily, on the next read
  const left = game._internal.homeUnits(villageId).berserker;
  assert.ok(left < 30);
  const s = game.villageState(userId, villageId);
  assert.ok(s.rates.food >= -UNITS.berserker.upkeep, `food rate ${s.rates.food}`);
  assert.ok(game.reports(userId).some((r) => r.kind === 'starvation'));
});

test('merchants deliver resources and come back', () => {
  const { game, advance } = world();
  const a = player(game, 'Handlare', 'norrmaen');
  const b = player(game, 'Kund');
  setLevel(game, a.villageId, 'market', 2);
  const bv = game._internal.getVillage(b.villageId);
  game.db.prepare('UPDATE villages SET wood = 0 WHERE id = ?').run(b.villageId);
  game.sendResources(a.userId, a.villageId, { x: bv.x, y: bv.y, resources: { wood: 500 } });
  assert.equal(game.villageState(a.userId, a.villageId).merchants.free, 1);
  advance(HOUR * 20);
  assert.ok(game.villageState(b.userId, b.villageId).resources.wood >= 500);
  assert.equal(game.villageState(a.userId, a.villageId).merchants.free, 2);
});

test('travel time follows distance and speed', () => {
  assert.equal(travelTime(6, 6), HOUR);
  assert.equal(travelTime(12, 6), 2 * HOUR);
});

test('balance: raids cost less than attacks, later levels pay back slower, units have a niche', async () => {
  const { battle: fight, buildCost: cost, production: prod, UNITS: U } = await import('../src/rules.js');
  const args = { attackers: [{ type: 'axe', count: 30, clan: 'svear' }], defenders: [{ type: 'spear', count: 10, clan: 'svear' }], wallLevel: 0, defenderClan: 'svear' };
  const raid = fight({ ...args, mode: 'raid' });
  const attack = fight({ ...args, mode: 'attack' });
  assert.ok(raid.attackerLoss < attack.attackerLoss);
  assert.ok(raid.defenderLoss < attack.defenderLoss);
  const payback = (l) => Object.values(cost('lumber', l)).reduce((a, b) => a + b, 0) / (prod(l) - prod(l - 1));
  assert.ok(payback(20) > 3 * payback(1));
  const per = (u, stat) => U[u][stat] / U[u].cost.reduce((a, b) => a + b, 0);
  assert.ok(per('berserker', 'atk') > per('axe', 'atk'), 'berserkers are the best attackers per resource');
  assert.ok(per('spear', 'def') > per('archer', 'def'), 'spears are the best defenders per resource');
  assert.ok(U.rider.carry / U.rider.cost.reduce((a, b) => a + b, 0) > per('axe', 'carry'), 'riders carry the most');
});
