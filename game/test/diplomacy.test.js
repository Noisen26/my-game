import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createGame } from '../src/engine.js';

const HOUR = 3600_000;
function world() {
  let t = Date.UTC(2026, 0, 1);
  const game = createGame({ db: openDb(':memory:'), speed: 1, mapRadius: 15, protectionHours: 0, clock: () => t });
  return { game, advance: (ms) => { t += ms; game.processDue(); } };
}
const player = (game, name) => game.createPlayer({ name, passHash: 'x', clan: 'danir' });
const give = (game, vid, units) => {
  for (const [type, count] of Object.entries(units)) {
    game.db.prepare(`INSERT INTO units (village_id, home_id, type, count) VALUES (?, ?, ?, ?)
      ON CONFLICT (village_id, home_id, type) DO UPDATE SET count = excluded.count`).run(vid, vid, type, count);
  }
};

function twoAlliances(game) {
  const a = player(game, 'Ledare A');
  const b = player(game, 'Ledare B');
  const m = player(game, 'Medlem B');
  game.createAlliance(a.userId, { name: 'Alfa', tag: 'AL' });
  game.createAlliance(b.userId, { name: 'Beta', tag: 'BE' });
  game.inviteToAlliance(b.userId, 'Medlem B');
  game.answerInvite(m.userId, game.allianceView(m.userId).invites[0].id, true);
  return { a, b, m, betaId: game.allianceView(b.userId).alliance.id, alfaId: game.allianceView(a.userId).alliance.id };
}

test('a pact needs both leaders, then its members cannot attack each other', () => {
  const { game } = world();
  const { a, b, m, alfaId, betaId } = twoAlliances(game);
  assert.throws(() => game.proposePact(m.userId, 'AL'), /ledare/);
  game.proposePact(a.userId, 'BE');
  assert.throws(() => game.proposePact(a.userId, 'BE'), /väntar redan/);
  assert.ok(game.reports(b.userId).some((r) => r.kind === 'diplomacy' && /föreslår förbund/.test(r.title)));
  const rel = game.allianceView(b.userId).alliance.relations[0];
  assert.equal(rel.incoming, true);
  assert.equal(rel.status, 'proposed');
  // Before the answer, attacks are still allowed.
  give(game, a.villageId, { axe: 10 });
  const mv = game._internal.getVillage(m.villageId);
  game.sendTroops(a.userId, a.villageId, { x: mv.x, y: mv.y, kind: 'raid', units: { axe: 5 } });
  game.answerPact(b.userId, alfaId, true);
  assert.throws(() => game.sendTroops(a.userId, a.villageId, { x: mv.x, y: mv.y, kind: 'raid', units: { axe: 5 } }), /förbund/);
  assert.ok(game.reports(m.userId).some((r) => /Förbund med Alfa/.test(r.title)));
  // The map marks the pact.
  const tile = game.map(mv.x, mv.y, 1, a.userId).tiles.find((t) => t.x === mv.x && t.y === mv.y);
  assert.equal(tile.village.relation, 'pact');
  // Either leader may end it.
  game.endRelation(b.userId, alfaId);
  assert.equal(game.allianceView(a.userId).alliance.relations.length, 0);
  void betaId;
});

test('war is declared by one side, shows on the map and doubles champion experience', () => {
  const { game, advance } = world();
  const { a, b, m } = twoAlliances(game);
  game.declareWar(a.userId, 'BE');
  assert.throws(() => game.declareWar(a.userId, 'BE'), /redan i krig/);
  assert.ok(game.reports(m.userId).some((r) => /förklarat krig/.test(r.title)));
  const mv = game._internal.getVillage(m.villageId);
  assert.equal(game.map(mv.x, mv.y, 1, a.userId).tiles.find((t) => t.x === mv.x && t.y === mv.y).village.relation, 'war');

  // The same fight, at war, teaches twice as much as it would otherwise.
  game.db.prepare('UPDATE heroes SET xp = 0').run();
  give(game, a.villageId, { axe: 100 });
  give(game, m.villageId, { spear: 10 });
  game.db.prepare("DELETE FROM units WHERE home_id = ? AND type = 'hero'").run(m.villageId);
  game.sendTroops(a.userId, a.villageId, { x: mv.x, y: mv.y, kind: 'attack', units: { axe: 100, hero: 1 } });
  advance(HOUR * 30);
  assert.equal(game.heroView(a.userId).xp, 20, '10 spears, doubled');
  void b;
});

test('members share battle reports and talk in their forum; outsiders see nothing', () => {
  const { game, advance } = world();
  const { a, b, m } = twoAlliances(game);
  give(game, a.villageId, { axe: 20 });
  const mv = game._internal.getVillage(m.villageId);
  game.sendTroops(a.userId, a.villageId, { x: mv.x, y: mv.y, kind: 'raid', units: { axe: 20 } });
  advance(HOUR * 30);
  const shared = game.allianceReports(b.userId);
  assert.ok(shared.length >= 1);
  assert.equal(shared[0].member, 'Medlem B');
  const full = game.readAllianceReport(b.userId, shared[0].id);
  assert.equal(full.body.mode, 'raid');
  assert.throws(() => game.readAllianceReport(a.userId, shared[0].id), /hittades inte/);

  const { id } = game.createThread(m.userId, { title: 'Försvar av norra gränsen', body: 'Alfa anföll mig.' });
  game.replyThread(b.userId, id, 'Jag skickar spjut.');
  const thread = game.forumThread(m.userId, id);
  assert.deepEqual(thread.posts.map((p) => p.author), ['Medlem B', 'Ledare B']);
  assert.equal(game.forumThreads(b.userId)[0].posts, 2);
  assert.throws(() => game.forumThread(a.userId, id), /hittades inte/);
  assert.throws(() => game.createThread(m.userId, { title: '', body: 'x' }), /rubrik/);
  assert.throws(() => game.deleteThread(m.userId, id), /ledare/);
  game.deleteThread(b.userId, id);
  assert.equal(game.forumThreads(b.userId).length, 0);
});
