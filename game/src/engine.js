// The game engine: turns player commands and the passing of time into database changes.
// Resources are not ticked every second. Each village stores its stock and the time it was last
// updated ("settled"), and the stock is brought up to date whenever something needs it.
// Timed events (finished buildings, trained units, arriving armies) are processed strictly in
// time order, so a battle always sees the world as it was at the moment the army arrived.

import {
  RESOURCES, BUILDINGS, UNITS, CLANS, TERRAIN, TERRAIN_BONUS, START_BUILDINGS, START_RESOURCES,
  MERCHANT_CARRY, MERCHANT_SPEED, CAMP, buildCost, buildTime, production, storageCapacity,
  hiddenByCellar, unitCost, trainTime, missingRequirements, renown, distance, armySpeed, travelTime,
  carryCapacity, upkeep, battle, wallBonus, applyLosses, plunder, terrainAt, campLevelAt, BUILDING_ORDER, UNIT_ORDER,
  SETTLERS_NEEDED, LOYALTY_PER_JARL, LOYALTY_REGEN, LOYALTY_AFTER_CONQUEST, expansionSlots, ALLIANCE_MAX_MEMBERS,
  has, genitive, cleanPlayerText, LATIN_NAME, STONE, stoneSites, HERO, heroXpFor, heroLevel, heroRevival,
  nearWater, seaFactor, HARBOR_SPEED_PER_LEVEL, ADVENTURE, ADVENTURE_SITES, ITEM_SLOTS, itemValue,
} from './rules.js';

export class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const BUILD_QUEUE_LENGTH = 2;
const HOSTILE = new Set(['attack', 'raid', 'scout']);
const MISSIONS = ['attack', 'raid', 'scout', 'reinforce', 'settle'];
const ORDINALS = ['', 'andra', 'tredje', 'fjärde', 'femte', 'sjätte', 'sjunde', 'åttonde', 'nionde', 'tionde'];
const REPORT_MERGE_MS = 3600_000;
const INVITES_PER_HOUR = 30;
const REPORT_MAX_AGE_MS = 30 * 86400_000;
const sv = (n) => Math.floor(n).toLocaleString('sv-SE');
const sumUnits = (a, b) => {
  const out = { ...a };
  for (const [t, n] of Object.entries(b || {})) out[t] = (out[t] ?? 0) + n;
  return out;
};

export function createGame({ db, speed = 1, mapRadius = 40, protectionHours = 72, stoneDays = 14, gloryGoal = 1000, resetDays = 3, clock = () => Date.now(), random = Math.random }) {
  const q = (sql) => db.prepare(sql);
  const parse = (s) => JSON.parse(s || '{}');
  const scaled = (ms) => Math.max(1000, Math.round(ms / speed));

  let depth = 0;
  function tx(fn) {
    if (depth > 0) return fn();
    depth++;
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      depth--;
    }
  }

  // --- Lookups --------------------------------------------------------------------------------

  const getVillage = (id) => q('SELECT * FROM villages WHERE id = ?').get(id);
  const getUser = (id) => q('SELECT * FROM users WHERE id = ?').get(id);

  function levelsOf(vid) {
    const levels = Object.fromEntries(BUILDING_ORDER.map((b) => [b, 0]));
    for (const r of q('SELECT type, level FROM buildings WHERE village_id = ?').all(vid)) levels[r.type] = r.level;
    return levels;
  }

  function clanOfVillage(v) {
    if (!v?.user_id) return null;
    return getUser(v.user_id)?.clan ?? null;
  }

  function unitsMap(rows) {
    const m = Object.fromEntries(UNIT_ORDER.map((t) => [t, 0]));
    for (const r of rows) m[r.type] = (m[r.type] ?? 0) + r.count;
    return m;
  }

  const homeUnits = (vid) =>
    unitsMap(q('SELECT type, count FROM units WHERE village_id = ? AND home_id = ?').all(vid, vid));

  function addUnits(villageId, homeId, units) {
    const stmt = q(`INSERT INTO units (village_id, home_id, type, count) VALUES (?, ?, ?, ?)
      ON CONFLICT (village_id, home_id, type) DO UPDATE SET count = count + excluded.count`);
    for (const [t, n] of Object.entries(units)) if (n > 0 && UNITS[t]) stmt.run(villageId, homeId, t, n);
  }

  function setStack(villageId, homeId, type, count) {
    if (count > 0) q('UPDATE units SET count = ? WHERE village_id = ? AND home_id = ? AND type = ?').run(count, villageId, homeId, type);
    else q('DELETE FROM units WHERE village_id = ? AND home_id = ? AND type = ?').run(villageId, homeId, type);
  }

  /** Food per hour (speed 1) eaten by everything village `vid` feeds: troops at home, abroad and on the move. */
  function upkeepOf(vid) {
    let total = q('SELECT type, count FROM units WHERE home_id = ?').all(vid)
      .reduce((s, r) => s + (UNITS[r.type]?.upkeep ?? 0) * r.count, 0);
    for (const m of q("SELECT units FROM movements WHERE home_id = ? AND kind NOT IN ('trade', 'trade_return')").all(vid)) {
      total += upkeep(parse(m.units));
    }
    return total;
  }

  /** Gross production per hour at the current game speed. */
  function rates(v, levels) {
    const bonus = TERRAIN[terrainAt(v.x, v.y)].bonus;
    const out = {};
    for (const [type, b] of Object.entries(BUILDINGS)) {
      if (!b.produces) continue;
      out[b.produces] = production(levels[type]) * (bonus === b.produces ? TERRAIN_BONUS : 1) * speed;
    }
    return out;
  }

  // --- Settling: bring a village's stock up to time t ------------------------------------------

  function settle(vid, t) {
    const v = getVillage(vid);
    if (!v || t <= v.updated_at) return v;
    const hours = (t - v.updated_at) / 3600_000;
    const levels = levelsOf(vid);
    const cap = storageCapacity(levels.storehouse);
    const r = rates(v, levels);
    const eat = v.user_id ? upkeepOf(vid) * speed : 0;
    const next = {};
    for (const res of RESOURCES) {
      const rate = res === 'food' ? r.food - eat : r[res];
      const cur = v[res];
      if (rate >= 0) next[res] = cur >= cap ? cur : Math.min(cap, cur + rate * hours);
      else next[res] = cur + rate * hours;
    }
    if (next.food < 0) {
      next.food = 0;
      starve(v, r.food / speed, t);
    }
    const loyalty = Math.min(100, v.loyalty + LOYALTY_REGEN * speed * hours);
    q('UPDATE villages SET wood = ?, stone = ?, iron = ?, food = ?, loyalty = ?, updated_at = ? WHERE id = ?')
      .run(next.wood, next.stone, next.iron, next.food, loyalty, t, vid);
    if (!v.user_id && (v.npc_level > 0 || v.is_stone)) regenerateCamp(v, hours);
    return getVillage(vid);
  }

  /**
   * Food ran out: troops desert, the hungriest first, until the village can feed the rest.
   * Troops standing somewhere go first; if that is not enough, armies on the move lose men too.
   */
  function starve(v, foodPerHour, t) {
    let excess = upkeepOf(v.id) - foodPerHour;
    if (excess <= 0) return;
    const lost = {};
    // Units that eat nothing (the champion) never desert.
    const stacks = q('SELECT * FROM units WHERE home_id = ?').all(v.id)
      .filter((s) => (UNITS[s.type]?.upkeep ?? 0) > 0)
      .sort((a, b) => UNITS[b.type].upkeep - UNITS[a.type].upkeep);
    for (const s of stacks) {
      if (excess <= 0) break;
      const each = UNITS[s.type].upkeep;
      const n = Math.min(s.count, Math.ceil(excess / each));
      setStack(s.village_id, s.home_id, s.type, s.count - n);
      lost[s.type] = (lost[s.type] ?? 0) + n;
      excess -= n * each;
    }
    if (excess > 0) {
      const moving = q("SELECT * FROM movements WHERE home_id = ? AND kind NOT IN ('trade', 'trade_return') ORDER BY id").all(v.id);
      for (const m of moving) {
        if (excess <= 0) break;
        const units = parse(m.units);
        for (const type of Object.keys(units).filter((k) => has(UNITS, k) && UNITS[k].upkeep > 0).sort((a, b) => UNITS[b].upkeep - UNITS[a].upkeep)) {
          if (excess <= 0) break;
          const each = UNITS[type].upkeep;
          const n = Math.min(units[type], Math.ceil(excess / each));
          units[type] -= n;
          lost[type] = (lost[type] ?? 0) + n;
          excess -= n * each;
        }
        const left = Object.fromEntries(Object.entries(units).filter(([, n]) => n > 0));
        if (Object.keys(left).length) q('UPDATE movements SET units = ? WHERE id = ?').run(JSON.stringify(left), m.id);
        else q('DELETE FROM movements WHERE id = ?').run(m.id);
      }
    }
    if (Object.keys(lost).length) {
      reportMerged(v.user_id, t, 'starvation', v.id, `Svält i ${v.name}`, { village: villageRef(v), lost },
        (old) => ({ ...old, lost: sumUnits(old.lost, lost) }));
    }
  }

  /** Camps grow back 20 % of their garrison per hour (stones 5 %). Fractions are kept so frequent visits do not stop it. */
  function regenerateCamp(v, hours) {
    const base = v.is_stone ? STONE.guards : CAMP.units(v.npc_level);
    const perHour = v.is_stone ? STONE.regenPerHour : 0.2;
    const have = homeUnits(v.id);
    const carry = parse(v.camp_regen);
    const add = {};
    for (const [t, n] of Object.entries(base)) {
      const missing = n - (have[t] ?? 0);
      if (missing <= 0) {
        carry[t] = 0;
        continue;
      }
      const grow = (carry[t] ?? 0) + n * perHour * hours * speed;
      add[t] = Math.min(missing, Math.floor(grow));
      carry[t] = add[t] === missing ? 0 : grow - add[t];
    }
    addUnits(v.id, v.id, add);
    q('UPDATE villages SET camp_regen = ? WHERE id = ?').run(JSON.stringify(carry), v.id);
  }

  function spend(v, cost) {
    for (const r of RESOURCES) {
      if (v[r] + 1e-9 < cost[r]) throw new GameError('Det finns inte tillräckligt med råvaror.');
    }
    q('UPDATE villages SET wood = wood - ?, stone = stone - ?, iron = iron - ?, food = food - ? WHERE id = ?')
      .run(cost.wood, cost.stone, cost.iron, cost.food, v.id);
  }

  /** Add resources to a village, up to its storage (or past it with `uncapped`). Returns what did not fit. */
  function deposit(vid, cargo, { uncapped = false } = {}) {
    const v = getVillage(vid);
    const cap = uncapped ? Infinity : storageCapacity(levelsOf(vid).storehouse);
    const next = {};
    const wasted = {};
    let total = 0;
    for (const r of RESOURCES) {
      const want = v[r] + (cargo[r] ?? 0);
      next[r] = Math.max(v[r], Math.min(cap, want));
      wasted[r] = Math.floor(want - next[r]);
      total += wasted[r];
    }
    q('UPDATE villages SET wood = ?, stone = ?, iron = ?, food = ? WHERE id = ?').run(next.wood, next.stone, next.iron, next.food, vid);
    return total > 0 ? wasted : null;
  }

  function noteOverflow(v, wasted, t, what) {
    if (!wasted || !v?.user_id) return;
    reportMerged(v.user_id, t, 'overflow', v.id, `Förrådet i ${v.name} är fullt`, { village: villageRef(v), wasted, what },
      (old) => ({ ...old, wasted: Object.fromEntries(RESOURCES.map((r) => [r, (old.wasted?.[r] ?? 0) + wasted[r]])) }));
  }

  // --- Reports --------------------------------------------------------------------------------

  function villageRef(v) {
    if (!v) return null;
    const row = q(`SELECT u.name, u.clan, a.tag FROM users u LEFT JOIN alliances a ON a.id = u.alliance_id WHERE u.id = ?`).get(v.user_id ?? 0);
    return {
      id: v.id, name: v.name, x: v.x, y: v.y, owner: row?.name ?? null, clan: row?.clan ?? null,
      alliance: row?.tag ?? null, capital: !!v.is_capital,
    };
  }

  /** villageRef by id, memoised for one view so lists of movements do not repeat the same lookups. */
  function refCache() {
    const cache = new Map();
    return (id) => {
      if (!cache.has(id)) cache.set(id, villageRef(getVillage(id)));
      return cache.get(id);
    };
  }

  function report(userId, t, kind, title, body) {
    if (!userId) return;
    q('INSERT INTO reports (user_id, created_at, kind, title, body) VALUES (?, ?, ?, ?, ?)')
      .run(userId, t, kind, title, JSON.stringify(body));
  }

  /** Like report(), but adds to an unread report of the same kind about the same village from the last hour. */
  function reportMerged(userId, t, kind, villageId, title, body, merge) {
    if (!userId) return;
    const recent = q('SELECT id, body FROM reports WHERE user_id = ? AND kind = ? AND read = 0 AND created_at >= ? ORDER BY id DESC LIMIT 20')
      .all(userId, kind, t - REPORT_MERGE_MS);
    const same = recent.find((r) => parse(r.body).village?.id === villageId);
    if (!same) return report(userId, t, kind, title, body);
    q('UPDATE reports SET body = ?, created_at = ? WHERE id = ?').run(JSON.stringify(merge(parse(same.body))), t, same.id);
  }

  // --- Event processing -----------------------------------------------------------------------

  function nextEvent(now) {
    const cands = [
      q('SELECT id, ends_at AS t FROM build_queue WHERE ends_at <= ? ORDER BY ends_at, id LIMIT 1').get(now),
      q('SELECT id, next_at AS t FROM train_queue WHERE next_at <= ? ORDER BY next_at, id LIMIT 1').get(now),
      q('SELECT id, arrives_at AS t FROM movements WHERE arrives_at <= ? ORDER BY arrives_at, id LIMIT 1').get(now),
    ];
    const kinds = ['build', 'train', 'move'];
    let best = null;
    cands.forEach((c, i) => {
      if (c && (!best || c.t < best.t)) best = { kind: kinds[i], id: c.id, t: c.t };
    });
    return best;
  }

  /** Time of the first event after `t` that is not this training job, capped at `now`. */
  function nextOtherEvent(t, jobId, now) {
    const times = [
      q('SELECT MIN(ends_at) AS t FROM build_queue WHERE ends_at > ? AND ends_at <= ?').get(t, now).t,
      q('SELECT MIN(arrives_at) AS t FROM movements WHERE arrives_at > ? AND arrives_at <= ?').get(t, now).t,
      q('SELECT MIN(next_at) AS t FROM train_queue WHERE id != ? AND next_at > ? AND next_at <= ?').get(jobId, t, now).t,
    ].filter((x) => x != null);
    return Math.min(now, ...times);
  }

  // --- The season: rune stones and glory -----------------------------------------------------

  const metaGet = (key) => {
    const row = q('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : null;
  };
  const metaSet = (key, value) => q('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
  // Read once, then kept in step by the functions below (one process owns the database).
  let season = null;
  function seasonState() {
    if (!season) {
      const world = metaGet('world');
      season = {
        riseAt: world ? world.created + Math.round((stoneDays * 86400_000) / speed) : null,
        risen: !!metaGet('stones'),
        gloryAt: metaGet('glory_at'),
        winner: metaGet('winner'),
      };
    }
    return season;
  }
  const stoneRate = (s) => (s.stone_big ? STONE.bigGloryPerHour : STONE.gloryPerHour);

  const resetAt = (s) => (s.winner ? s.winner.at + Math.round((resetDays * 86400_000) / speed) : null);

  /**
   * Bring the season up to time t: raise the stones when their time has come, hand out glory, and
   * once a winner has had their days of glory, start a fresh world. Returns true after a reset.
   */
  function advanceSeason(t) {
    const s = seasonState();
    if (s.riseAt == null) return false;
    if (!s.risen && t >= s.riseAt) raiseStones(s.riseAt);
    if (s.risen && !s.winner) accrueGlory(t);
    if (s.winner && t >= resetAt(s)) {
      resetWorld(resetAt(s));
      return true;
    }
    return false;
  }

  /** The season is over: remember it in the hall of fame and give every player a fresh start. */
  function resetWorld(t) {
    const s = seasonState();
    const number = metaGet('season') ?? 1;
    const world = metaGet('world');
    const standings = [
      ...q('SELECT name, tag, glory FROM alliances WHERE glory > 0').all().map((a) => ({ kind: 'alliance', name: a.name, tag: a.tag, glory: Math.floor(a.glory) })),
      ...q('SELECT name, glory FROM users WHERE glory > 0 AND alliance_id IS NULL').all().map((u) => ({ kind: 'player', name: u.name, glory: Math.floor(u.glory) })),
    ].sort((a, b) => b.glory - a.glory).slice(0, 5);
    q('INSERT OR REPLACE INTO hall_of_fame (season, started_at, ended_at, winner, standings) VALUES (?, ?, ?, ?, ?)')
      .run(number, world?.created ?? t, s.winner.at, JSON.stringify(s.winner), JSON.stringify(standings));

    // Accounts, alliances and messages stay; the world itself starts over.
    db.exec(`DELETE FROM movements; DELETE FROM build_queue; DELETE FROM train_queue; DELETE FROM units;
             DELETE FROM buildings; DELETE FROM heroes; DELETE FROM hero_adventures; DELETE FROM hero_items; DELETE FROM villages;`);
    q("DELETE FROM meta WHERE key IN ('world', 'stones', 'glory_at', 'winner')").run();
    q('UPDATE alliances SET glory = 0').run();
    q('UPDATE users SET glory = 0, protected_until = ?').run(t + Math.round((protectionHours * 3600_000) / speed));
    metaSet('season', number + 1);
    season = null;
    rankingCache = null;
    createWorld(t);
    const users = q('SELECT * FROM users ORDER BY id').all();
    for (const u of users) {
      createVillageFor(u, `${genitive(u.name)} gård`, null, t, true);
      ensureHero(u.id);
    }
    for (const u of users) {
      report(u.id, t, 'glory', `Säsong ${number + 1} har börjat`, { newSeason: number + 1, previous: s.winner });
    }
  }

  function hallOfFame() {
    return q('SELECT * FROM hall_of_fame ORDER BY season DESC LIMIT 50').all().map((r) => ({
      season: r.season, startedAt: r.started_at, endedAt: r.ended_at, winner: parse(r.winner), standings: JSON.parse(r.standings),
    }));
  }

  function raiseStones(t) {
    const s = seasonState();
    const insert = q('INSERT INTO villages (user_id, name, x, y, wood, stone, iron, food, updated_at, npc_level, is_stone, stone_big) VALUES (NULL, ?, ?, ?, 0, 0, 0, 0, ?, 0, 1, ?)');
    const placed = [];
    for (const site of stoneSites(mapRadius)) {
      const spot = nearestFreeTile(site.x, site.y);
      if (!spot) continue;
      const id = Number(insert.run(site.name, spot.x, spot.y, t, site.big ? 1 : 0).lastInsertRowid);
      addUnits(id, id, STONE.guards);
      placed.push({ name: site.name, x: spot.x, y: spot.y, big: site.big });
    }
    metaSet('stones', { at: t });
    metaSet('glory_at', t);
    s.risen = true;
    s.gloryAt = t;
    const body = { risen: true, stones: placed, goal: gloryGoal };
    for (const u of q('SELECT id FROM users').all()) report(u.id, t, 'glory', 'Runstenarna har rest sig', body);
  }

  function nearestFreeTile(x0, y0) {
    for (let r = 0; r <= mapRadius; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (tileFree(x0 + dx, y0 + dy)) return { x: x0 + dx, y: y0 + dy };
        }
      }
    }
    return null;
  }

  function accrueGlory(t) {
    const s = seasonState();
    if (s.gloryAt == null || t <= s.gloryAt) return;
    const hours = (t - s.gloryAt) / 3600_000;
    const held = q('SELECT v.stone_big, v.user_id, u.alliance_id FROM villages v JOIN users u ON u.id = v.user_id WHERE v.is_stone = 1').all();
    for (const h of held) {
      const points = stoneRate(h) * speed * hours;
      if (h.alliance_id) q('UPDATE alliances SET glory = glory + ? WHERE id = ?').run(points, h.alliance_id);
      else q('UPDATE users SET glory = glory + ? WHERE id = ?').run(points, h.user_id);
    }
    s.gloryAt = t;
    metaSet('glory_at', t);
    if (held.length) checkWinner(t);
  }

  function checkWinner(t) {
    const a = q('SELECT id, name, tag, glory FROM alliances WHERE glory >= ? ORDER BY glory DESC LIMIT 1').get(gloryGoal);
    const u = q('SELECT id, name, glory FROM users WHERE alliance_id IS NULL AND glory >= ? ORDER BY glory DESC LIMIT 1').get(gloryGoal);
    const best = a && (!u || a.glory >= u.glory) ? { kind: 'alliance', id: a.id, name: a.name, tag: a.tag } : u ? { kind: 'player', id: u.id, name: u.name } : null;
    if (!best) return;
    const winner = { ...best, at: t };
    metaSet('winner', winner);
    seasonState().winner = winner;
    const title = best.kind === 'alliance' ? `${best.name} [${best.tag}] har vunnit säsongen` : `${best.name} har vunnit säsongen`;
    for (const user of q('SELECT id FROM users').all()) report(user.id, t, 'glory', title, { winner });
  }

  function processDue(now = clock()) {
    return tx(() => {
      let handled = 0;
      for (let ev = nextEvent(now); ev; ev = nextEvent(now)) {
        // Glory is counted up to the moment of each event, so a stone changing hands is paid out fairly.
        // A new season wipes the old world, events included: look again.
        if (advanceSeason(ev.t)) continue;
        if (ev.kind === 'build') finishBuilding(ev.id);
        else if (ev.kind === 'train') finishTraining(ev.id, now);
        else arrive(ev.id);
        if (++handled > 100_000) throw new Error('event loop did not converge');
      }
      advanceSeason(now);
      return handled;
    });
  }

  function finishBuilding(id) {
    const job = q('SELECT * FROM build_queue WHERE id = ?').get(id);
    settle(job.village_id, job.ends_at);
    q(`INSERT INTO buildings (village_id, type, level) VALUES (?, ?, ?)
       ON CONFLICT (village_id, type) DO UPDATE SET level = excluded.level`).run(job.village_id, job.type, job.level);
    q('DELETE FROM build_queue WHERE id = ?').run(id);
  }

  function finishTraining(id, now) {
    const job = q('SELECT * FROM train_queue WHERE id = ?').get(id);
    // Units finished after the next battle or arrival must not take part in it: stop the batch there.
    const until = nextOtherEvent(job.next_at, id, now);
    const n = Math.min(job.remaining, Math.floor((until - job.next_at) / job.each_ms) + 1);
    settle(job.village_id, job.next_at);
    addUnits(job.village_id, job.village_id, { [job.type]: n });
    if (job.type === 'hero') q('UPDATE heroes SET alive = 1 WHERE home_id = ?').run(job.village_id);
    if (n >= job.remaining) q('DELETE FROM train_queue WHERE id = ?').run(id);
    else q('UPDATE train_queue SET remaining = ?, next_at = ? WHERE id = ?').run(job.remaining - n, job.next_at + n * job.each_ms, id);
  }

  function arrive(id) {
    const m = q('SELECT * FROM movements WHERE id = ?').get(id);
    q('DELETE FROM movements WHERE id = ?').run(id);
    const t = m.arrives_at;
    const units = parse(m.units);
    const cargo = parse(m.cargo);
    const target = getVillage(m.to_id);

    if (m.kind === 'adventure') return arriveAdventure(m, t);

    if (m.kind === 'trade_return') {
      // Merchants that had to turn around bring their goods back.
      if (target && RESOURCES.some((r) => cargo[r] > 0)) {
        settle(target.id, t);
        noteOverflow(target, deposit(target.id, cargo), t, 'Köpmän som vände kom hem');
      }
      return;
    }
    if (m.kind === 'settle') return arriveSettle(m, units, t);

    if (!target) {
      // The target is gone; whatever was sent turns around.
      if (m.kind === 'return') return;
      return sendBack(m, units, cargo, t);
    }

    if (m.kind === 'return') {
      settle(target.id, t);
      addUnits(target.id, target.id, units);
      noteOverflow(target, deposit(target.id, cargo), t, 'Byte som kom hem');
      return;
    }

    const why = changedTarget(m, target);
    if (why) {
      const home = getVillage(m.home_id);
      sendBack(m, units, cargo, t);
      const label = { attack: 'Anfallet', raid: 'Plundringen', scout: 'Spejarna', reinforce: 'Förstärkningen', trade: 'Köpmännen' }[m.kind];
      report(home?.user_id, t, 'turned', `${label} mot ${target.name} vände`, {
        kind: m.kind, from: villageRef(home), to: villageRef(target), units: m.kind === 'trade' ? null : units, reason: why,
      });
      return;
    }
    if (m.kind === 'trade') return arriveTrade(m, target, units, cargo, t);
    if (m.kind === 'reinforce') return arriveReinforce(m, target, units, t);
    if (m.kind === 'scout') return arriveScout(m, target, units, t);
    return arriveBattle(m, target, units, t);
  }

  /** Why a movement should not complete at its target any more, or null. Rules are checked again on arrival. */
  function changedTarget(m, target) {
    if (m.target_owner == null) return null; // sent before this check existed
    const now = target.user_id ?? 0;
    if (now !== m.target_owner) return `${target.name} har bytt ägare sedan ni gav er av.`;
    if (!HOSTILE.has(m.kind) || !now) return null;
    const attacker = getUser(getVillage(m.home_id)?.user_id);
    const defender = getUser(now);
    if (!attacker || !defender) return null;
    if (attacker.id === defender.id) return `${target.name} är din egen by.`;
    if (attacker.alliance_id && attacker.alliance_id === defender.alliance_id) return `${defender.name} är med i ditt fölag.`;
    if (relationOf(attacker.alliance_id, defender.alliance_id)?.status === 'active' && relationOf(attacker.alliance_id, defender.alliance_id).kind === 'pact') {
      return `${defender.name} hör till ett fölag ni har förbund med.`;
    }
    return null;
  }

  /** Turn a movement around at its target: troops (with any cargo) or merchants (with their goods) go home. */
  function sendBack(m, units, cargo, t) {
    const home = getVillage(m.home_id);
    const origin = getVillage(m.from_id) ?? home;
    if (!home) return;
    const kind = m.kind === 'trade' ? 'trade_return' : 'return';
    const back = t + (t - m.started_at);
    q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(kind, m.to_id, origin.id, home.id, JSON.stringify(units), JSON.stringify(cargo), t, back);
  }

  /** Speed multiplier for a journey that starts at (or returns to) the player's village `own`. */
  const sea = (own, other) => seaFactor(levelsOf(own.id).harbor ?? 0, nearWater(own.x, own.y), nearWater(other.x, other.y));

  function returnArmy(fromId, home, units, cargo, t) {
    const alive = Object.fromEntries(Object.entries(units).filter(([, n]) => n > 0));
    if (!Object.keys(alive).length) return null;
    const from = getVillage(fromId);
    const clan = clanOfVillage(home);
    const ms = scaled(travelTime(distance(from, home), armySpeed(alive, clan) * sea(home, from)));
    q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('return', fromId, home.id, home.id, JSON.stringify(alive), JSON.stringify(cargo), t, t + ms);
    return t + ms;
  }

  function arriveTrade(m, target, units, cargo, t) {
    settle(target.id, t);
    const wasted = deposit(target.id, cargo);
    const from = getVillage(m.from_id);
    if (from) {
      q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run('trade_return', target.id, from.id, from.id, JSON.stringify(units), '{}', t, t + (m.arrives_at - m.started_at));
      const body = { from: villageRef(from), to: villageRef(target), cargo, wasted };
      if (from.user_id !== target.user_id) {
        report(target.user_id, t, 'trade', `Råvaror från ${from.name}`, body);
        if (wasted) report(from.user_id, t, 'trade', `Köpmännen framme i ${target.name}, men förrådet var fullt`, body);
      } else if (wasted) {
        report(target.user_id, t, 'trade', `Köpmän från ${from.name}: förrådet var fullt`, body);
      }
    }
  }

  function arriveReinforce(m, target, units, t) {
    const home = getVillage(m.home_id);
    if (!home) return;
    settle(home.id, t);
    addUnits(target.id, home.id, units);
    const body = { from: villageRef(home), to: villageRef(target), units };
    report(home.user_id, t, 'reinforce', `Förstärkning framme i ${target.name}`, body);
    if (target.user_id && target.user_id !== home.user_id) {
      report(target.user_id, t, 'reinforce', `${home.name} skickar förstärkning`, body);
    }
  }

  function arriveScout(m, target, units, t) {
    const home = getVillage(m.home_id);
    if (!home) return;
    settle(target.id, t);
    settle(home.id, t);
    const sent = units.scout ?? 0;
    // The attacker's own troops stationed in the target take no part.
    const defScouts = q(`SELECT COALESCE(SUM(u.count), 0) AS n FROM units u JOIN villages h ON h.id = u.home_id
                         WHERE u.village_id = ? AND u.type = 'scout' AND COALESCE(h.user_id, 0) != ?`).get(target.id, home.user_id).n;
    const lossFrac = defScouts === 0 ? 0 : Math.min(1, defScouts / sent);
    const { survivors, lost } = applyLosses({ scout: sent }, lossFrac);
    const body = { attacker: villageRef(home), defender: villageRef(target), sent: { scout: sent }, lost };
    if (survivors.scout > 0) {
      const v = getVillage(target.id);
      body.intel = {
        resources: Object.fromEntries(RESOURCES.map((r) => [r, Math.floor(v[r])])),
        troops: unitsMap(q('SELECT type, count FROM units WHERE village_id = ?').all(target.id)),
        buildings: levelsOf(target.id),
        loyalty: Math.floor(v.loyalty),
        capital: !!v.is_capital,
      };
      returnArmy(target.id, home, survivors, {}, t);
    }
    report(home.user_id, t, 'scout',
      survivors.scout > 0 ? `Spejare tillbaka från ${target.name}` : `Spejarna föll vid ${target.name}`, body);
    if (defScouts > 0) {
      report(target.user_id, t, 'scout', `Spejare från ${home.name} upptäcktes`, {
        attacker: villageRef(home), defender: villageRef(target), sent: { scout: sent }, lost,
      });
    }
  }

  function arriveBattle(m, target, units, t) {
    const home = getVillage(m.home_id);
    if (!home) return;
    settle(target.id, t);
    settle(home.id, t);
    const attackerClan = clanOfVillage(home);
    const defenderClan = clanOfVillage(target);
    const levels = levelsOf(target.id);

    // The attacker's own troops stationed in the target stay out of the fight.
    const stacks = q(`SELECT u.* FROM units u JOIN villages h ON h.id = u.home_id
                      WHERE u.village_id = ? AND COALESCE(h.user_id, 0) != ?`).all(target.id, home.user_id);
    const homes = new Map();
    for (const s of stacks) {
      if (!homes.has(s.home_id)) {
        homes.set(s.home_id, s.home_id === target.id ? defenderClan : clanOfVillage(getVillage(s.home_id)));
        if (s.home_id !== target.id) settle(s.home_id, t);
      }
    }

    // Champions: the attacker's (if it came along) and any standing among the defenders.
    const attHero = units.hero ? getHero(home.user_id) : null;
    const attPts = heroPoints(attHero);
    const attGear = gearOf(attHero?.user_id);
    const defPts = new Map();
    const defGear = new Map();
    for (const s of stacks.filter((st) => st.type === 'hero')) {
      const owner = getVillage(s.home_id)?.user_id;
      defPts.set(s.home_id, heroPoints(getHero(owner)));
      defGear.set(s.home_id, gearOf(owner));
    }
    const defenseBonus = [...defPts.values()].reduce((sum, p) => sum + p.shield * HERO.shieldPerPoint, 0);

    const result = battle({
      attackers: Object.entries(units).map(([type, count]) => ({
        type, count, clan: attackerClan, extra: type === 'hero' ? attPts.strength * HERO.strengthPerPoint + attGear.weapon : 0,
      })),
      defenders: stacks.map((s) => ({
        type: s.type, count: s.count, clan: homes.get(s.home_id),
        extra: s.type === 'hero' ? (defPts.get(s.home_id)?.strength ?? 0) * HERO.strengthPerPoint + (defGear.get(s.home_id)?.armor ?? 0) : 0,
      })),
      wallLevel: target.is_stone ? STONE.wall : levels.wall,
      defenderClan,
      mode: m.kind,
      attackBonus: attHero ? attPts.leader * HERO.leaderPerPoint + attGear.banner / 100 : 0,
      defenseBonus,
    });

    const att = applyLosses(units, result.attackerLoss);
    const defBefore = unitsMap(stacks);
    for (const s of stacks) {
      const dead = result.defenderLoss >= 1 ? s.count : Math.min(s.count, Math.round(s.count * result.defenderLoss));
      setStack(s.village_id, s.home_id, s.type, s.count - dead);
    }
    const defLost = {};
    for (const s of stacks) {
      const dead = result.defenderLoss >= 1 ? s.count : Math.min(s.count, Math.round(s.count * result.defenderLoss));
      defLost[s.type] = (defLost[s.type] ?? 0) + dead;
    }

    let loot = Object.fromEntries(RESOURCES.map((r) => [r, 0]));
    if (result.attackerWins) {
      const v = getVillage(target.id);
      const hidden = hiddenByCellar(levels.cellar);
      const available = Object.fromEntries(RESOURCES.map((r) => [r, Math.max(0, v[r] - hidden)]));
      const looter = att.survivors.hero ? attPts.looter * HERO.looterPerPoint : 0;
      loot = plunder(available, Math.floor(carryCapacity(att.survivors, attackerClan) * (1 + looter)));
      q('UPDATE villages SET wood = wood - ?, stone = stone - ?, iron = iron - ?, food = food - ? WHERE id = ?')
        .run(loot.wood, loot.stone, loot.iron, loot.food, target.id);
    }
    const conquest = m.kind === 'attack' && result.attackerWins && att.survivors.jarl > 0
      ? tryConquest(target, home, att.survivors, t)
      : null;
    if (conquest?.taken) att.survivors.jarl -= 1; // one jarl stays behind to rule the village
    returnArmy(target.id, home, att.survivors, loot, t);

    // Champions learn from every fight they survive; one that falls must be raised again.
    // Battles between alliances at war teach twice as much.
    const atWar = atWarUsers(home.user_id, target.user_id);
    const xpFactor = atWar ? 2 : 1;
    if (units.hero) {
      if (att.survivors.hero) heroGainXp(home.user_id, upkeep(defLost) * xpFactor, t);
      else heroFell(home.user_id, t, target);
    }
    for (const s of stacks.filter((st) => st.type === 'hero')) {
      const owner = getVillage(s.home_id)?.user_id;
      if (!owner) continue;
      if (defLost.hero && result.defenderLoss >= 0.5) heroFell(owner, t, target);
      else heroGainXp(owner, upkeep(att.lost) * xpFactor, t);
    }

    const body = {
      conquest,
      mode: m.kind,
      attacker: { village: villageRef(home), units, lost: att.lost },
      defender: { village: villageRef(target), units: defBefore, lost: defLost, wall: target.is_stone ? STONE.wall : levels.wall },
      attack: result.attack,
      defense: result.defense,
      attackerWins: result.attackerWins,
      loot,
    };
    const verb = m.kind === 'raid' ? 'plundrar' : 'anfaller';
    const won = conquest?.taken ? ' – byn erövrad!' : result.attackerWins ? ' – seger' : ' – nederlag';
    report(home.user_id, t, 'battle', `${home.name} ${verb} ${target.name}${won}`, body);
    const fell = conquest?.taken ? ` – ${target.name} är förlorad` : result.attackerWins ? ' – byn föll' : ' – anfallet slogs tillbaka';
    // The defender must not see advice meant for the attacker.
    const defenderBody = conquest?.attackerNote ? { ...body, conquest: { ...conquest, reason: undefined, attackerNote: undefined } } : body;
    report(target.user_id, t, 'battle', `${home.name} ${verb} ${target.name}${fell}`, defenderBody);
    for (const homeId of homes.keys()) {
      if (homeId === target.id) continue;
      const h = getVillage(homeId);
      if (h?.user_id && h.user_id !== target.user_id && h.user_id !== home.user_id) {
        report(h.user_id, t, 'battle', `Din förstärkning i ${target.name} stred`, defenderBody);
      }
    }
  }

  // --- Expansion ------------------------------------------------------------------------------

  /** How many villages a player may have, and how many they have or are about to found. */
  function slotsOf(userId) {
    const villages = q('SELECT id, is_capital FROM villages WHERE user_id = ? AND is_stone = 0').all(userId);
    // Only the capital's Tingshus counts; otherwise every new village would add slots and growth would snowball.
    const capital = villages.find((v) => v.is_capital);
    const allowed = 1 + (capital ? expansionSlots(levelsOf(capital.id).thing) : 0);
    const pending = q("SELECT COUNT(*) AS n FROM movements m JOIN villages v ON v.id = m.home_id WHERE m.kind = 'settle' AND v.user_id = ?").get(userId).n;
    return { allowed, used: villages.length, pending, free: Math.max(0, allowed - villages.length - pending) };
  }

  function tileFree(x, y) {
    return Math.abs(x) <= mapRadius && Math.abs(y) <= mapRadius && terrainAt(x, y) !== 'lake'
      && !q('SELECT 1 FROM villages WHERE x = ? AND y = ?').get(x, y);
  }

  function arriveSettle(m, units, t) {
    const home = getVillage(m.home_id);
    if (!home) return;
    const user = getUser(home.user_id);
    const where = { name: 'Obebott land', x: m.to_x, y: m.to_y };
    // The founding itself is counted in "pending" until now, so a free slot here means the one reserved for us.
    const slots = slotsOf(user.id);
    const ok = tileFree(m.to_x, m.to_y) && slots.used < slots.allowed;
    if (!ok) {
      const back = t + (t - m.started_at);
      // from_id 0 plus the tile in to_x/to_y: the way home starts on open land.
      q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at, to_x, to_y) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('return', 0, home.id, home.id, JSON.stringify(units), '{}', t, back, m.to_x, m.to_y);
      const occupant = q('SELECT user_id FROM villages WHERE x = ? AND y = ?').get(m.to_x, m.to_y);
      const reason = tileFree(m.to_x, m.to_y) ? 'Du har ingen ledig plats för en ny by.'
        : occupant?.user_id === user.id ? 'Du har redan en by där.' : 'Någon annan hann före.';
      report(user.id, t, 'settle', `Nybyggarna vände vid (${m.to_x}|${m.to_y})`, { from: villageRef(home), to: where, founded: false, reason });
      return;
    }
    const n = villageCountName(user);
    const vid = createVillageFor(user, n, { x: m.to_x, y: m.to_y }, t);
    report(user.id, t, 'settle', `Ny by grundad: ${n}`, { from: villageRef(home), to: villageRef(getVillage(vid)), founded: true });
  }

  /** "Ragnars andra by", "Ragnars tredje by" … the first such name the player is not already using. */
  function villageCountName(user) {
    const used = new Set(q('SELECT name FROM villages WHERE user_id = ?').all(user.id).map((r) => r.name));
    for (let i = 1; ; i++) {
      const name = `${genitive(user.name)} ${ORDINALS[i] ?? `${i + 1}:e`} by`;
      if (!used.has(name)) return name;
    }
  }

  /** A jarl survived a winning attack: lower loyalty, and take the village when it reaches zero. */
  function tryConquest(target, home, survivors, t) {
    if (target.is_capital) return { taken: false, loyalty: Math.round(getVillage(target.id).loyalty), reason: 'Huvudgårdar kan inte erövras.' };
    const attacker = getUser(home.user_id);
    if (target.user_id === attacker.id) return null;
    const before = getVillage(target.id).loyalty;
    const after = Math.max(0, before - LOYALTY_PER_JARL * survivors.jarl);
    q('UPDATE villages SET loyalty = ? WHERE id = ?').run(after, target.id);
    if (after > 0) return { taken: false, loyalty: Math.round(after), before: Math.round(before) };
    const slots = slotsOf(attacker.id);
    // Rune stones need no free slot: anyone may hold them.
    if (!target.is_stone && slots.used + slots.pending >= slots.allowed) {
      return {
        taken: false, loyalty: 0, before: Math.round(before), attackerNote: true,
        reason: 'Lojaliteten är noll, men du har ingen ledig plats för en ny by. Bygg ut Tingshuset på huvudgården.',
      };
    }
    // Troops and merchants that belonged to the village are lost with it. Tell everyone affected.
    let lostAbroad = {};
    const lostCargo = Object.fromEntries(RESOURCES.map((r) => [r, 0]));
    const owner = target.user_id;
    for (const st of q('SELECT village_id, type, count FROM units WHERE home_id = ? AND village_id != ?').all(target.id, target.id)) {
      lostAbroad = sumUnits(lostAbroad, { [st.type]: st.count });
    }
    for (const host of q('SELECT DISTINCT village_id FROM units WHERE home_id = ? AND village_id != ?').all(target.id, target.id)) {
      const hv = getVillage(host.village_id);
      if (hv?.user_id && hv.user_id !== owner) {
        report(hv.user_id, t, 'conquest', `Förstärkningen från ${target.name} har upplösts`, {
          village: villageRef(target), host: villageRef(hv), reason: `${target.name} erövrades av ${attacker.name}.`,
        });
      }
    }
    for (const mv of q('SELECT * FROM movements WHERE home_id = ?').all(target.id)) {
      if (!['trade', 'trade_return'].includes(mv.kind)) lostAbroad = sumUnits(lostAbroad, parse(mv.units));
      const c = parse(mv.cargo);
      for (const r of RESOURCES) lostCargo[r] += c[r] ?? 0;
    }
    q('DELETE FROM units WHERE home_id = ? AND village_id != ?').run(target.id, target.id);
    q('DELETE FROM movements WHERE home_id = ?').run(target.id);
    for (const g of q('SELECT DISTINCT home_id FROM units WHERE village_id = ? AND home_id != ?').all(target.id, target.id)) {
      const guestHome = getVillage(g.home_id);
      const units = unitsMap(q('SELECT type, count FROM units WHERE village_id = ? AND home_id = ?').all(target.id, g.home_id));
      q('DELETE FROM units WHERE village_id = ? AND home_id = ?').run(target.id, g.home_id);
      returnArmy(target.id, guestHome, units, {}, t);
    }
    q('DELETE FROM units WHERE village_id = ?').run(target.id);
    q('DELETE FROM build_queue WHERE village_id = ?').run(target.id);
    q('DELETE FROM train_queue WHERE village_id = ?').run(target.id);
    const name = target.is_stone ? target.name : villageCountName(attacker);
    if (target.is_stone) {
      const tag = attacker.alliance_id ? q('SELECT tag FROM alliances WHERE id = ?').get(attacker.alliance_id)?.tag : null;
      const who = `${attacker.name}${tag ? ` [${tag}]` : ''}`;
      for (const u of q('SELECT id FROM users').all()) {
        report(u.id, t, 'glory', `${who} har tagit ${target.name}`, { taken: { stone: villageRef(target), by: attacker.name, tag, from: owner ? getUser(owner)?.name ?? null : null } });
      }
    }
    q("UPDATE villages SET user_id = ?, name = ?, npc_level = 0, loyalty = ?, is_capital = 0, camp_regen = '{}' WHERE id = ?")
      .run(attacker.id, name, LOYALTY_AFTER_CONQUEST, target.id);
    const anyLost = Object.values(lostAbroad).some((n) => n > 0);
    const anyCargo = RESOURCES.some((r) => lostCargo[r] > 0);
    return {
      taken: true, loyalty: LOYALTY_AFTER_CONQUEST, before: Math.round(before), newName: name, jarlStays: true,
      lostAbroad: anyLost ? lostAbroad : null, lostCargo: anyCargo ? lostCargo : null,
    };
  }

  // --- World setup ----------------------------------------------------------------------------

  function ensureWorld() {
    return tx(() => {
      if (q("SELECT value FROM meta WHERE key = 'world'").get()) return false;
      createWorld(clock());
      return true;
    });
  }

  /** Camps on the whole map, and the world's birth time (the season clock starts here). */
  function createWorld(t) {
    {
      const insertV = q('INSERT INTO villages (user_id, name, x, y, wood, stone, iron, food, updated_at, npc_level) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const insertB = q('INSERT INTO buildings (village_id, type, level) VALUES (?, ?, ?)');
      for (let x = -mapRadius; x <= mapRadius; x++) {
        for (let y = -mapRadius; y <= mapRadius; y++) {
          const lvl = campLevelAt(x, y);
          if (!lvl) continue;
          const blds = CAMP.buildings(lvl);
          const half = storageCapacity(blds.storehouse) / 2;
          const id = Number(insertV.run('Rövarläger', x, y, half, half, half, half, t, lvl).lastInsertRowid);
          for (const [b, l] of Object.entries(blds)) if (l > 0) insertB.run(id, b, l);
          addUnits(id, id, CAMP.units(lvl));
        }
      }
      q("INSERT INTO meta (key, value) VALUES ('world', ?)").run(JSON.stringify({ created: t, radius: mapRadius }));
    }
  }

  function findHomeTile() {
    const players = q('SELECT COUNT(*) AS n FROM villages WHERE user_id IS NOT NULL').get().n;
    const target = Math.min(mapRadius - 2, 4 + 2.2 * Math.sqrt(players));
    const taken = q('SELECT 1 FROM villages WHERE x = ? AND y = ?');
    const free = (x, y) =>
      Math.abs(x) <= mapRadius && Math.abs(y) <= mapRadius && terrainAt(x, y) !== 'lake' && !taken.get(x, y);
    for (let i = 0; i < 400; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = target + (Math.random() * 4 - 2) + i / 40;
      const x = Math.round(Math.cos(a) * r), y = Math.round(Math.sin(a) * r);
      if (free(x, y)) return { x, y };
    }
    for (let x = -mapRadius; x <= mapRadius; x++) for (let y = -mapRadius; y <= mapRadius; y++) if (free(x, y)) return { x, y };
    throw new GameError('Kartan är full.', 503);
  }

  function createVillageFor(user, name, pos = null, t = clock(), capital = false) {
    const { x, y } = pos ?? findHomeTile();
    const s = START_RESOURCES;
    const id = Number(q('INSERT INTO villages (user_id, name, x, y, wood, stone, iron, food, updated_at, is_capital) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(user.id, name, x, y, s, s, s, s, t, capital ? 1 : 0).lastInsertRowid);
    const insertB = q('INSERT INTO buildings (village_id, type, level) VALUES (?, ?, ?)');
    for (const [b, l] of Object.entries(START_BUILDINGS)) insertB.run(id, b, l);
    return id;
  }

  // --- Accounts -------------------------------------------------------------------------------

  function createPlayer({ name, passHash, clan }) {
    if (!has(CLANS, clan)) throw new GameError('Välj en klan.');
    return tx(() => {
      if (q('SELECT 1 FROM users WHERE name = ?').get(name)) throw new GameError('Namnet är upptaget.', 409);
      const t = clock();
      const until = t + Math.round((protectionHours * 3600_000) / speed);
      const id = Number(q('INSERT INTO users (name, pass, clan, created_at, protected_until) VALUES (?, ?, ?, ?, ?)')
        .run(name, passHash, clan, t, until).lastInsertRowid);
      const user = getUser(id);
      const vid = createVillageFor(user, `${genitive(name)} gård`, null, t, true);
      ensureHero(id);
      return { userId: id, villageId: vid };
    });
  }

  // --- Commands -------------------------------------------------------------------------------

  function ownVillage(userId, vid) {
    const v = getVillage(vid);
    if (!v || v.user_id !== userId) throw new GameError('Byn hittades inte.', 404);
    return v;
  }

  /** A village where the player may build and train: not a rune stone. */
  function ownSettlement(userId, vid) {
    const v = ownVillage(userId, vid);
    if (v.is_stone) throw new GameError('Vid en runsten går det inte att bygga, träna eller byta namn.');
    return v;
  }

  function command(fn) {
    return (...args) => tx(() => {
      processDue(clock());
      return fn(...args);
    });
  }

  const build = command((userId, vid, type) => {
    if (!has(BUILDINGS, type)) throw new GameError('Okänd byggnad.');
    const b = BUILDINGS[type];
    const here = ownSettlement(userId, vid);
    if (type === 'harbor' && !nearWater(here.x, here.y)) throw new GameError('Byn ligger inte vid en sjö, så den kan inte ha någon hamn.');
    const t = clock();
    const v = settle(vid, t);
    const levels = levelsOf(vid);
    const queue = q('SELECT * FROM build_queue WHERE village_id = ? ORDER BY ends_at').all(vid);
    if (queue.length >= BUILD_QUEUE_LENGTH) throw new GameError(`Byggkön är full (högst ${BUILD_QUEUE_LENGTH}).`);
    const level = levels[type] + queue.filter((j) => j.type === type).length + 1;
    if (level > b.max) throw new GameError(`${b.name} är redan på högsta nivå.`);
    const missing = missingRequirements(b.req, levels);
    if (missing.length) throw new GameError(`Kräver ${missing.map((m) => `${BUILDINGS[m.building].name} nivå ${m.level}`).join(' och ')}.`);
    spend(v, buildCost(type, level));
    const start = queue.length ? queue[queue.length - 1].ends_at : t;
    // A Långhus already in the queue will be finished when this job starts.
    const hall = Math.max(levels.hall, ...queue.filter((j) => j.type === 'hall').map((j) => j.level));
    const ends = start + scaled(buildTime(type, level, hall));
    q('INSERT INTO build_queue (village_id, type, level, starts_at, ends_at) VALUES (?, ?, ?, ?, ?)').run(vid, type, level, start, ends);
    return { endsAt: ends };
  });

  const cancelBuild = command((userId, vid, jobId) => {
    ownVillage(userId, vid);
    const queue = q('SELECT * FROM build_queue WHERE village_id = ? ORDER BY ends_at').all(vid);
    const last = queue[queue.length - 1];
    if (!last || last.id !== jobId) throw new GameError('Bara det sista bygget i kön kan avbrytas.');
    settle(vid, clock());
    // The full refund is returned, even past the storage limit.
    deposit(vid, buildCost(last.type, last.level), { uncapped: true });
    q('DELETE FROM build_queue WHERE id = ?').run(jobId);
    return { ok: true };
  });

  const train = command((userId, vid, type, count) => {
    if (!has(UNITS, type) || !UNITS[type].at) throw new GameError('Okänd trupp.');
    const u = UNITS[type];
    count = Math.floor(Number(count));
    if (!(count >= 1 && count <= 100_000)) throw new GameError('Ange ett antal.');
    ownSettlement(userId, vid);
    const t = clock();
    const v = settle(vid, t);
    const levels = levelsOf(vid);
    const missing = missingRequirements(u.req, levels);
    if (missing.length) throw new GameError(`Kräver ${missing.map((m) => `${BUILDINGS[m.building].name} nivå ${m.level}`).join(' och ')}.`);
    spend(v, unitCost(type, count));
    const clan = getUser(userId).clan;
    const each = scaled(trainTime(type, levels[u.at], clan));
    const last = q('SELECT * FROM train_queue WHERE village_id = ? AND building = ? ORDER BY next_at + (remaining - 1) * each_ms DESC LIMIT 1').get(vid, u.at);
    const lastEnd = last ? last.next_at + (last.remaining - 1) * last.each_ms : t;
    const first = Math.max(t, lastEnd) + each;
    q('INSERT INTO train_queue (village_id, building, type, remaining, each_ms, next_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(vid, u.at, type, count, each, first);
    return { endsAt: first + (count - 1) * each, count };
  });

  function targetAt(x, y) {
    x = Math.trunc(Number(x));
    y = Math.trunc(Number(y));
    const v = q('SELECT * FROM villages WHERE x = ? AND y = ?').get(x, y);
    if (!v) throw new GameError(`Det finns ingen by på (${x}|${y}).`);
    return v;
  }

  function cleanUnits(units) {
    const out = {};
    if (!units || typeof units !== 'object' || Array.isArray(units)) return out;
    for (const [t, n] of Object.entries(units)) {
      if (!has(UNITS, t)) continue;
      const c = Math.floor(Number(n));
      if (c > 0) out[t] = c;
    }
    return out;
  }

  const sendTroops = command((userId, vid, { x, y, kind, units } = {}) => {
    if (!MISSIONS.includes(kind)) throw new GameError('Välj uppdrag.');
    const home = ownVillage(userId, vid);
    const send = cleanUnits(units);
    if (!Object.keys(send).length) throw new GameError('Välj trupper att skicka.');
    if (kind === 'settle') return sendSettlers(userId, home, Math.trunc(Number(x)), Math.trunc(Number(y)), send);
    if (send.settler) throw new GameError('Nybyggare följer bara med för att grunda en by.');
    const target = targetAt(x, y);
    if (target.id === home.id) throw new GameError('Trupperna står redan här.');
    if (kind === 'scout' && Object.keys(send).some((t) => t !== 'scout')) throw new GameError('Bara spejare kan skickas på spaning.');
    if (kind !== 'scout' && kind !== 'reinforce' && Object.keys(send).every((t) => t === 'scout')) {
      throw new GameError('Spejare strider inte. Välj uppdraget Spana.');
    }
    const t = clock();
    if (kind === 'reinforce' && !target.user_id) throw new GameError(target.is_stone ? 'Draugarna tar inte emot förstärkning.' : 'Rövarläger tar inte emot förstärkning.');
    if (HOSTILE.has(kind)) {
      if (target.user_id === userId) throw new GameError('Du kan inte anfalla din egen by.');
      if (target.user_id) {
        const defender = getUser(target.user_id);
        const me = getUser(userId);
        if (me.alliance_id && me.alliance_id === defender.alliance_id) throw new GameError(`${defender.name} är med i ditt fölag.`);
        if (inPact(me.alliance_id, defender.alliance_id)) throw new GameError(`${defender.name} hör till ett fölag ni har förbund med.`);
        // Rune stones are never protected: whoever holds one can be challenged.
        if (defender.protected_until > t && !target.is_stone) throw new GameError(`${defender.name} står under fridslöfte till ${new Date(defender.protected_until).toLocaleString('sv-SE')}.`);
        // Attacking another player ends your own protection.
        q('UPDATE users SET protected_until = 0 WHERE id = ? AND protected_until > ?').run(userId, t);
      }
    }
    settle(vid, t);
    const have = homeUnits(vid);
    for (const [type, n] of Object.entries(send)) {
      if (have[type] < n) throw new GameError(`Du har bara ${have[type]} ${UNITS[type].name.toLowerCase()} hemma.`);
    }
    for (const [type, n] of Object.entries(send)) setStack(vid, vid, type, have[type] - n);
    const clan = getUser(userId).clan;
    const ms = scaled(travelTime(distance(home, target), armySpeed(send, clan) * sea(home, target)));
    q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at, target_owner) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(kind, vid, target.id, vid, JSON.stringify(send), '{}', t, t + ms, target.user_id ?? 0);
    return { arrivesAt: t + ms };
  });

  function sendSettlers(userId, home, x, y, send) {
    if (Object.keys(send).some((t) => t !== 'settler') || send.settler !== SETTLERS_NEEDED) {
      throw new GameError(`Skicka exakt ${SETTLERS_NEEDED} nybyggare, och inga andra trupper.`);
    }
    if (!tileFree(x, y)) throw new GameError(`Rutan (${x}|${y}) går inte att bebygga.`);
    const already = q(`SELECT 1 FROM movements m JOIN villages v ON v.id = m.home_id
                       WHERE m.kind = 'settle' AND v.user_id = ? AND m.to_x = ? AND m.to_y = ?`).get(userId, x, y);
    if (already) throw new GameError('Du har redan nybyggare på väg dit.');
    if (slotsOf(userId).free < 1) throw new GameError('Du har ingen ledig plats för en ny by. Var femte nivå på huvudgårdens Tingshus ger en plats.');
    const t = clock();
    settle(home.id, t);
    const have = homeUnits(home.id);
    if (have.settler < SETTLERS_NEEDED) throw new GameError(`Du har bara ${have.settler} nybyggare hemma.`);
    setStack(home.id, home.id, 'settler', have.settler - SETTLERS_NEEDED);
    const ms = scaled(travelTime(distance(home, { x, y }), armySpeed(send, getUser(userId).clan) * sea(home, { x, y })));
    q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at, to_x, to_y) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('settle', home.id, 0, home.id, JSON.stringify(send), '{}', t, t + ms, x, y);
    return { arrivesAt: t + ms };
  }

  function merchantsOf(vid) {
    const total = levelsOf(vid).market;
    const busy = q("SELECT units FROM movements WHERE home_id = ? AND kind IN ('trade', 'trade_return')").all(vid)
      .reduce((s, m) => s + (parse(m.units).merchants ?? 0), 0);
    return { total, busy, free: Math.max(0, total - busy) };
  }

  const sendResources = command((userId, vid, { x, y, resources } = {}) => {
    const from = ownVillage(userId, vid);
    const target = targetAt(x, y);
    if (target.id === from.id) throw new GameError('Välj en annan by.');
    if (!target.user_id || target.is_stone) throw new GameError(target.is_stone ? 'Runstenar tar inte emot köpmän.' : 'Rövarläger tar inte emot köpmän.');
    const cargo = {};
    let total = 0;
    for (const r of RESOURCES) {
      const n = Math.max(0, Math.floor(Number(resources?.[r]) || 0));
      cargo[r] = n;
      total += n;
    }
    if (total <= 0) throw new GameError('Välj råvaror att skicka.');
    const clan = getUser(userId).clan;
    const carry = Math.floor(MERCHANT_CARRY * (CLANS[clan].carry ?? 1));
    const needed = Math.ceil(total / carry);
    const m = merchantsOf(vid);
    if (needed > m.free) throw new GameError(`Det behövs ${needed} köpmän men bara ${m.free} är lediga.`);
    const t = clock();
    spend(settle(vid, t), cargo);
    const ms = scaled(travelTime(distance(from, target), MERCHANT_SPEED * (CLANS[clan].speed ?? 1) * sea(from, target)));
    q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at, target_owner) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('trade', vid, target.id, vid, JSON.stringify({ merchants: needed }), JSON.stringify(cargo), t, t + ms, target.user_id ?? 0);
    return { arrivesAt: t + ms };
  });

  /** Send troops standing in `stationId` back to `homeId`. Either the owner of the troops or of the station may do it. */
  const returnTroops = command((userId, stationId, homeId) => {
    const station = getVillage(stationId);
    const home = getVillage(homeId);
    if (!station || !home || stationId === homeId) throw new GameError('Trupperna hittades inte.', 404);
    if (station.user_id !== userId && home.user_id !== userId) throw new GameError('Trupperna hittades inte.', 404);
    const units = unitsMap(q('SELECT type, count FROM units WHERE village_id = ? AND home_id = ?').all(stationId, homeId));
    const t = clock();
    settle(homeId, t);
    q('DELETE FROM units WHERE village_id = ? AND home_id = ?').run(stationId, homeId);
    const arrives = returnArmy(stationId, home, units, {}, t);
    if (!arrives) throw new GameError('Det finns inga trupper att skicka hem.');
    return { arrivesAt: arrives };
  });

  const renameVillage = command((userId, vid, name) => {
    ownSettlement(userId, vid);
    name = cleanPlayerText(name);
    if (name.length < 2 || name.length > 30) throw new GameError('Namnet ska vara 2–30 tecken.');
    q('UPDATE villages SET name = ? WHERE id = ?').run(name, vid);
    return { ok: true };
  });

  // --- Views ----------------------------------------------------------------------------------

  function buildingEffect(type, level, v, clan) {
    const b = BUILDINGS[type];
    const bonus = TERRAIN[terrainAt(v.x, v.y)].bonus;
    if (b.produces) {
      const f = (bonus === b.produces ? TERRAIN_BONUS : 1) * speed;
      return `${sv(production(level) * f)} per timme`;
    }
    switch (type) {
      case 'hall': {
        const cut = Math.round((1 - 1 / (1 + 0.07 * Math.max(0, level - 1))) * 100);
        return cut > 0 ? `Byggtid −${cut} %` : 'Normal byggtid';
      }
      case 'storehouse': return `Rymmer ${sv(storageCapacity(level))} av varje`;
      case 'cellar': return `Gömmer ${sv(hiddenByCellar(level))} av varje`;
      case 'wall': {
        const w = wallBonus(level, clan);
        return `+${Math.round((w.multiplier - 1) * 100)} % försvar, +${w.flat} grundförsvar`;
      }
      case 'yard':
      case 'stable': {
        if (level <= 0) return 'Inte byggd';
        const cut = Math.round((1 - 0.93 ** Math.max(0, level - 1)) * 100);
        return cut > 0 ? `Träningstid −${cut} %` : 'Normal träningstid';
      }
      case 'market': return level === 1 ? '1 köpman' : `${level} köpmän`;
      case 'harbor': return level > 0 ? `Långskepp: +${Math.round(HARBOR_SPEED_PER_LEVEL * level * 100)} % fart mellan platser vid vatten` : 'Inte byggd';
      case 'smithy': {
        const unlocks = Object.values(UNITS).filter((u) => u.req.smithy === level).map((u) => u.name.toLowerCase());
        return unlocks.length ? `Låser upp ${unlocks.join(' och ')}` : level > 0 ? `Smedja nivå ${level}` : 'Inte byggd';
      }
      case 'thing': {
        const unlocks = Object.values(UNITS).filter((u) => u.req.thing === level).map((u) => u.name.toLowerCase());
        const slots = expansionSlots(level);
        const parts = [];
        if (unlocks.length) parts.push(`Låser upp ${unlocks.join(' och ')}`);
        if (slots > 0) parts.push(`${slots} ${slots === 1 ? 'extra by' : 'extra byar'} (på huvudgården)`);
        return parts.join(' · ') || (level > 0 ? `Tingshus nivå ${level}` : 'Inte byggd');
      }
      default: return '';
    }
  }

  function movementView(m, vid, userId, ref) {
    const units = parse(m.units);
    const outgoing = m.home_id === vid && m.kind !== 'return' && m.kind !== 'trade_return';
    const homeOwner = getVillage(m.home_id)?.user_id ?? null;
    // You never see the size of someone else's army on its way to you.
    const visible = homeOwner === userId;
    const land = { name: parse(m.info ?? '{}').name ?? 'Obebott land', x: m.to_x, y: m.to_y };
    return {
      id: m.id,
      kind: m.kind,
      direction: m.to_id === vid && !outgoing ? 'in' : 'out',
      from: m.from_id === 0 && m.to_x != null ? land : ref(m.from_id),
      to: m.kind === 'settle' || m.kind === 'adventure' ? land : ref(m.to_id),
      units: visible ? units : null,
      cargo: visible || m.kind === 'trade' ? parse(m.cargo) : null,
      startedAt: m.started_at,
      arrivesAt: m.arrives_at,
    };
  }

  function villageState(userId, vid) {
    return tx(() => {
      processDue(clock());
      ownVillage(userId, vid);
      const t = clock();
      const v = settle(vid, t);
      const ref = refCache();
      const user = getUser(userId);
      const levels = levelsOf(vid);
      const r = rates(v, levels);
      const eat = upkeepOf(vid) * speed;
      const queue = q('SELECT * FROM build_queue WHERE village_id = ? ORDER BY ends_at').all(vid);
      const queued = (type) => queue.filter((j) => j.type === type).length;
      const coastal = nearWater(v.x, v.y);

      const buildings = BUILDING_ORDER.map((type) => {
        const b = BUILDINGS[type];
        const level = levels[type];
        const nextLevel = level + queued(type) + 1;
        const maxed = nextLevel > b.max;
        return {
          type, name: b.name, desc: b.desc, level, max: b.max, nextLevel: maxed ? null : nextLevel,
          effect: buildingEffect(type, level, v, user.clan),
          nextEffect: maxed ? null : buildingEffect(type, nextLevel, v, user.clan),
          cost: maxed ? null : buildCost(type, nextLevel),
          time: maxed ? null : scaled(buildTime(type, nextLevel, Math.max(levels.hall, ...queue.filter((j) => j.type === 'hall').map((j) => j.level)))),
          missing: missingRequirements(b.req, levels).map((m) => ({ ...m, name: BUILDINGS[m.building].name })),
          blocked: type === 'harbor' && !coastal ? 'Bara vid en sjö' : null,
        };
      });

      const home = homeUnits(vid);
      const clan = CLANS[user.clan];
      const units = UNIT_ORDER.map((type) => {
        const u = UNITS[type];
        return {
          // Values include the clan's bonuses, so the player sees what their own troops can do.
          type, name: u.name, desc: u.desc,
          atk: Math.round(u.atk * clan.atk), def: Math.round(u.def * clan.def),
          speed: Math.round(u.speed * clan.speed * 10) / 10, carry: Math.floor(u.carry * clan.carry), upkeep: u.upkeep,
          home: home[type], cost: unitCost(type),
          time: scaled(trainTime(type, levels[u.at], user.clan)),
          missing: missingRequirements(u.req, levels).map((m) => ({ ...m, name: BUILDINGS[m.building].name })),
        };
      });

      const group = (rows, key) => {
        const out = new Map();
        for (const row of rows) {
          if (!out.has(row[key])) out.set(row[key], []);
          out.get(row[key]).push(row);
        }
        return [...out.entries()];
      };
      const guests = group(q('SELECT * FROM units WHERE village_id = ? AND home_id != ?').all(vid, vid), 'home_id')
        .map(([homeId, rows]) => ({ home: ref(homeId), units: unitsMap(rows) }));
      const abroad = group(q('SELECT * FROM units WHERE home_id = ? AND village_id != ?').all(vid, vid), 'village_id')
        .map(([stationId, rows]) => ({ station: ref(stationId), units: unitsMap(rows) }));

      // Three indexed lookups instead of one OR over the whole table.
      const moves = q(`SELECT * FROM movements WHERE home_id = ?
                       UNION SELECT * FROM movements WHERE to_id = ?
                       UNION SELECT * FROM movements WHERE from_id = ?
                       ORDER BY arrives_at`).all(vid, vid, vid)
        .filter((m) => m.kind !== 'trade_return' || RESOURCES.some((r) => parse(m.cargo)[r] > 0))
        .filter((m) => !((m.kind === 'return' || m.kind === 'trade_return') && m.to_id !== vid))
        .map((m) => movementView(m, vid, userId, ref));

      return {
        now: t,
        speed,
        village: {
          id: v.id, name: v.name, x: v.x, y: v.y,
          terrain: terrainAt(v.x, v.y), terrainName: TERRAIN[terrainAt(v.x, v.y)].name,
          terrainBonus: TERRAIN[terrainAt(v.x, v.y)].bonus,
          renown: renown(levels),
          loyalty: Math.floor(v.loyalty),
          isCapital: !!v.is_capital,
          coastal,
          seaSpeed: seaFactor(levels.harbor ?? 0, coastal, true),
        },
        slots: slotsOf(userId),
        resources: Object.fromEntries(RESOURCES.map((res) => [res, v[res]])),
        rates: { ...r, food: r.food - eat },
        grossFood: r.food,
        upkeep: eat,
        capacity: storageCapacity(levels.storehouse),
        hidden: hiddenByCellar(levels.cellar),
        buildings,
        buildQueue: queue.map((j) => ({ id: j.id, type: j.type, name: BUILDINGS[j.type].name, level: j.level, startsAt: j.starts_at, endsAt: j.ends_at })),
        buildQueueMax: BUILD_QUEUE_LENGTH,
        units,
        trainQueue: q('SELECT * FROM train_queue WHERE village_id = ? ORDER BY next_at').all(vid).map((j) => ({
          id: j.id, type: j.type, name: UNITS[j.type].name, remaining: j.remaining, nextAt: j.next_at,
          endsAt: j.next_at + (j.remaining - 1) * j.each_ms, building: j.building,
        })),
        guests,
        abroad,
        movements: moves,
        merchants: { ...merchantsOf(vid), carry: Math.floor(MERCHANT_CARRY * (CLANS[user.clan].carry ?? 1)) },
      };
    });
  }

  function me(userId) {
    processDue(clock());
    const u = getUser(userId);
    if (!u) return null;
    tx(() => ensureHero(userId));
    const villages = q('SELECT id, name, x, y, is_capital AS capital FROM villages WHERE user_id = ? AND is_stone = 0 ORDER BY is_capital DESC, id').all(userId);
    const stones = q('SELECT id, name, x, y FROM villages WHERE user_id = ? AND is_stone = 1 ORDER BY id').all(userId);
    const ss = seasonState();
    const unread = q('SELECT COUNT(*) AS n FROM reports WHERE user_id = ? AND read = 0').get(userId).n;
    const unreadMessages = q('SELECT COUNT(*) AS n FROM messages WHERE to_id = ? AND read = 0 AND recipient_deleted = 0').get(userId).n;
    const alliance = u.alliance_id ? q('SELECT id, name, tag FROM alliances WHERE id = ?').get(u.alliance_id) : null;
    const invites = q('SELECT COUNT(*) AS n FROM alliance_invites WHERE user_id = ?').get(userId).n;
    // Hostile armies on their way to any of the player's villages or stones (kind and size stay hidden).
    const threats = q(`SELECT m.id, m.arrives_at AS arrivesAt, t.id AS villageId, t.name AS village FROM movements m
                       JOIN villages t ON t.id = m.to_id JOIN villages h ON h.id = m.home_id
                       WHERE t.user_id = ? AND m.kind IN ('attack', 'raid', 'scout') AND COALESCE(h.user_id, 0) != ?
                       ORDER BY m.arrives_at LIMIT 50`).all(userId, userId);
    return {
      id: u.id, name: u.name, clan: u.clan, clanName: CLANS[u.clan].name,
      protectedUntil: u.protected_until, villages, unreadReports: unread, unreadMessages,
      alliance: alliance ? { ...alliance, role: u.alliance_role } : null, allianceInvites: invites, threats,
      stones, season: { number: metaGet('season') ?? 1, riseAt: ss.riseAt, risen: ss.risen, winner: ss.winner, resetAt: resetAt(ss) },
    };
  }

  function map(cx, cy, radius, userId = null) {
    const mine = userId ? getUser(userId)?.alliance_id : null;
    const kinds = new Map();
    if (mine) {
      for (const r of q("SELECT * FROM alliance_relations WHERE status = 'active' AND (a_id = ? OR b_id = ?)").all(mine, mine)) {
        kinds.set(r.a_id === mine ? r.b_id : r.a_id, r.kind);
      }
    }
    const relationKind = (allianceId) => kinds.get(allianceId) ?? null;
    const clampInt = (n, lo, hi, dflt) => (Number.isFinite(Number(n)) ? Math.min(hi, Math.max(lo, Math.trunc(Number(n)))) : dflt);
    radius = clampInt(radius, 1, 12, 7);
    cx = clampInt(cx, -mapRadius, mapRadius, 0);
    cy = clampInt(cy, -mapRadius, mapRadius, 0);
    const rows = q(`SELECT v.id, v.name, v.x, v.y, v.user_id, v.npc_level, v.is_capital, v.is_stone, v.stone_big, u.name AS owner, u.clan, u.alliance_id,
                      (SELECT tag FROM alliances a WHERE a.id = u.alliance_id) AS tag,
                      (SELECT COALESCE(SUM(level), 0) FROM buildings b WHERE b.village_id = v.id) AS renown
                    FROM villages v LEFT JOIN users u ON u.id = v.user_id
                    WHERE v.x BETWEEN ? AND ? AND v.y BETWEEN ? AND ?`)
      .all(cx - radius, cx + radius, cy - radius, cy + radius);
    const byPos = new Map(rows.map((r) => [`${r.x},${r.y}`, r]));
    const tiles = [];
    for (let y = cy + radius; y >= cy - radius; y--) {
      for (let x = cx - radius; x <= cx + radius; x++) {
        const out = Math.abs(x) > mapRadius || Math.abs(y) > mapRadius;
        const v = byPos.get(`${x},${y}`);
        tiles.push({
          x, y, terrain: out ? 'void' : terrainAt(x, y), coastal: !out && nearWater(x, y),
          village: v ? {
            id: v.id, name: v.name, owner: v.owner, clan: v.clan, renown: v.renown, camp: v.npc_level || 0,
            userId: v.user_id, alliance: v.tag, allianceId: v.alliance_id, capital: !!v.is_capital,
            stone: v.is_stone ? { glory: stoneRate(v), big: !!v.stone_big } : null,
            relation: v.alliance_id ? relationKind(v.alliance_id) : null,
          } : null,
        });
      }
    }
    return { cx, cy, radius, mapRadius, tiles };
  }

  // The ranking adds up every building of every player: cache it for a minute.
  let rankingCache = null;
  function ranking() {
    const t = clock();
    if (rankingCache && t - rankingCache.at < 60_000) return rankingCache.list;
    const list = q(`SELECT u.name, u.clan, COUNT(DISTINCT CASE WHEN v.is_stone = 0 THEN v.id END) AS villages,
                (SELECT tag FROM alliances a WHERE a.id = u.alliance_id) AS alliance,
                (SELECT COALESCE(SUM(b.level), 0) FROM buildings b JOIN villages v2 ON v2.id = b.village_id WHERE v2.user_id = u.id) AS renown
              FROM users u JOIN villages v ON v.user_id = u.id
              GROUP BY u.id ORDER BY renown DESC, u.created_at ASC LIMIT 100`).all()
      .map((r, i) => ({ rank: i + 1, ...r, clanName: CLANS[r.clan]?.name }));
    rankingCache = { at: t, list };
    return list;
  }

  /** Housekeeping: old reports go after 30 days. */
  function cleanup(now = clock()) {
    return q('DELETE FROM reports WHERE created_at < ?').run(now - REPORT_MAX_AGE_MS).changes;
  }

  function reports(userId) {
    return q('SELECT id, created_at, kind, title, read FROM reports WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 200').all(userId);
  }

  function readReport(userId, id) {
    const r = q('SELECT * FROM reports WHERE id = ? AND user_id = ?').get(id, userId);
    if (!r) throw new GameError('Rapporten hittades inte.', 404);
    if (!r.read) q('UPDATE reports SET read = 1 WHERE id = ?').run(id);
    return { ...r, body: parse(r.body) };
  }

  function deleteReport(userId, id) {
    q('DELETE FROM reports WHERE id = ? AND user_id = ?').run(id, userId);
  }

  // --- Messages -------------------------------------------------------------------------------

  function cleanText(v, max, what, multiline = false) {
    const out = cleanPlayerText(v, { multiline });
    if (!out) throw new GameError(`Skriv ${what}.`);
    if (out.length > max) throw new GameError(`${what[0].toUpperCase()}${what.slice(1)} får vara högst ${max} tecken.`);
    return out;
  }

  const sendMessage = (userId, { to, subject, body, alliance } = {}) => tx(() => {
    const me = getUser(userId);
    subject = cleanPlayerText(subject) || '(inget ämne)';
    if (subject.length > 100) throw new GameError('Ämnet får vara högst 100 tecken.');
    body = cleanText(body, 5000, 'ett meddelande', true);
    let recipients;
    if (alliance === true) {
      if (!me.alliance_id) throw new GameError('Du är inte med i något fölag.');
      recipients = q('SELECT id FROM users WHERE alliance_id = ? AND id != ?').all(me.alliance_id, userId).map((r) => r.id);
      if (!recipients.length) throw new GameError('Det finns inga andra i fölaget än.');
      const tag = q('SELECT tag FROM alliances WHERE id = ?').get(me.alliance_id).tag;
      subject = `[${tag}] ${subject}`.slice(0, 100);
    } else {
      const r = q('SELECT id FROM users WHERE name = ?').get(cleanPlayerText(to));
      if (!r) throw new GameError('Det finns ingen hövding med det namnet.');
      if (r.id === userId) throw new GameError('Du kan inte skriva till dig själv.');
      recipients = [r.id];
    }
    const t = clock();
    // One message counts once, however many it goes to.
    const recent = q(`SELECT COUNT(DISTINCT created_at || '|' || subject || '|' || body) AS n FROM messages WHERE from_id = ? AND created_at > ?`).get(userId, t - 60_000).n;
    if (recent >= 20) throw new GameError('Du skickar för många meddelanden. Vänta en minut.', 429);
    const ins = q('INSERT INTO messages (from_id, to_id, subject, body, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const r of recipients) ins.run(userId, r, subject, body, t);
    return { sent: recipients.length };
  });

  function messages(userId, box) {
    if (box === 'out') {
      // A message to the whole alliance is stored once per member but listed once.
      return q(`SELECT MIN(m.id) AS id, m.subject, m.created_at, 1 AS read, COUNT(*) AS recipients,
                  CASE WHEN COUNT(*) > 1 THEN COUNT(*) || ' mottagare' ELSE MIN(u.name) END AS other
                FROM messages m LEFT JOIN users u ON u.id = m.to_id
                WHERE m.from_id = ? AND m.sender_deleted = 0
                GROUP BY m.created_at, m.subject, m.body ORDER BY m.created_at DESC, id DESC LIMIT 200`).all(userId);
    }
    return q(`SELECT m.id, m.subject, m.created_at, m.read, u.name AS other FROM messages m LEFT JOIN users u ON u.id = m.from_id
              WHERE m.to_id = ? AND m.recipient_deleted = 0 ORDER BY m.created_at DESC, m.id DESC LIMIT 200`).all(userId);
  }

  function readMessage(userId, id) {
    const m = q(`SELECT m.*, f.name AS from_name, r.name AS to_name FROM messages m
                 LEFT JOIN users f ON f.id = m.from_id LEFT JOIN users r ON r.id = m.to_id WHERE m.id = ?`).get(id);
    const mine = m && ((m.to_id === userId && !m.recipient_deleted) || (m.from_id === userId && !m.sender_deleted));
    if (!mine) throw new GameError('Meddelandet hittades inte.', 404);
    if (m.to_id === userId && !m.read) q('UPDATE messages SET read = 1 WHERE id = ?').run(id);
    let toName = m.to_name;
    if (m.from_id === userId) {
      const n = q('SELECT COUNT(*) AS n FROM messages WHERE from_id = ? AND created_at = ? AND subject = ? AND body = ?').get(userId, m.created_at, m.subject, m.body).n;
      if (n > 1) toName = `${n} mottagare`;
    }
    return { id: m.id, subject: m.subject, body: m.body, createdAt: m.created_at, from: m.from_name, to: toName, incoming: m.to_id === userId };
  }

  function deleteMessage(userId, id) {
    q('UPDATE messages SET recipient_deleted = 1 WHERE id = ? AND to_id = ?').run(id, userId);
    // For the sender, deleting one copy of an alliance message deletes the whole send.
    const m = q('SELECT * FROM messages WHERE id = ? AND from_id = ?').get(id, userId);
    if (m) {
      q('UPDATE messages SET sender_deleted = 1 WHERE from_id = ? AND created_at = ? AND subject = ? AND body = ?').run(userId, m.created_at, m.subject, m.body);
      q('DELETE FROM messages WHERE from_id = ? AND created_at = ? AND sender_deleted = 1 AND recipient_deleted = 1').run(userId, m.created_at);
    }
    q('DELETE FROM messages WHERE id = ? AND recipient_deleted = 1 AND (sender_deleted = 1 OR from_id IS NULL)').run(id);
  }

  // --- Alliances (fölag) -------------------------------------------------------------------------

  function allianceOf(userId) {
    const u = getUser(userId);
    if (!u.alliance_id) throw new GameError('Du är inte med i något fölag.');
    return u;
  }

  function requireLeader(userId) {
    const u = allianceOf(userId);
    if (u.alliance_role !== 'leader') throw new GameError('Bara fölagets ledare kan göra det.', 403);
    return u;
  }

  const createAlliance = (userId, { name, tag }) => tx(() => {
    if (getUser(userId).alliance_id) throw new GameError('Lämna ditt fölag först.');
    name = cleanPlayerText(name);
    tag = cleanPlayerText(tag).replace(/ /g, '');
    if (name.length < 3 || name.length > 30 || !LATIN_NAME.test(name)) throw new GameError('Namnet ska vara 3–30 tecken: bokstäver, siffror, mellanslag, - och _.');
    if (!/^[\p{Script=Latin}\p{Nd}]{2,5}$/u.test(tag)) throw new GameError('Förkortningen ska vara 2–5 bokstäver eller siffror.');
    if (q('SELECT 1 FROM alliances WHERE name = ? OR tag = ?').get(name, tag)) throw new GameError('Namnet eller förkortningen är upptagen.', 409);
    const id = Number(q('INSERT INTO alliances (name, tag, created_at) VALUES (?, ?, ?)').run(name, tag, clock()).lastInsertRowid);
    q("UPDATE users SET alliance_id = ?, alliance_role = 'leader' WHERE id = ?").run(id, userId);
    q('DELETE FROM alliance_invites WHERE user_id = ?').run(userId);
    return { id };
  });

  const inviteToAlliance = (userId, name) => tx(() => {
    const me = requireLeader(userId);
    const u = q('SELECT * FROM users WHERE name = ?').get(cleanPlayerText(name));
    if (!u) throw new GameError('Det finns ingen hövding med det namnet.');
    if (u.alliance_id === me.alliance_id) throw new GameError(`${u.name} är redan med.`);
    const members = q('SELECT COUNT(*) AS n FROM users WHERE alliance_id = ?').get(me.alliance_id).n;
    if (members >= ALLIANCE_MAX_MEMBERS) throw new GameError(`Ett fölag kan ha högst ${ALLIANCE_MAX_MEMBERS} medlemmar.`);
    const t = clock();
    if (q('SELECT 1 FROM alliance_invites WHERE alliance_id = ? AND user_id = ?').get(me.alliance_id, u.id)) {
      throw new GameError(`${u.name} är redan inbjuden.`);
    }
    const recent = q('SELECT COUNT(*) AS n FROM alliance_invites WHERE alliance_id = ? AND created_at > ?').get(me.alliance_id, t - 3600_000).n;
    if (recent >= INVITES_PER_HOUR) throw new GameError('Fölaget har bjudit in för många den senaste timmen.', 429);
    q('INSERT INTO alliance_invites (alliance_id, user_id, created_at) VALUES (?, ?, ?)').run(me.alliance_id, u.id, t);
    const a = q('SELECT * FROM alliances WHERE id = ?').get(me.alliance_id);
    report(u.id, t, 'alliance', `Inbjudan till fölaget ${a.name} [${a.tag}]`, { alliance: { id: a.id, name: a.name, tag: a.tag }, by: me.name });
    return { ok: true };
  });

  const answerInvite = (userId, allianceId, accept) => tx(() => {
    const inv = q('SELECT * FROM alliance_invites WHERE alliance_id = ? AND user_id = ?').get(allianceId, userId);
    if (!inv) throw new GameError('Inbjudan hittades inte.', 404);
    q('DELETE FROM alliance_invites WHERE alliance_id = ? AND user_id = ?').run(allianceId, userId);
    if (!accept) return { ok: true };
    if (getUser(userId).alliance_id) throw new GameError('Lämna ditt fölag först.');
    const members = q('SELECT COUNT(*) AS n FROM users WHERE alliance_id = ?').get(allianceId).n;
    if (members >= ALLIANCE_MAX_MEMBERS) throw new GameError('Fölaget är fullt.');
    q("UPDATE users SET alliance_id = ?, alliance_role = 'member' WHERE id = ?").run(allianceId, userId);
    q('DELETE FROM alliance_invites WHERE user_id = ?').run(userId);
    return { ok: true };
  });

  function removeMember(u) {
    q("UPDATE users SET alliance_id = NULL, alliance_role = '' WHERE id = ?").run(u.id);
    const rest = q('SELECT id, name, alliance_role FROM users WHERE alliance_id = ? ORDER BY created_at').all(u.alliance_id);
    if (!rest.length) {
      q('DELETE FROM alliances WHERE id = ?').run(u.alliance_id);
    } else if (!rest.some((r) => r.alliance_role === 'leader')) {
      q("UPDATE users SET alliance_role = 'leader' WHERE id = ?").run(rest[0].id);
      const a = q('SELECT name, tag FROM alliances WHERE id = ?').get(u.alliance_id);
      for (const r of rest) {
        report(r.id, clock(), 'alliance', r.id === rest[0].id ? `Du leder nu ${a.name}` : `${rest[0].name} leder nu ${a.name}`,
          { leader: rest[0].name, left: u.name, alliance: { name: a.name, tag: a.tag }, info: true });
      }
    }
  }

  const leaveAlliance = (userId) => tx(() => {
    removeMember(allianceOf(userId));
    return { ok: true };
  });

  const kickMember = (userId, memberId) => tx(() => {
    const me = requireLeader(userId);
    const m = getUser(memberId);
    if (!m || m.alliance_id !== me.alliance_id || m.id === userId) throw new GameError('Medlemmen hittades inte.', 404);
    removeMember(m);
    report(m.id, clock(), 'alliance', 'Du har uteslutits ur fölaget', { by: me.name, kicked: true });
    return { ok: true };
  });

  const setAllianceDescription = (userId, text) => tx(() => {
    const me = requireLeader(userId);
    const d = cleanPlayerText(text, { multiline: true });
    if (d.length > 2000) throw new GameError('Beskrivningen får vara högst 2000 tecken.');
    q('UPDATE alliances SET description = ? WHERE id = ?').run(d, me.alliance_id);
    return { ok: true };
  });

  // --- Diplomacy -------------------------------------------------------------------------------

  const pairOf = (x, y) => (x < y ? [x, y] : [y, x]);
  function relationOf(x, y) {
    if (!x || !y || x === y) return null;
    const [a, b] = pairOf(x, y);
    return q('SELECT * FROM alliance_relations WHERE a_id = ? AND b_id = ?').get(a, b) ?? null;
  }
  const inPact = (x, y) => {
    const r = relationOf(x, y);
    return !!r && r.kind === 'pact' && r.status === 'active';
  };
  function atWarUsers(u1, u2) {
    const a = u1 ? getUser(u1)?.alliance_id : null;
    const b = u2 ? getUser(u2)?.alliance_id : null;
    const r = relationOf(a, b);
    return !!r && r.kind === 'war' && r.status === 'active';
  }
  const allianceByTag = (tag) => {
    const a = q('SELECT * FROM alliances WHERE tag = ?').get(cleanPlayerText(tag).replace(/ /g, ''));
    if (!a) throw new GameError('Det finns inget fölag med den förkortningen.');
    return a;
  };
  const membersOf = (allianceId) => q('SELECT id FROM users WHERE alliance_id = ?').all(allianceId).map((r) => r.id);
  const leaderOf = (allianceId) => q("SELECT id FROM users WHERE alliance_id = ? AND alliance_role = 'leader'").get(allianceId)?.id;
  const tellAlliance = (allianceId, title, body) => {
    for (const id of membersOf(allianceId)) report(id, clock(), 'diplomacy', title, body);
  };
  const label = (a) => `${a.name} [${a.tag}]`;

  const proposePact = (userId, tag) => tx(() => {
    const me = requireLeader(userId);
    const other = allianceByTag(tag);
    if (other.id === me.alliance_id) throw new GameError('Det är ditt eget fölag.');
    const mine = q('SELECT * FROM alliances WHERE id = ?').get(me.alliance_id);
    const r = relationOf(mine.id, other.id);
    if (r?.kind === 'pact' && r.status === 'active') throw new GameError(`Ni har redan förbund med ${label(other)}.`);
    if (r?.kind === 'pact' && r.status === 'proposed') {
      if (r.proposer_id === mine.id) throw new GameError(`Ni väntar redan på svar från ${label(other)}.`);
      return answerPactInner(me, other, true);
    }
    const [a, b] = pairOf(mine.id, other.id);
    q(`INSERT INTO alliance_relations (a_id, b_id, kind, status, proposer_id, created_at) VALUES (?, ?, 'pact', 'proposed', ?, ?)
       ON CONFLICT (a_id, b_id) DO UPDATE SET kind = 'pact', status = 'proposed', proposer_id = excluded.proposer_id, created_at = excluded.created_at`)
      .run(a, b, mine.id, clock());
    const leader = leaderOf(other.id);
    if (leader) report(leader, clock(), 'diplomacy', `${label(mine)} föreslår förbund`, { proposal: { id: mine.id, name: mine.name, tag: mine.tag }, war: r?.kind === 'war' });
    return { ok: true };
  });

  function answerPactInner(me, other, accept) {
    const mine = q('SELECT * FROM alliances WHERE id = ?').get(me.alliance_id);
    const r = relationOf(mine.id, other.id);
    if (!r || r.kind !== 'pact' || r.status !== 'proposed' || r.proposer_id === mine.id) throw new GameError('Förslaget hittades inte.', 404);
    const [a, b] = pairOf(mine.id, other.id);
    if (!accept) {
      q('DELETE FROM alliance_relations WHERE a_id = ? AND b_id = ?').run(a, b);
      const leader = leaderOf(other.id);
      if (leader) report(leader, clock(), 'diplomacy', `${label(mine)} avböjde förbundet`, { info: true });
      return { ok: true };
    }
    q("UPDATE alliance_relations SET status = 'active', created_at = ? WHERE a_id = ? AND b_id = ?").run(clock(), a, b);
    tellAlliance(mine.id, `Förbund med ${label(other)}`, { pact: { name: other.name, tag: other.tag } });
    tellAlliance(other.id, `Förbund med ${label(mine)}`, { pact: { name: mine.name, tag: mine.tag } });
    return { ok: true };
  }

  const answerPact = (userId, otherId, accept) => tx(() => {
    const me = requireLeader(userId);
    const other = q('SELECT * FROM alliances WHERE id = ?').get(Number(otherId));
    if (!other) throw new GameError('Förslaget hittades inte.', 404);
    return answerPactInner(me, other, !!accept);
  });

  const declareWar = (userId, tag) => tx(() => {
    const me = requireLeader(userId);
    const other = allianceByTag(tag);
    if (other.id === me.alliance_id) throw new GameError('Det är ditt eget fölag.');
    const mine = q('SELECT * FROM alliances WHERE id = ?').get(me.alliance_id);
    const r = relationOf(mine.id, other.id);
    if (r?.kind === 'war') throw new GameError(`Ni är redan i krig med ${label(other)}.`);
    const [a, b] = pairOf(mine.id, other.id);
    q(`INSERT INTO alliance_relations (a_id, b_id, kind, status, proposer_id, created_at) VALUES (?, ?, 'war', 'active', ?, ?)
       ON CONFLICT (a_id, b_id) DO UPDATE SET kind = 'war', status = 'active', proposer_id = excluded.proposer_id, created_at = excluded.created_at`)
      .run(a, b, mine.id, clock());
    tellAlliance(mine.id, `Krig mot ${label(other)}`, { war: { name: other.name, tag: other.tag }, declared: true });
    tellAlliance(other.id, `${label(mine)} har förklarat krig`, { war: { name: mine.name, tag: mine.tag }, declared: false });
    return { ok: true };
  });

  /** End a pact, call off a proposal, or make peace. */
  const endRelation = (userId, otherId) => tx(() => {
    const me = requireLeader(userId);
    const other = q('SELECT * FROM alliances WHERE id = ?').get(Number(otherId));
    const r = other && relationOf(me.alliance_id, other.id);
    if (!r) throw new GameError('Det finns inget att avsluta.', 404);
    const mine = q('SELECT * FROM alliances WHERE id = ?').get(me.alliance_id);
    q('DELETE FROM alliance_relations WHERE a_id = ? AND b_id = ?').run(r.a_id, r.b_id);
    if (r.status === 'active') {
      const what = r.kind === 'war' ? 'Fred' : 'Förbundet upphör';
      tellAlliance(mine.id, `${what}: ${label(other)}`, { ended: r.kind, with: { name: other.name, tag: other.tag } });
      tellAlliance(other.id, `${what}: ${label(mine)}`, { ended: r.kind, with: { name: mine.name, tag: mine.tag } });
    }
    return { ok: true };
  });

  function relationsView(allianceId) {
    return q('SELECT * FROM alliance_relations WHERE a_id = ? OR b_id = ? ORDER BY created_at DESC').all(allianceId, allianceId).map((r) => {
      const otherId = r.a_id === allianceId ? r.b_id : r.a_id;
      const o = q('SELECT id, name, tag FROM alliances WHERE id = ?').get(otherId);
      return { alliance: o, kind: r.kind, status: r.status, incoming: r.status === 'proposed' && r.proposer_id !== allianceId, since: r.created_at };
    });
  }

  // --- Shared reports and the forum ----------------------------------------------------------

  function allianceReports(userId) {
    const u = allianceOf(userId);
    return q(`SELECT r.id, r.kind, r.title, r.created_at, u.name AS member FROM reports r JOIN users u ON u.id = r.user_id
              WHERE u.alliance_id = ? AND r.kind IN ('battle', 'scout') ORDER BY r.created_at DESC, r.id DESC LIMIT 60`).all(u.alliance_id);
  }

  function readAllianceReport(userId, id) {
    const u = allianceOf(userId);
    const r = q(`SELECT r.*, u.name AS member FROM reports r JOIN users u ON u.id = r.user_id
                 WHERE r.id = ? AND u.alliance_id = ? AND r.kind IN ('battle', 'scout')`).get(Number(id), u.alliance_id);
    if (!r) throw new GameError('Rapporten hittades inte.', 404);
    return { id: r.id, kind: r.kind, title: r.title, created_at: r.created_at, member: r.member, body: parse(r.body), shared: true };
  }

  const POSTS_PER_MINUTE = 6;
  function forumGuard(u, t) {
    const recent = q('SELECT COUNT(*) AS n FROM forum_posts WHERE author_id = ? AND created_at > ?').get(u.id, t - 60_000).n;
    if (recent >= POSTS_PER_MINUTE) throw new GameError('Du skriver för fort. Vänta en stund.', 429);
  }

  function forumThreads(userId) {
    const u = allianceOf(userId);
    return q(`SELECT t.id, t.title, t.created_at, t.updated_at, u.name AS author,
                (SELECT COUNT(*) FROM forum_posts p WHERE p.thread_id = t.id) AS posts
              FROM forum_threads t LEFT JOIN users u ON u.id = t.author_id
              WHERE t.alliance_id = ? ORDER BY t.updated_at DESC LIMIT 100`).all(u.alliance_id);
  }

  function forumThread(userId, id) {
    const u = allianceOf(userId);
    const t = q('SELECT * FROM forum_threads WHERE id = ? AND alliance_id = ?').get(Number(id), u.alliance_id);
    if (!t) throw new GameError('Tråden hittades inte.', 404);
    const posts = q(`SELECT p.id, p.body, p.created_at, u.name AS author FROM forum_posts p LEFT JOIN users u ON u.id = p.author_id
                     WHERE p.thread_id = ? ORDER BY p.created_at, p.id LIMIT 500`).all(t.id);
    return { id: t.id, title: t.title, posts, canDelete: u.alliance_role === 'leader' };
  }

  const createThread = (userId, { title, body } = {}) => tx(() => {
    const u = allianceOf(userId);
    const t = clock();
    forumGuard(u, t);
    title = cleanText(title, 100, 'en rubrik');
    body = cleanText(body, 5000, 'ett inlägg', true);
    const id = Number(q('INSERT INTO forum_threads (alliance_id, title, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(u.alliance_id, title, u.id, t, t).lastInsertRowid);
    q('INSERT INTO forum_posts (thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?)').run(id, u.id, body, t);
    return { id };
  });

  const replyThread = (userId, threadId, body) => tx(() => {
    const u = allianceOf(userId);
    const th = q('SELECT * FROM forum_threads WHERE id = ? AND alliance_id = ?').get(Number(threadId), u.alliance_id);
    if (!th) throw new GameError('Tråden hittades inte.', 404);
    const t = clock();
    forumGuard(u, t);
    body = cleanText(body, 5000, 'ett inlägg', true);
    q('INSERT INTO forum_posts (thread_id, author_id, body, created_at) VALUES (?, ?, ?, ?)').run(th.id, u.id, body, t);
    q('UPDATE forum_threads SET updated_at = ? WHERE id = ?').run(t, th.id);
    return { ok: true };
  });

  const deleteThread = (userId, threadId) => tx(() => {
    const u = requireLeader(userId);
    const r = q('DELETE FROM forum_threads WHERE id = ? AND alliance_id = ?').run(Number(threadId), u.alliance_id);
    if (!r.changes) throw new GameError('Tråden hittades inte.', 404);
    return { ok: true };
  });

  const renownOfUser = (id) => q('SELECT COALESCE(SUM(b.level), 0) AS n FROM buildings b JOIN villages v ON v.id = b.village_id WHERE v.user_id = ?').get(id).n;

  function allianceView(userId) {
    const u = getUser(userId);
    const invites = q(`SELECT a.id, a.name, a.tag FROM alliance_invites i JOIN alliances a ON a.id = i.alliance_id WHERE i.user_id = ?`).all(userId);
    if (!u.alliance_id) return { alliance: null, invites };
    const a = q('SELECT * FROM alliances WHERE id = ?').get(u.alliance_id);
    const members = q('SELECT id, name, clan, alliance_role AS role FROM users WHERE alliance_id = ? ORDER BY created_at').all(a.id)
      .map((m) => ({
        ...m, clanName: CLANS[m.clan]?.name, renown: renownOfUser(m.id),
        villages: q('SELECT name, x, y FROM villages WHERE user_id = ? AND is_stone = 0 ORDER BY is_capital DESC, id').all(m.id),
      }));
    const pending = q('SELECT u.name FROM alliance_invites i JOIN users u ON u.id = i.user_id WHERE i.alliance_id = ?').all(a.id).map((r) => r.name);
    return {
      alliance: { id: a.id, name: a.name, tag: a.tag, description: a.description, members, pending, role: u.alliance_role, relations: relationsView(a.id) },
      invites,
    };
  }

  // --- The champion -----------------------------------------------------------------------------

  const getHero = (userId) => (userId ? q('SELECT * FROM heroes WHERE user_id = ?').get(userId) : null);
  const heroPoints = (h) => ({ strength: 0, leader: 0, shield: 0, looter: 0, ...parse(h?.points) });
  const pointsSpent = (pts) => Object.values(pts).reduce((a, b) => a + b, 0);

  /** Every player has a champion at their capital (older accounts get theirs on first visit). */
  function ensureHero(userId) {
    if (getHero(userId)) return;
    const capital = q('SELECT id FROM villages WHERE user_id = ? AND is_capital = 1').get(userId);
    if (!capital) return;
    q('INSERT INTO heroes (user_id, home_id) VALUES (?, ?)').run(userId, capital.id);
    addUnits(capital.id, capital.id, { hero: 1 });
  }

  function heroGainXp(userId, xp, t) {
    const h = getHero(userId);
    if (!h || !(xp > 0)) return;
    xp *= 1 + gearOf(userId).amulet / 100;
    const before = heroLevel(h.xp);
    const after = heroLevel(h.xp + xp);
    q('UPDATE heroes SET xp = xp + ? WHERE user_id = ?').run(xp, userId);
    if (after > before) {
      report(userId, t, 'hero', `Din kämpe nådde nivå ${after}`, { level: after, gained: after - before });
    }
  }

  function heroFell(userId, t, where) {
    const h = getHero(userId);
    if (!h || !h.alive) return;
    q('UPDATE heroes SET alive = 0 WHERE user_id = ?').run(userId);
    // Any champion left standing in a stack (e.g. a partial loss rounded away) is gone too.
    q("DELETE FROM units WHERE home_id = ? AND type = 'hero'").run(h.home_id);
    report(userId, t, 'hero', 'Din kämpe har fallit', { fell: true, where: where?.id ? villageRef(where) : where, level: heroLevel(h.xp) });
  }

  // --- Adventures and equipment ---------------------------------------------------------------

  const adventureRisk = (pts, difficulty) => Math.max(0.01, ADVENTURE.levels[difficulty].risk - pts.strength * ADVENTURE.riskPerStrength);

  function itemsOf(userId) {
    return q('SELECT * FROM hero_items WHERE user_id = ? ORDER BY equipped DESC, slot, tier DESC').all(userId).map((i) => ({
      id: i.id, slot: i.slot, slotName: ITEM_SLOTS[i.slot].name, tier: i.tier, name: ITEM_SLOTS[i.slot].tiers[i.tier - 1],
      effect: ITEM_SLOTS[i.slot].effect(itemValue(i.slot, i.tier)), equipped: !!i.equipped,
    }));
  }

  /** What the equipped items add: weapon/armor in points, banner and amulet in percent. */
  function gearOf(userId) {
    const out = { weapon: 0, armor: 0, banner: 0, amulet: 0 };
    if (!userId) return out;
    for (const i of q('SELECT slot, tier FROM hero_items WHERE user_id = ? AND equipped = 1').all(userId)) out[i.slot] = itemValue(i.slot, i.tier);
    return out;
  }

  /** Keep a few adventures open: a new one now and then, old ones fade away. */
  function refreshAdventures(userId, t) {
    const h = getHero(userId);
    if (!h) return;
    q('DELETE FROM hero_adventures WHERE user_id = ? AND expires_at <= ?').run(userId, t);
    const every = Math.round((ADVENTURE.everyHours * 3600_000) / speed);
    let next = h.next_adventure_at || t;
    let open = q('SELECT COUNT(*) AS n FROM hero_adventures WHERE user_id = ?').get(userId).n;
    const home = getVillage(h.home_id);
    while (next <= t && home) {
      if (open < ADVENTURE.max) {
        const spot = adventureSpot(home);
        if (spot) {
          const r = random();
          const difficulty = r < 0.45 ? 1 : r < 0.8 ? 2 : 3;
          const name = ADVENTURE_SITES[Math.floor(random() * ADVENTURE_SITES.length)];
          q('INSERT INTO hero_adventures (user_id, name, x, y, difficulty, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(userId, name, spot.x, spot.y, difficulty, next + Math.round((ADVENTURE.lastsHours * 3600_000) / speed));
          open++;
        }
      }
      next += every;
      if (next < t - every * ADVENTURE.max) next = t - every * (ADVENTURE.max - 1); // do not catch up forever after a long absence
    }
    q('UPDATE heroes SET next_adventure_at = ? WHERE user_id = ?').run(next, userId);
  }

  function adventureSpot(home) {
    for (let i = 0; i < 40; i++) {
      const a = random() * Math.PI * 2;
      const d = ADVENTURE.minDistance + random() * (ADVENTURE.maxDistance - ADVENTURE.minDistance);
      const x = Math.round(home.x + Math.cos(a) * d), y = Math.round(home.y + Math.sin(a) * d);
      if (tileFree(x, y)) return { x, y };
    }
    // Crowded around home: take the first free tile in the allowed ring.
    for (let d = ADVENTURE.minDistance; d <= ADVENTURE.maxDistance; d++) {
      for (let dx = -d; dx <= d; dx++) {
        for (const dy of [-d, d]) {
          if (tileFree(home.x + dx, home.y + dy)) return { x: home.x + dx, y: home.y + dy };
          if (tileFree(home.x + dy, home.y + dx)) return { x: home.x + dy, y: home.y + dx };
        }
      }
    }
    return null;
  }

  const startAdventure = command((userId, adventureId) => {
    const h = getHero(userId);
    if (!h || !h.alive) throw new GameError('Kämpen kan inte ge sig av nu.');
    const adv = q('SELECT * FROM hero_adventures WHERE id = ? AND user_id = ?').get(Number(adventureId), userId);
    if (!adv) throw new GameError('Äventyret finns inte längre.', 404);
    if (!q("SELECT 1 FROM units WHERE village_id = ? AND home_id = ? AND type = 'hero'").get(h.home_id, h.home_id)) {
      throw new GameError('Kämpen måste vara hemma i huvudgården för att ge sig ut på äventyr.');
    }
    const home = getVillage(h.home_id);
    const t = clock();
    setStack(home.id, home.id, 'hero', 0);
    const ms = scaled(travelTime(distance(home, adv), UNITS.hero.speed * (CLANS[getUser(userId).clan].speed ?? 1)));
    q(`INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at, to_x, to_y, info)
       VALUES ('adventure', ?, 0, ?, '{"hero":1}', '{}', ?, ?, ?, ?, ?)`)
      .run(home.id, home.id, t, t + ms, adv.x, adv.y, JSON.stringify({ difficulty: adv.difficulty, name: adv.name }));
    q('DELETE FROM hero_adventures WHERE id = ?').run(adv.id);
    return { arrivesAt: t + ms };
  });

  function arriveAdventure(m, t) {
    const home = getVillage(m.home_id);
    if (!home?.user_id) return;
    const userId = home.user_id;
    const h = getHero(userId);
    const info = parse(m.info);
    const difficulty = ADVENTURE.levels[info.difficulty] ? info.difficulty : 1;
    const place = { name: info.name ?? 'Okänd plats', x: m.to_x, y: m.to_y };
    const pts = heroPoints(h);
    if (random() < adventureRisk(pts, difficulty)) {
      heroFell(userId, t, place);
      return;
    }
    const level = heroLevel(h.xp);
    const xp = Math.round(ADVENTURE.levels[difficulty].xp * (1 + level * 0.1));
    heroGainXp(userId, xp, t);
    const each = Math.round(60 * difficulty * (level + 2));
    const loot = Object.fromEntries(RESOURCES.map((r) => [r, Math.round(each * (0.5 + random()))]));
    let item = null;
    if (random() < ADVENTURE.itemChance[difficulty]) {
      const slots = Object.keys(ITEM_SLOTS);
      const slot = slots[Math.floor(random() * slots.length)];
      const tier = Math.max(1, Math.min(3, difficulty - (random() < 0.3 ? 1 : 0)));
      q('INSERT INTO hero_items (user_id, slot, tier, found_at) VALUES (?, ?, ?, ?)').run(userId, slot, tier, t);
      item = { slot, tier, name: ITEM_SLOTS[slot].tiers[tier - 1], effect: ITEM_SLOTS[slot].effect(itemValue(slot, tier)) };
    }
    // Home again with the loot: from open land, like settlers turning back.
    const back = t + (t - m.started_at);
    q("INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at, to_x, to_y, info) VALUES ('return', 0, ?, ?, '{\"hero\":1}', ?, ?, ?, ?, ?, ?)")
      .run(home.id, home.id, JSON.stringify(loot), t, back, m.to_x, m.to_y, JSON.stringify({ name: place.name }));
    report(userId, t, 'adventure', `Äventyr: ${place.name}`, { place, difficulty, level: ADVENTURE.levels[difficulty].name, xp, loot, item });
  }

  const equipItem = command((userId, itemId, on = true) => {
    const item = q('SELECT * FROM hero_items WHERE id = ? AND user_id = ?').get(Number(itemId), userId);
    if (!item) throw new GameError('Föremålet hittades inte.', 404);
    if (on) q('UPDATE hero_items SET equipped = 0 WHERE user_id = ? AND slot = ?').run(userId, item.slot);
    q('UPDATE hero_items SET equipped = ? WHERE id = ?').run(on ? 1 : 0, item.id);
    return { ok: true };
  });

  const dropItem = command((userId, itemId) => {
    const r = q('DELETE FROM hero_items WHERE id = ? AND user_id = ?').run(Number(itemId), userId);
    if (!r.changes) throw new GameError('Föremålet hittades inte.', 404);
    return { ok: true };
  });

  function heroView(userId) {
    return tx(() => {
      processDue(clock());
      ensureHero(userId);
      refreshAdventures(userId, clock());
      const h = getHero(userId);
      if (!h) throw new GameError('Du har ingen kämpe.', 404);
      const ref = refCache();
      const pts = heroPoints(h);
      const level = heroLevel(h.xp);
      const at = q("SELECT village_id FROM units WHERE home_id = ? AND type = 'hero'").get(h.home_id);
      const moving = at ? null : q("SELECT * FROM movements WHERE home_id = ? AND units LIKE '%\"hero\"%'").get(h.home_id);
      const reviving = q("SELECT * FROM train_queue WHERE village_id = ? AND type = 'hero'").get(h.home_id);
      const rev = heroRevival(level);
      const gear = gearOf(userId);
      return {
        name: UNITS.hero.name, level, maxLevel: HERO.maxLevel, xp: Math.floor(h.xp),
        levelXp: heroXpFor(level), nextXp: level < HERO.maxLevel ? heroXpFor(level + 1) : null,
        points: pts, free: level - pointsSpent(pts), skills: HERO.skills,
        atk: UNITS.hero.atk + pts.strength * HERO.strengthPerPoint + gear.weapon,
        def: UNITS.hero.def + pts.strength * HERO.strengthPerPoint + gear.armor,
        gear, items: itemsOf(userId), slots: Object.fromEntries(Object.entries(ITEM_SLOTS).map(([k, sl]) => [k, sl.name])),
        adventures: q('SELECT id, name, x, y, difficulty, expires_at AS expiresAt FROM hero_adventures WHERE user_id = ? ORDER BY expires_at').all(userId)
          .map((a) => ({ ...a, level: ADVENTURE.levels[a.difficulty].name, risk: adventureRisk(pts, a.difficulty), distance: Math.round(distance(getVillage(h.home_id), a) * 10) / 10 })),
        atHome: !!at && at.village_id === h.home_id,
        speed: UNITS.hero.speed, alive: !!h.alive, home: ref(h.home_id),
        where: at ? ref(at.village_id) : null,
        moving: moving ? movementView(moving, h.home_id, userId, ref) : null,
        reviving: reviving ? { endsAt: reviving.next_at } : null,
        revive: { cost: rev.cost, time: scaled(rev.time) },
      };
    });
  }

  const heroSkill = command((userId, skill) => {
    if (!has(HERO.skills, skill)) throw new GameError('Okänd färdighet.');
    const h = getHero(userId);
    if (!h) throw new GameError('Du har ingen kämpe.', 404);
    const pts = heroPoints(h);
    if (heroLevel(h.xp) - pointsSpent(pts) < 1) throw new GameError('Kämpen har inga poäng att fördela.');
    if (pts[skill] >= HERO.skills[skill].max) throw new GameError(`${HERO.skills[skill].name} är redan på högsta nivå.`);
    pts[skill] += 1;
    q('UPDATE heroes SET points = ? WHERE user_id = ?').run(JSON.stringify(pts), userId);
    return { points: pts };
  });

  const reviveHero = command((userId) => {
    const h = getHero(userId);
    if (!h) throw new GameError('Du har ingen kämpe.', 404);
    if (h.alive) throw new GameError('Kämpen lever.');
    if (q("SELECT 1 FROM train_queue WHERE village_id = ? AND type = 'hero'").get(h.home_id)) throw new GameError('Kämpen håller redan på att väckas.');
    const t = clock();
    const v = settle(ownVillage(userId, h.home_id).id, t);
    const rev = heroRevival(heroLevel(h.xp));
    spend(v, rev.cost);
    const each = scaled(rev.time);
    q("INSERT INTO train_queue (village_id, building, type, remaining, each_ms, next_at) VALUES (?, 'hall', 'hero', 1, ?, ?)").run(h.home_id, each, t + each);
    return { endsAt: t + each };
  });

  // --- Overview of all villages ---------------------------------------------------------------

  function overview(userId) {
    return tx(() => {
      processDue(clock());
      const t = clock();
      const ref = refCache();
      const villages = q('SELECT id FROM villages WHERE user_id = ? AND is_stone = 0 ORDER BY is_capital DESC, id').all(userId).map(({ id }) => {
        const v = settle(id, t);
        const levels = levelsOf(id);
        const r = rates(v, levels);
        const eat = upkeepOf(id) * speed;
        const hostile = q(`SELECT m.arrives_at FROM movements m JOIN villages h ON h.id = m.home_id
                           WHERE m.to_id = ? AND m.kind IN ('attack', 'raid', 'scout') AND COALESCE(h.user_id, 0) != ? ORDER BY m.arrives_at`).all(id, userId);
        return {
          id, name: v.name, x: v.x, y: v.y, capital: !!v.is_capital, loyalty: Math.floor(v.loyalty),
          resources: Object.fromEntries(RESOURCES.map((res) => [res, Math.floor(v[res])])),
          capacity: storageCapacity(levels.storehouse),
          rates: { ...r, food: r.food - eat },
          build: q('SELECT type, level, ends_at FROM build_queue WHERE village_id = ? ORDER BY ends_at').all(id)
            .map((j) => ({ name: BUILDINGS[j.type].name, level: j.level, endsAt: j.ends_at })),
          training: q('SELECT type, remaining, next_at, each_ms FROM train_queue WHERE village_id = ? ORDER BY next_at').all(id)
            .map((j) => ({ type: j.type, name: UNITS[j.type].name, remaining: j.remaining, endsAt: j.next_at + (j.remaining - 1) * j.each_ms })),
          units: homeUnits(id),
          incoming: { count: hostile.length, first: hostile[0]?.arrives_at ?? null },
          merchants: merchantsOf(id),
        };
      });
      const stones = q('SELECT id FROM villages WHERE user_id = ? AND is_stone = 1 ORDER BY id').all(userId).map(({ id }) => ({
        ...ref(id),
        defenders: unitsMap(q('SELECT type, count FROM units WHERE village_id = ?').all(id)),
        incoming: q("SELECT COUNT(*) AS n FROM movements WHERE to_id = ? AND kind IN ('attack', 'raid', 'scout')").get(id).n,
      }));
      return { now: t, villages, stones };
    });
  }

  /** The race for glory: the stones, who holds them, and the standings. */
  function gloryView() {
    processDue(clock());
    const s = seasonState();
    const stones = q(`SELECT v.id, v.name, v.x, v.y, v.stone_big, v.user_id, u.name AS owner,
                        (SELECT tag FROM alliances a WHERE a.id = u.alliance_id) AS tag
                      FROM villages v LEFT JOIN users u ON u.id = v.user_id WHERE v.is_stone = 1 ORDER BY v.stone_big DESC, v.id`).all()
      .map((v) => ({ id: v.id, name: v.name, x: v.x, y: v.y, big: !!v.stone_big, glory: stoneRate(v), owner: v.owner, alliance: v.tag }));
    // Glory still to be counted since the last event, so the standings are current.
    const pending = (row, kind) => {
      if (!s.risen || s.winner || s.gloryAt == null) return 0;
      const hours = (clock() - s.gloryAt) / 3600_000;
      const held = kind === 'alliance'
        ? q('SELECT v.stone_big FROM villages v JOIN users u ON u.id = v.user_id WHERE v.is_stone = 1 AND u.alliance_id = ?').all(row.id)
        : q('SELECT v.stone_big FROM villages v JOIN users u ON u.id = v.user_id WHERE v.is_stone = 1 AND u.id = ? AND u.alliance_id IS NULL').all(row.id);
      return held.reduce((sum, h) => sum + stoneRate(h) * speed * hours, 0);
    };
    const holders = (kind) => (kind === 'alliance'
      ? q('SELECT id, name, tag, glory FROM alliances WHERE glory > 0 OR id IN (SELECT u.alliance_id FROM villages v JOIN users u ON u.id = v.user_id WHERE v.is_stone = 1) ORDER BY glory DESC LIMIT 20').all()
      : q('SELECT id, name, glory FROM users WHERE alliance_id IS NULL AND (glory > 0 OR id IN (SELECT user_id FROM villages WHERE is_stone = 1 AND user_id IS NOT NULL)) ORDER BY glory DESC LIMIT 20').all());
    const standings = [
      ...holders('alliance').map((a) => ({ kind: 'alliance', name: a.name, tag: a.tag, glory: a.glory + pending(a, 'alliance') })),
      ...holders('player').map((u) => ({ kind: 'player', name: u.name, glory: u.glory + pending(u, 'player') })),
    ].sort((a, b) => b.glory - a.glory).slice(0, 20)
      .map((r, i) => ({ rank: i + 1, ...r, glory: Math.floor(r.glory), rate: stones.filter((st) => (r.kind === 'alliance' ? st.alliance === r.tag && st.owner : st.owner === r.name && !st.alliance)).reduce((x, st) => x + st.glory * speed, 0) }));
    return {
      season: metaGet('season') ?? 1, goal: gloryGoal, speed, riseAt: s.riseAt, risen: s.risen, winner: s.winner, resetAt: resetAt(s),
      stones, standings, guards: STONE.guards, hallOfFame: hallOfFame(),
    };
  }

  function allianceRanking() {
    return q('SELECT id, name, tag FROM alliances').all()
      .map((a) => {
        const ids = q('SELECT id FROM users WHERE alliance_id = ?').all(a.id).map((r) => r.id);
        return { ...a, members: ids.length, renown: ids.reduce((s, id) => s + renownOfUser(id), 0) };
      })
      .sort((x, y) => y.renown - x.renown)
      .slice(0, 100)
      .map((a, i) => ({ rank: i + 1, ...a }));
  }

  return {
    sendMessage, messages, readMessage, deleteMessage,
    createAlliance, inviteToAlliance, answerInvite, leaveAlliance, kickMember, setAllianceDescription, allianceView, allianceRanking,
    db, speed, mapRadius, tx, processDue, ensureWorld, createPlayer, settle, cleanup,
    build, cancelBuild, train, sendTroops, sendResources, returnTroops, renameVillage,
    villageState, me, map, ranking, reports, readReport, deleteReport, gloryView, hallOfFame,
    heroView, heroSkill, reviveHero, overview, startAdventure, equipItem, dropItem,
    proposePact, answerPact, declareWar, endRelation, allianceReports, readAllianceReport,
    forumThreads, forumThread, createThread, replyThread, deleteThread,
    // Exposed for tests.
    _internal: { getVillage, levelsOf, homeUnits, upkeepOf, slotsOf, getHero },
  };
}
