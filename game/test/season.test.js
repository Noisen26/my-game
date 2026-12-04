import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';
import { STONE } from '../src/rules.js';

const HOUR = 3600_000;

function world({ gloryGoal = 10 } = {}) {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 0, stoneDays: 1, gloryGoal, clock: () => t });
  game.ensureWorld();
  return { game, now: () => t, advance: (ms) => { t += ms; game.processDue(); } };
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
const stones = (game) => game.db.prepare('SELECT * FROM villages WHERE is_stone = 1 ORDER BY stone_big DESC, id').all();

/** Send an army big enough for the draugar, with four jarls, and wait for the result. */
function takeStone(game, advance, p, stone) {
  setLevel(game, p.villageId, 'farm', 20);
  setLevel(game, p.villageId, 'storehouse', 20);
  give(game, p.villageId, { berserker: 1200, jarl: 4 });
  game.sendTroops(p.userId, p.villageId, { x: stone.x, y: stone.y, kind: 'attack', units: { berserker: 1200, jarl: 4 } });
  advance(HOUR * 15);
}

test('rune stones rise after the set time, guarded by draugar', () => {
  const { game, advance } = world();
  const p = player(game, 'Sigrid');
  assert.equal(stones(game).length, 0);
  assert.equal(game.me(p.userId).season.risen, false);
  advance(HOUR * 25);
  const list = stones(game);
  assert.equal(list.length, 7); // the great stone and a ring of six on a small map
  assert.equal(list[0].stone_big, 1);
  assert.equal(list[0].user_id, null);
  assert.equal(game._internal.homeUnits(list[0].id).berserker, STONE.guards.berserker);
  assert.ok(game.reports(p.userId).some((r) => r.kind === 'glory' && /rest sig/.test(r.title)));
  const tile = game.map(list[0].x, list[0].y, 1).tiles.find((t) => t.x === list[0].x && t.y === list[0].y);
  assert.deepEqual(tile.village.stone, { glory: STONE.bigGloryPerHour, big: true });
  // Nobody can trade with or reinforce the draugar.
  give(game, p.villageId, { spear: 5 });
  assert.throws(() => game.sendTroops(p.userId, p.villageId, { x: list[0].x, y: list[0].y, kind: 'reinforce', units: { spear: 5 } }), /Draugarna/);
});

test('taking a stone needs no village slot, earns glory for the fölag, and the first to the goal wins', () => {
  const { game, advance } = world({ gloryGoal: 10 });
  const a = player(game, 'Halvdan');
  const b = player(game, 'Åsa');
  game.createAlliance(a.userId, { name: 'Runristarna', tag: 'RUN' });
  advance(HOUR * 25);
  const [big] = stones(game);
  takeStone(game, advance, a, big);
  const held = game._internal.getVillage(big.id);
  assert.equal(held.user_id, a.userId, 'the stone was taken');
  assert.equal(held.name, STONE.bigName, 'a stone keeps its name');
  assert.equal(game._internal.slotsOf(a.userId).used, 1, 'stones do not use a village slot');
  assert.equal(game.me(a.userId).villages.length, 1);
  assert.equal(game.me(a.userId).stones.length, 1);
  assert.ok(game.reports(b.userId).some((r) => r.kind === 'glory' && /har tagit/.test(r.title)), 'everyone hears of it');

  // Stones cannot be built on or traded with.
  assert.throws(() => game.build(a.userId, big.id, 'farm'), /runsten/);
  assert.throws(() => game.renameVillage(a.userId, big.id, 'Min sten'), /runsten/);

  const before = game.gloryView();
  assert.equal(before.standings[0].name, 'Runristarna');
  assert.equal(before.standings[0].rate, STONE.bigGloryPerHour);
  advance(HOUR * 6);
  const view = game.gloryView();
  assert.ok(view.winner, 'the season has a winner');
  assert.equal(view.winner.kind, 'alliance');
  assert.equal(view.winner.tag, 'RUN');
  assert.ok(game.reports(b.userId).some((r) => /vunnit säsongen/.test(r.title)));
  // Glory stops counting once the season is decided.
  const glory = game.db.prepare('SELECT glory FROM alliances').get().glory;
  advance(HOUR * 10);
  assert.equal(game.db.prepare('SELECT glory FROM alliances').get().glory, glory);
});

test('a stone held by a protected player can still be attacked, and a player without fölag earns glory alone', () => {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 1000, stoneDays: 1, gloryGoal: 1000, clock: () => t });
  game.ensureWorld();
  const advance = (ms) => { t += ms; game.processDue(); };
  const a = player(game, 'Ensam');
  const b = player(game, 'Utmanare');
  advance(HOUR * 25);
  const [big] = stones(game);
  takeStone(game, advance, a, big);
  assert.equal(game._internal.getVillage(big.id).user_id, a.userId);
  advance(HOUR * 3);
  assert.ok(game.db.prepare('SELECT glory FROM users WHERE id = ?').get(a.userId).glory > 0);
  give(game, b.villageId, { axe: 10 });
  // b is under protection too, so attacking would normally be refused for a's villages; the stone is open.
  const home = game._internal.getVillage(a.villageId);
  assert.throws(() => game.sendTroops(b.userId, b.villageId, { x: home.x, y: home.y, kind: 'raid', units: { axe: 10 } }), /fridslöfte/);
  game.sendTroops(b.userId, b.villageId, { x: big.x, y: big.y, kind: 'raid', units: { axe: 10 } });
});

test('after the winner\'s days of glory a new season starts: hall of fame, fresh villages, accounts kept', () => {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 0, stoneDays: 1, gloryGoal: 5, resetDays: 1, clock: () => t });
  game.ensureWorld();
  const advance = (ms) => { t += ms; game.processDue(); };
  const a = player(game, 'Segrare');
  const b = player(game, 'Tvåa');
  game.createAlliance(a.userId, { name: 'Vinnarna', tag: 'VIN' });
  setLevel(game, b.villageId, 'farm', 9);
  advance(HOUR * 25);
  const [big] = stones(game);
  takeStone(game, advance, a, big);
  advance(HOUR * 3);
  const won = game.gloryView();
  assert.ok(won.winner);
  assert.ok(won.resetAt > t);
  assert.equal(game.me(a.userId).season.number, 1);

  advance(HOUR * 25);
  const fame = game.hallOfFame();
  assert.equal(fame.length, 1);
  assert.equal(fame[0].season, 1);
  assert.equal(fame[0].winner.tag, 'VIN');
  const me = game.me(b.userId);
  assert.equal(me.season.number, 2);
  assert.equal(me.season.winner, null);
  assert.equal(me.villages.length, 1);
  assert.equal(game._internal.levelsOf(me.villages[0].id).farm, 1, 'buildings start over');
  assert.equal(game.allianceView(a.userId).alliance.tag, 'VIN', 'alliances stay');
  assert.equal(stones(game).length, 0, 'the stones sleep until their time comes again');
  assert.equal(game.heroView(a.userId).level, 0);
  assert.ok(game.reports(b.userId).some((r) => /Säsong 2/.test(r.title)));
  // The new season runs its own course.
  advance(HOUR * 25);
  assert.equal(stones(game).length, 7);
});
