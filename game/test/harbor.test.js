import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';
import { nearWater, terrainAt, seaFactor, HARBOR_SPEED_PER_LEVEL } from '../src/rules.js';

function world() {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 0, clock: () => t });
  return { game };
}
const setLevel = (game, vid, type, level) => game.db.prepare(`INSERT INTO buildings (village_id, type, level) VALUES (?, ?, ?)
  ON CONFLICT (village_id, type) DO UPDATE SET level = excluded.level`).run(vid, type, level);
const give = (game, vid, units) => {
  for (const [type, count] of Object.entries(units)) {
    game.db.prepare(`INSERT INTO units (village_id, home_id, type, count) VALUES (?, ?, ?, ?)
      ON CONFLICT (village_id, home_id, type) DO UPDATE SET count = excluded.count`).run(vid, vid, type, count);
  }
};
function tiles(filter) {
  const out = [];
  for (let x = -15; x <= 15; x++) for (let y = -15; y <= 15; y++) if (terrainAt(x, y) !== 'lake' && filter(x, y)) out.push({ x, y });
  return out;
}

test('only villages by a lake can build a harbour', () => {
  const { game } = world();
  const p = game.createPlayer({ name: 'Sjöfarare', passHash: 'x', clan: 'norrmaen' });
  const [dry] = tiles((x, y) => !nearWater(x, y) && Math.abs(x) > 3);
  game.db.prepare('UPDATE villages SET x = ?, y = ? WHERE id = ?').run(dry.x, dry.y, p.villageId);
  setLevel(game, p.villageId, 'hall', 3);
  setLevel(game, p.villageId, 'lumber', 5);
  game.db.prepare('UPDATE villages SET wood = 5000, stone = 5000, iron = 5000, food = 5000 WHERE id = ?').run(p.villageId);
  assert.throws(() => game.build(p.userId, p.villageId, 'harbor'), /sjö/);
  assert.equal(game.villageState(p.userId, p.villageId).buildings.find((b) => b.type === 'harbor').blocked, 'Bara vid en sjö');
  const [wet] = tiles((x, y) => nearWater(x, y) && !game.db.prepare('SELECT 1 FROM villages WHERE x = ? AND y = ?').get(x, y));
  game.db.prepare('UPDATE villages SET x = ?, y = ? WHERE id = ?').run(wet.x, wet.y, p.villageId);
  game.build(p.userId, p.villageId, 'harbor');
  assert.equal(game.villageState(p.userId, p.villageId).village.coastal, true);
});

test('longships speed up journeys between two places by the water, and only those', () => {
  const { game } = world();
  const a = game.createPlayer({ name: 'Kustbo', passHash: 'x', clan: 'svear' });
  const b = game.createPlayer({ name: 'Granne', passHash: 'x', clan: 'svear' });
  const wet = tiles((x, y) => nearWater(x, y));
  const dry = tiles((x, y) => !nearWater(x, y));
  // Two coastal tiles far enough apart, and a dry one about as far away.
  const from = wet[0];
  const to = wet.reduce((best, c) => (Math.hypot(c.x - from.x, c.y - from.y) > Math.hypot(best.x - from.x, best.y - from.y) ? c : best));
  const land = dry.find((c) => !(c.x === from.x && c.y === from.y));
  game.db.prepare('DELETE FROM villages WHERE user_id IS NULL').run();
  game.db.prepare('UPDATE villages SET x = ?, y = ? WHERE id = ?').run(from.x, from.y, a.villageId);
  game.db.prepare('UPDATE villages SET x = ?, y = ? WHERE id = ?').run(to.x, to.y, b.villageId);
  give(game, a.villageId, { spear: 20 });
  const send = () => game.sendTroops(a.userId, a.villageId, { x: to.x, y: to.y, kind: 'reinforce', units: { spear: 10 } });
  const base = send().arrivesAt;
  setLevel(game, a.villageId, 'harbor', 10);
  const fast = send().arrivesAt;
  const t0 = Date.UTC(2026, 0, 1);
  const ratio = (base - t0) / (fast - t0);
  assert.ok(Math.abs(ratio - (1 + HARBOR_SPEED_PER_LEVEL * 10)) < 0.01, `ratio ${ratio}`);
  // Inland targets get no help from the harbour.
  assert.equal(seaFactor(10, true, nearWater(land.x, land.y)), 1);
});
