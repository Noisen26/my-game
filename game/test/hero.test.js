import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';
import { heroXpFor, HERO, UNITS } from '../src/rules.js';

const HOUR = 3600_000;

function world() {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 0, clock: () => t });
  return { game, advance: (ms) => { t += ms; game.processDue(); } };
}
const player = (game, name, clan = 'danir') => game.createPlayer({ name, passHash: 'x', clan });
const give = (game, vid, units) => {
  for (const [type, count] of Object.entries(units)) {
    game.db.prepare(`INSERT INTO units (village_id, home_id, type, count) VALUES (?, ?, ?, ?)
      ON CONFLICT (village_id, home_id, type) DO UPDATE SET count = excluded.count`).run(vid, vid, type, count);
  }
};
const setLevel = (game, vid, type, level) => game.db.prepare(`INSERT INTO buildings (village_id, type, level) VALUES (?, ?, ?)
  ON CONFLICT (village_id, type) DO UPDATE SET level = excluded.level`).run(vid, type, level);

test('every player starts with a champion at the capital, which cannot be trained or starve', () => {
  const { game, advance } = world();
  const p = player(game, 'Torkel');
  assert.equal(game._internal.homeUnits(p.villageId).hero, 1);
  const view = game.heroView(p.userId);
  assert.equal(view.level, 0);
  assert.equal(view.alive, true);
  assert.equal(view.where.id, p.villageId);
  setLevel(game, p.villageId, 'yard', 1);
  assert.throws(() => game.train(p.userId, p.villageId, 'hero', 1), /Okänd trupp/);
  // An army far too big for the farm starves, but the champion stays.
  give(game, p.villageId, { spear: 500 });
  advance(HOUR * 20);
  game.villageState(p.userId, p.villageId); // starvation is settled when the village is looked at
  assert.equal(game._internal.homeUnits(p.villageId).hero, 1);
  assert.ok(game._internal.homeUnits(p.villageId).spear < 500);
});

test('the champion gains experience, levels up and spends points on skills that change battles', () => {
  const { game, advance } = world();
  const a = player(game, 'Kämpande');
  const d = player(game, 'Måltavla', 'svear');
  setLevel(game, a.villageId, 'farm', 20);
  // Enough experience for level 2 straight away.
  game.db.prepare('UPDATE heroes SET xp = ? WHERE user_id = ?').run(heroXpFor(2), a.userId);
  assert.equal(game.heroView(a.userId).free, 2);
  game.heroSkill(a.userId, 'leader');
  game.heroSkill(a.userId, 'strength');
  assert.throws(() => game.heroSkill(a.userId, 'shield'), /inga poäng/);
  assert.throws(() => game.heroSkill(a.userId, 'magic'), /Okänd/);
  const view = game.heroView(a.userId);
  assert.equal(view.atk, UNITS.hero.atk + HERO.strengthPerPoint);

  // Attack with the champion: Anförare raises the attack value of the whole army.
  give(game, a.villageId, { axe: 100 });
  give(game, d.villageId, { spear: 30 });
  const target = game._internal.getVillage(d.villageId);
  game.sendTroops(a.userId, a.villageId, { x: target.x, y: target.y, kind: 'attack', units: { axe: 100, hero: 1 } });
  assert.equal(game.heroView(a.userId).where, null);
  assert.ok(game.heroView(a.userId).moving);
  advance(HOUR * 30);
  const report = game.reports(a.userId).find((r) => r.kind === 'battle');
  const body = game.readReport(a.userId, report.id).body;
  const clanAtk = 1.12; // danir
  const expected = Math.round((100 * 45 + UNITS.hero.atk + HERO.strengthPerPoint) * clanAtk * (1 + HERO.leaderPerPoint));
  assert.equal(body.attack, expected);
  assert.equal(body.attackerWins, true);
  const after = game.heroView(a.userId);
  assert.ok(after.xp > heroXpFor(2), 'experience from the 30 spears and the defending champion');
  assert.equal(after.where.id, a.villageId, 'home again');
});

test('a fallen champion is raised again at the capital for resources and time', () => {
  const { game, advance } = world();
  const a = player(game, 'Dumdristig');
  const d = player(game, 'Fästning', 'svear');
  give(game, d.villageId, { spear: 200 });
  const target = game._internal.getVillage(d.villageId);
  game.sendTroops(a.userId, a.villageId, { x: target.x, y: target.y, kind: 'attack', units: { hero: 1 } });
  advance(HOUR * 30);
  const fallen = game.heroView(a.userId);
  assert.equal(fallen.alive, false);
  assert.ok(game.reports(a.userId).some((r) => r.kind === 'hero' && /fallit/.test(r.title)));
  assert.throws(() => game.sendTroops(a.userId, a.villageId, { x: target.x, y: target.y, kind: 'attack', units: { hero: 1 } }), /bara 0/);

  game.db.prepare('UPDATE villages SET wood = 1000, stone = 1000, iron = 1000, food = 1000 WHERE id = ?').run(a.villageId);
  const { endsAt } = game.reviveHero(a.userId);
  assert.throws(() => game.reviveHero(a.userId), /redan/);
  assert.ok(game.heroView(a.userId).reviving);
  advance(endsAt - Date.UTC(2026, 0, 1) - HOUR * 30 + 1000);
  const back = game.heroView(a.userId);
  assert.equal(back.alive, true);
  assert.equal(back.where.id, a.villageId);
  assert.throws(() => game.reviveHero(a.userId), /lever/);
});

test('the overview lists every village with stock, queues, troops and incoming attacks', () => {
  const { game } = world();
  const a = player(game, 'Översiktlig');
  const d = player(game, 'Angripare');
  give(game, d.villageId, { axe: 5 });
  const av = game._internal.getVillage(a.villageId);
  game.build(a.userId, a.villageId, 'farm');
  game.sendTroops(d.userId, d.villageId, { x: av.x, y: av.y, kind: 'raid', units: { axe: 5 } });
  const o = game.overview(a.userId);
  assert.equal(o.villages.length, 1);
  const v = o.villages[0];
  assert.equal(v.capital, true);
  assert.equal(v.build.length, 1);
  assert.equal(v.units.hero, 1);
  assert.equal(v.incoming.count, 1);
  assert.ok(v.incoming.first > o.now);
  assert.ok(v.capacity > 0);
});
