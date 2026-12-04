import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';

const HOUR = 3600_000;

test('the defender sees incoming hostile armies in the player summary, without kind or size', () => {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 0, clock: () => t });
  const a = game.createPlayer({ name: 'Anfallare', passHash: 'x', clan: 'danir' });
  const d = game.createPlayer({ name: 'Försvarare', passHash: 'x', clan: 'svear' });
  game.db.prepare("INSERT INTO units (village_id, home_id, type, count) VALUES (?, ?, 'axe', 20)").run(a.villageId, a.villageId);
  const dv = game._internal.getVillage(d.villageId);
  assert.deepEqual(game.me(d.userId).threats, []);
  game.sendTroops(a.userId, a.villageId, { x: dv.x, y: dv.y, kind: 'raid', units: { axe: 10 } });
  game.sendTroops(a.userId, a.villageId, { x: dv.x, y: dv.y, kind: 'attack', units: { axe: 10 } });
  const threats = game.me(d.userId).threats;
  assert.equal(threats.length, 2);
  assert.equal(threats[0].villageId, d.villageId);
  assert.ok(threats[0].arrivesAt > t);
  assert.deepEqual(Object.keys(threats[0]).sort(), ['arrivesAt', 'id', 'village', 'villageId']);
  assert.deepEqual(game.me(a.userId).threats, [], 'own armies are not threats');
  t += HOUR * 24;
  game.processDue();
  assert.deepEqual(game.me(d.userId).threats, [], 'gone once they have struck');
});
