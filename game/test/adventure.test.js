import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';
import { ADVENTURE, UNITS, itemValue } from '../src/rules.js';

const HOUR = 3600_000;

/** A world whose dice can be loaded: set `dice.value` to decide the next rolls. */
function world() {
  let t = Date.UTC(2026, 0, 1);
  const dice = { value: 0.99 };
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 0, clock: () => t, random: () => dice.value });
  return { game, dice, now: () => t, advance: (ms) => { t += ms; game.processDue(); } };
}

test('adventures appear over time, the champion goes alone and comes home with loot and experience', () => {
  const { game, dice, advance } = world();
  dice.value = 0.3; // spots, an easy adventure
  const p = game.createPlayer({ name: 'Äventyrare', passHash: 'x', clan: 'svear' });
  let view = game.heroView(p.userId);
  assert.equal(view.adventures.length, 1, 'one adventure at the start');
  advance(HOUR * ADVENTURE.everyHours * 5);
  view = game.heroView(p.userId);
  assert.equal(view.adventures.length, ADVENTURE.max, 'never more than the maximum');
  const adv = view.adventures[0];
  assert.equal(adv.level, 'Lätt');

  dice.value = 0.99; // survive, no item
  const { arrivesAt } = game.startAdventure(p.userId, adv.id);
  assert.equal(game.heroView(p.userId).adventures.length, ADVENTURE.max - 1);
  assert.equal(game.heroView(p.userId).moving.kind, 'adventure');
  assert.throws(() => game.startAdventure(p.userId, game.heroView(p.userId).adventures[0].id), /hemma/);
  advance(arrivesAt - Date.UTC(2026, 0, 1) - HOUR * ADVENTURE.everyHours * 5 + 1000);
  const report = game.reports(p.userId).find((r) => r.kind === 'adventure');
  const body = game.readReport(p.userId, report.id).body;
  assert.ok(body.xp > 0);
  assert.equal(body.item, null);
  assert.ok(game.heroView(p.userId).xp >= body.xp);
  assert.equal(game.heroView(p.userId).moving.kind, 'return');
  advance(HOUR * 10);
  assert.equal(game.heroView(p.userId).atHome, true);
});

test('a lucky adventure finds an item; equipping it strengthens the champion', () => {
  const { game, dice, advance } = world();
  dice.value = 0.9; // a hard adventure
  const p = game.createPlayer({ name: 'Skattletare', passHash: 'x', clan: 'svear' });
  const adv = game.heroView(p.userId).adventures[0];
  assert.equal(adv.level, 'Svår');
  game.startAdventure(p.userId, adv.id);
  dice.value = 0.35; // survives (risk 0.3), finds an item (chance 0.5), weapon slot, top tier
  advance(HOUR * 5);
  const items = game.heroView(p.userId).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].slot, 'armor');
  game.equipItem(p.userId, items[0].id);
  const view = game.heroView(p.userId);
  assert.equal(view.items[0].equipped, true);
  assert.equal(view.def, UNITS.hero.def + itemValue('armor', items[0].tier));
  game.equipItem(p.userId, items[0].id, false);
  assert.equal(game.heroView(p.userId).def, UNITS.hero.def);
  game.dropItem(p.userId, items[0].id);
  assert.equal(game.heroView(p.userId).items.length, 0);
});

test('an adventure can end with a fallen champion', () => {
  const { game, dice, advance } = world();
  dice.value = 0.5; // medium
  const p = game.createPlayer({ name: 'Otursam', passHash: 'x', clan: 'svear' });
  const adv = game.heroView(p.userId).adventures[0];
  game.startAdventure(p.userId, adv.id);
  dice.value = 0.0; // the worst roll
  advance(HOUR * 5);
  const view = game.heroView(p.userId);
  assert.equal(view.alive, false);
  assert.ok(game.reports(p.userId).some((r) => /fallit/.test(r.title)));
});
