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

export function createGame({ db, speed = 1, mapRadius = 40, protectionHours = 72, clock = () => Date.now() }) {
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
    if (!v.user_id && v.npc_level > 0) regenerateCamp(v, hours);
    return getVillage(vid);
  }

  /** Food ran out: troops desert, the hungriest first, until the village can feed the rest. */
  function starve(v, foodPerHour, t) {
    let excess = upkeepOf(v.id) - foodPerHour;
    if (excess <= 0) return;
    const stacks = q('SELECT * FROM units WHERE home_id = ?').all(v.id)
      .sort((a, b) => UNITS[b.type].upkeep - UNITS[a.type].upkeep);
    const lost = {};
    for (const s of stacks) {
      if (excess <= 0) break;
      const each = UNITS[s.type].upkeep;
      const n = Math.min(s.count, Math.ceil(excess / each));
      setStack(s.village_id, s.home_id, s.type, s.count - n);
      lost[s.type] = (lost[s.type] ?? 0) + n;
      excess -= n * each;
    }
    if (Object.keys(lost).length) {
      report(v.user_id, t, 'starvation', `Svält i ${v.name}`, { village: villageRef(v), lost });
    }
  }

  function regenerateCamp(v, hours) {
    const base = CAMP.units(v.npc_level);
    const have = homeUnits(v.id);
    const add = {};
    for (const [t, n] of Object.entries(base)) {
      const missing = n - (have[t] ?? 0);
      if (missing > 0) add[t] = Math.min(missing, Math.floor(n * 0.2 * hours * speed));
    }
    addUnits(v.id, v.id, add);
  }

  function spend(v, cost) {
    for (const r of RESOURCES) {
      if (v[r] + 1e-9 < cost[r]) throw new GameError('Det finns inte tillräckligt med råvaror.');
    }
    q('UPDATE villages SET wood = wood - ?, stone = stone - ?, iron = iron - ?, food = food - ? WHERE id = ?')
      .run(cost.wood, cost.stone, cost.iron, cost.food, v.id);
  }

  function deposit(vid, cargo) {
    const v = getVillage(vid);
    const cap = storageCapacity(levelsOf(vid).storehouse);
    const next = {};
    for (const r of RESOURCES) next[r] = Math.max(v[r], Math.min(cap, v[r] + (cargo[r] ?? 0)));
    q('UPDATE villages SET wood = ?, stone = ?, iron = ?, food = ? WHERE id = ?').run(next.wood, next.stone, next.iron, next.food, vid);
  }

  // --- Reports --------------------------------------------------------------------------------

  function villageRef(v) {
    if (!v) return null;
    const owner = v.user_id ? getUser(v.user_id) : null;
    return {
      id: v.id, name: v.name, x: v.x, y: v.y, owner: owner?.name ?? null, clan: owner?.clan ?? null,
      alliance: owner?.alliance_id ? q('SELECT tag FROM alliances WHERE id = ?').get(owner.alliance_id)?.tag ?? null : null,
    };
  }

  function report(userId, t, kind, title, body) {
    if (!userId) return;
    q('INSERT INTO reports (user_id, created_at, kind, title, body) VALUES (?, ?, ?, ?, ?)')
      .run(userId, t, kind, title, JSON.stringify(body));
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

  function processDue(now = clock()) {
    return tx(() => {
      let handled = 0;
      for (let ev = nextEvent(now); ev; ev = nextEvent(now)) {
        if (ev.kind === 'build') finishBuilding(ev.id);
        else if (ev.kind === 'train') finishTraining(ev.id, now);
        else arrive(ev.id);
        if (++handled > 100_000) throw new Error('event loop did not converge');
      }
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
    const n = Math.min(job.remaining, Math.floor((now - job.next_at) / job.each_ms) + 1);
    settle(job.village_id, job.next_at);
    addUnits(job.village_id, job.village_id, { [job.type]: n });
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

    if (m.kind === 'trade_return') return;
    if (m.kind === 'settle') return arriveSettle(m, units, t);

    if (!target) {
      // The target is gone; whatever was sent turns around.
      if (m.kind === 'return') return;
      return sendBack(m, units, cargo, t);
    }

    if (m.kind === 'return') {
      settle(target.id, t);
      addUnits(target.id, target.id, units);
      deposit(target.id, cargo);
      return;
    }
    if (m.kind === 'trade') return arriveTrade(m, target, units, cargo, t);
    if (m.kind === 'reinforce') return arriveReinforce(m, target, units, t);
    if (m.kind === 'scout') return arriveScout(m, target, units, t);
    return arriveBattle(m, target, units, t);
  }

  function sendBack(m, units, cargo, t) {
    const home = getVillage(m.home_id);
    const origin = getVillage(m.from_id) ?? home;
    if (!home) return;
    const kind = m.kind === 'trade' ? 'trade_return' : 'return';
    const back = t + (t - m.started_at);
    q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(kind, m.to_id, origin.id, home.id, JSON.stringify(units), JSON.stringify(kind === 'return' ? cargo : {}), t, back);
    if (kind === 'trade_return') deposit(home.id, cargo);
  }

  function returnArmy(fromId, home, units, cargo, t) {
    const alive = Object.fromEntries(Object.entries(units).filter(([, n]) => n > 0));
    if (!Object.keys(alive).length) return null;
    const from = getVillage(fromId);
    const clan = clanOfVillage(home);
    const ms = scaled(travelTime(distance(from, home), armySpeed(alive, clan)));
    q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('return', fromId, home.id, home.id, JSON.stringify(alive), JSON.stringify(cargo), t, t + ms);
    return t + ms;
  }

  function arriveTrade(m, target, units, cargo, t) {
    settle(target.id, t);
    deposit(target.id, cargo);
    const from = getVillage(m.from_id);
    if (from) {
      q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run('trade_return', target.id, from.id, from.id, JSON.stringify(units), '{}', t, t + (m.arrives_at - m.started_at));
      if (from.user_id !== target.user_id) {
        report(target.user_id, t, 'trade', `Råvaror från ${from.name}`, { from: villageRef(from), to: villageRef(target), cargo });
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
    const defScouts = q("SELECT COALESCE(SUM(count), 0) AS n FROM units WHERE village_id = ? AND type = 'scout'").get(target.id).n;
    const lossFrac = defScouts === 0 ? 0 : Math.min(1, defScouts / sent);
    const { survivors, lost } = applyLosses({ scout: sent }, lossFrac);
    const body = { attacker: villageRef(home), defender: villageRef(target), sent: { scout: sent }, lost };
    if (survivors.scout > 0) {
      const v = getVillage(target.id);
      body.intel = {
        resources: Object.fromEntries(RESOURCES.map((r) => [r, Math.floor(v[r])])),
        troops: unitsMap(q('SELECT type, count FROM units WHERE village_id = ?').all(target.id)),
        buildings: levelsOf(target.id),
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

    const stacks = q('SELECT * FROM units WHERE village_id = ?').all(target.id);
    const homes = new Map();
    for (const s of stacks) {
      if (!homes.has(s.home_id)) {
        homes.set(s.home_id, s.home_id === target.id ? defenderClan : clanOfVillage(getVillage(s.home_id)));
        if (s.home_id !== target.id) settle(s.home_id, t);
      }
    }

    const result = battle({
      attackers: Object.entries(units).map(([type, count]) => ({ type, count, clan: attackerClan })),
      defenders: stacks.map((s) => ({ type: s.type, count: s.count, clan: homes.get(s.home_id) })),
      wallLevel: levels.wall,
      defenderClan,
      mode: m.kind,
    });

    const att = applyLosses(units, result.attackerLoss);
    const defBefore = unitsMap(stacks);
    for (const s of stacks) {
      const dead = result.defenderLoss >= 1 ? s.count : Math.min(s.count, Math.round(s.count * result.defenderLoss));
      setStack(s.village_id, s.home_id, s.type, s.count - dead);
    }
    const defAfter = unitsMap(q('SELECT type, count FROM units WHERE village_id = ?').all(target.id));
    const defLost = Object.fromEntries(UNIT_ORDER.map((u) => [u, defBefore[u] - defAfter[u]]));

    let loot = Object.fromEntries(RESOURCES.map((r) => [r, 0]));
    if (result.attackerWins) {
      const v = getVillage(target.id);
      const hidden = hiddenByCellar(levels.cellar);
      const available = Object.fromEntries(RESOURCES.map((r) => [r, Math.max(0, v[r] - hidden)]));
      loot = plunder(available, carryCapacity(att.survivors, attackerClan));
      q('UPDATE villages SET wood = wood - ?, stone = stone - ?, iron = iron - ?, food = food - ? WHERE id = ?')
        .run(loot.wood, loot.stone, loot.iron, loot.food, target.id);
    }
    const conquest = m.kind === 'attack' && result.attackerWins && att.survivors.jarl > 0
      ? tryConquest(target, home, att.survivors, t)
      : null;
    if (conquest?.taken) att.survivors.jarl -= 1; // one jarl stays behind to rule the village
    returnArmy(target.id, home, att.survivors, loot, t);

    const body = {
      conquest,
      mode: m.kind,
      attacker: { village: villageRef(home), units, lost: att.lost },
      defender: { village: villageRef(target), units: defBefore, lost: defLost, wall: levels.wall },
      attack: result.attack,
      defense: result.defense,
      attackerWins: result.attackerWins,
      loot,
    };
    const verb = m.kind === 'raid' ? 'plundrar' : 'anfaller';
    const won = conquest?.taken ? ' – byn erövrad!' : result.attackerWins ? ' – seger' : ' – nederlag';
    report(home.user_id, t, 'battle', `${home.name} ${verb} ${target.name}${won}`, body);
    const fell = conquest?.taken ? ` – ${target.name} är förlorad` : result.attackerWins ? ' – byn föll' : ' – anfallet slogs tillbaka';
    report(target.user_id, t, 'battle', `${home.name} ${verb} ${target.name}${fell}`, body);
    for (const homeId of homes.keys()) {
      if (homeId === target.id) continue;
      const h = getVillage(homeId);
      if (h?.user_id && h.user_id !== target.user_id && h.user_id !== home.user_id) {
        report(h.user_id, t, 'battle', `Din förstärkning i ${target.name} stred`, body);
      }
    }
  }

  // --- Expansion ------------------------------------------------------------------------------

  /** How many villages a player may have, and how many they have or are about to found. */
  function slotsOf(userId) {
    const villages = q('SELECT id FROM villages WHERE user_id = ?').all(userId);
    const allowed = 1 + villages.reduce((s, v) => s + expansionSlots(levelsOf(v.id).thing), 0);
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
      q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run('return', home.id, home.id, home.id, JSON.stringify(units), '{}', t, back);
      report(user.id, t, 'settle', `Nybyggarna vände vid (${m.to_x}|${m.to_y})`, {
        from: villageRef(home), to: where, founded: false,
        reason: tileFree(m.to_x, m.to_y) ? 'Du har ingen ledig plats för en ny by.' : 'Någon annan hann före.',
      });
      return;
    }
    const n = villageCountName(user);
    const vid = createVillageFor(user, n, { x: m.to_x, y: m.to_y }, t);
    report(user.id, t, 'settle', `Ny by grundad: ${n}`, { from: villageRef(home), to: villageRef(getVillage(vid)), founded: true });
  }

  function villageCountName(user) {
    const n = q('SELECT COUNT(*) AS n FROM villages WHERE user_id = ?').get(user.id).n;
    return `${user.name}s ${['', 'andra', 'tredje', 'fjärde', 'femte', 'sjätte', 'sjunde', 'åttonde', 'nionde', 'tionde'][n] ?? `${n + 1}:e`} by`;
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
    if (slots.used + slots.pending >= slots.allowed) {
      return { taken: false, loyalty: 0, before: Math.round(before), reason: 'Lojaliteten är noll, men du har ingen ledig plats för en ny by. Bygg ut Tingshuset.' };
    }
    // Troops that belonged to the village die with it; guests go home.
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
    const name = target.user_id ? target.name : `${attacker.name}s läger`;
    q('UPDATE villages SET user_id = ?, name = ?, npc_level = 0, loyalty = ?, is_capital = 0 WHERE id = ?')
      .run(attacker.id, name, LOYALTY_AFTER_CONQUEST, target.id);
    return { taken: true, loyalty: LOYALTY_AFTER_CONQUEST, before: Math.round(before) };
  }

  // --- World setup ----------------------------------------------------------------------------

  function ensureWorld() {
    return tx(() => {
      if (q("SELECT value FROM meta WHERE key = 'world'").get()) return false;
      const t = clock();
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
      return true;
    });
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
    if (!CLANS[clan]) throw new GameError('Välj en klan.');
    return tx(() => {
      if (q('SELECT 1 FROM users WHERE name = ?').get(name)) throw new GameError('Namnet är upptaget.', 409);
      const t = clock();
      const until = t + Math.round((protectionHours * 3600_000) / speed);
      const id = Number(q('INSERT INTO users (name, pass, clan, created_at, protected_until) VALUES (?, ?, ?, ?, ?)')
        .run(name, passHash, clan, t, until).lastInsertRowid);
      const user = getUser(id);
      const vid = createVillageFor(user, `${name}s gård`, null, t, true);
      return { userId: id, villageId: vid };
    });
  }

  // --- Commands -------------------------------------------------------------------------------

  function ownVillage(userId, vid) {
    const v = getVillage(vid);
    if (!v || v.user_id !== userId) throw new GameError('Byn hittades inte.', 404);
    return v;
  }

  function command(fn) {
    return (...args) => tx(() => {
      processDue(clock());
      return fn(...args);
    });
  }

  const build = command((userId, vid, type) => {
    const b = BUILDINGS[type];
    if (!b) throw new GameError('Okänd byggnad.');
    ownVillage(userId, vid);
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
    const ends = start + scaled(buildTime(type, level, levels.hall));
    q('INSERT INTO build_queue (village_id, type, level, starts_at, ends_at) VALUES (?, ?, ?, ?, ?)').run(vid, type, level, start, ends);
    return { endsAt: ends };
  });

  const cancelBuild = command((userId, vid, jobId) => {
    ownVillage(userId, vid);
    const queue = q('SELECT * FROM build_queue WHERE village_id = ? ORDER BY ends_at').all(vid);
    const last = queue[queue.length - 1];
    if (!last || last.id !== jobId) throw new GameError('Bara det sista bygget i kön kan avbrytas.');
    settle(vid, clock());
    deposit(vid, buildCost(last.type, last.level));
    q('DELETE FROM build_queue WHERE id = ?').run(jobId);
    return { ok: true };
  });

  const train = command((userId, vid, type, count) => {
    const u = UNITS[type];
    if (!u) throw new GameError('Okänd trupp.');
    count = Math.floor(Number(count));
    if (!(count >= 1 && count <= 100_000)) throw new GameError('Ange ett antal.');
    ownVillage(userId, vid);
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
    return { endsAt: first + (count - 1) * each };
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
    for (const [t, n] of Object.entries(units ?? {})) {
      if (!UNITS[t]) continue;
      const c = Math.floor(Number(n));
      if (c > 0) out[t] = c;
    }
    return out;
  }

  const sendTroops = command((userId, vid, { x, y, kind, units }) => {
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
    if (HOSTILE.has(kind)) {
      if (target.user_id === userId) throw new GameError('Du kan inte anfalla din egen by.');
      if (target.user_id) {
        const defender = getUser(target.user_id);
        const me = getUser(userId);
        if (me.alliance_id && me.alliance_id === defender.alliance_id) throw new GameError(`${defender.name} är med i ditt fölag.`);
        if (defender.protected_until > t) throw new GameError(`${defender.name} står under fridslöfte till ${new Date(defender.protected_until).toLocaleString('sv-SE')}.`);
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
    const ms = scaled(travelTime(distance(home, target), armySpeed(send, clan)));
    q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(kind, vid, target.id, vid, JSON.stringify(send), '{}', t, t + ms);
    return { arrivesAt: t + ms };
  });

  function sendSettlers(userId, home, x, y, send) {
    if (Object.keys(send).some((t) => t !== 'settler') || send.settler !== SETTLERS_NEEDED) {
      throw new GameError(`Skicka exakt ${SETTLERS_NEEDED} nybyggare, och inga andra trupper.`);
    }
    if (!tileFree(x, y)) throw new GameError(`Rutan (${x}|${y}) går inte att bebygga.`);
    if (slotsOf(userId).free < 1) throw new GameError('Du har ingen ledig plats för en ny by. Var femte nivå på Tingshuset ger en plats.');
    const t = clock();
    settle(home.id, t);
    const have = homeUnits(home.id);
    if (have.settler < SETTLERS_NEEDED) throw new GameError(`Du har bara ${have.settler} nybyggare hemma.`);
    setStack(home.id, home.id, 'settler', have.settler - SETTLERS_NEEDED);
    const ms = scaled(travelTime(distance(home, { x, y }), armySpeed(send, getUser(userId).clan)));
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

  const sendResources = command((userId, vid, { x, y, resources }) => {
    const from = ownVillage(userId, vid);
    const target = targetAt(x, y);
    if (target.id === from.id) throw new GameError('Välj en annan by.');
    if (!target.user_id) throw new GameError('Rövarläger tar inte emot köpmän.');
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
    const ms = scaled(travelTime(distance(from, target), MERCHANT_SPEED * (CLANS[clan].speed ?? 1)));
    q('INSERT INTO movements (kind, from_id, to_id, home_id, units, cargo, started_at, arrives_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('trade', vid, target.id, vid, JSON.stringify({ merchants: needed }), JSON.stringify(cargo), t, t + ms);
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
    ownVillage(userId, vid);
    name = String(name ?? '').trim().replace(/\s+/g, ' ');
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
      return `${Math.round(production(level) * f)} per timme`;
    }
    switch (type) {
      case 'hall': return `Byggtid −${Math.round((1 - 1 / (1 + 0.07 * Math.max(0, level - 1))) * 100)} %`;
      case 'storehouse': return `Rymmer ${storageCapacity(level)} av varje`;
      case 'cellar': return `Gömmer ${hiddenByCellar(level)} av varje`;
      case 'wall': {
        const w = wallBonus(level, clan);
        return `+${Math.round((w.multiplier - 1) * 100)} % försvar, +${w.flat} grundförsvar`;
      }
      case 'yard':
      case 'stable': return level > 0 ? `Träningstid −${Math.round((1 - 0.93 ** Math.max(0, level - 1)) * 100)} %` : 'Inte byggd';
      case 'market': return `${level} köpmän`;
      case 'smithy': return level > 0 ? 'Smider vapen' : 'Inte byggd';
      default: return '';
    }
  }

  function movementView(m, vid, userId) {
    const from = getVillage(m.from_id);
    const to = getVillage(m.to_id);
    const units = parse(m.units);
    const outgoing = m.home_id === vid && m.kind !== 'return' && m.kind !== 'trade_return';
    const homeOwner = getVillage(m.home_id)?.user_id;
    // You never see the size of someone else's army on its way to you.
    const visible = homeOwner === userId;
    return {
      id: m.id,
      kind: m.kind,
      direction: m.to_id === vid && !outgoing ? 'in' : 'out',
      from: villageRef(from),
      to: m.kind === 'settle' ? { name: 'Obebott land', x: m.to_x, y: m.to_y } : villageRef(to),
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
      const user = getUser(userId);
      const levels = levelsOf(vid);
      const r = rates(v, levels);
      const eat = upkeepOf(vid) * speed;
      const queue = q('SELECT * FROM build_queue WHERE village_id = ? ORDER BY ends_at').all(vid);
      const queued = (type) => queue.filter((j) => j.type === type).length;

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
          time: maxed ? null : scaled(buildTime(type, nextLevel, levels.hall)),
          missing: missingRequirements(b.req, levels).map((m) => ({ ...m, name: BUILDINGS[m.building].name })),
        };
      });

      const home = homeUnits(vid);
      const units = UNIT_ORDER.map((type) => {
        const u = UNITS[type];
        return {
          type, name: u.name, desc: u.desc, atk: u.atk, def: u.def, speed: u.speed, carry: u.carry, upkeep: u.upkeep,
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
        .map(([homeId, rows]) => ({ home: villageRef(getVillage(homeId)), units: unitsMap(rows) }));
      const abroad = group(q('SELECT * FROM units WHERE home_id = ? AND village_id != ?').all(vid, vid), 'village_id')
        .map(([stationId, rows]) => ({ station: villageRef(getVillage(stationId)), units: unitsMap(rows) }));

      const moves = q(`SELECT * FROM movements WHERE (home_id = ? OR to_id = ? OR from_id = ?)
                       AND kind != 'trade_return' ORDER BY arrives_at`).all(vid, vid, vid)
        .filter((m) => !(m.kind === 'return' && m.to_id !== vid))
        .map((m) => movementView(m, vid, userId));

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
    const villages = q('SELECT id, name, x, y, is_capital AS capital FROM villages WHERE user_id = ? ORDER BY is_capital DESC, id').all(userId);
    const unread = q('SELECT COUNT(*) AS n FROM reports WHERE user_id = ? AND read = 0').get(userId).n;
    const unreadMessages = q('SELECT COUNT(*) AS n FROM messages WHERE to_id = ? AND read = 0 AND recipient_deleted = 0').get(userId).n;
    const alliance = u.alliance_id ? q('SELECT id, name, tag FROM alliances WHERE id = ?').get(u.alliance_id) : null;
    const invites = q('SELECT COUNT(*) AS n FROM alliance_invites WHERE user_id = ?').get(userId).n;
    return {
      id: u.id, name: u.name, clan: u.clan, clanName: CLANS[u.clan].name,
      protectedUntil: u.protected_until, villages, unreadReports: unread, unreadMessages,
      alliance: alliance ? { ...alliance, role: u.alliance_role } : null, allianceInvites: invites,
    };
  }

  function map(cx, cy, radius) {
    radius = Math.min(12, Math.max(1, Math.trunc(radius)));
    cx = Math.trunc(cx);
    cy = Math.trunc(cy);
    const rows = q(`SELECT v.id, v.name, v.x, v.y, v.user_id, v.npc_level, u.name AS owner, u.clan, u.alliance_id,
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
          x, y, terrain: out ? 'void' : terrainAt(x, y),
          village: v ? {
            id: v.id, name: v.name, owner: v.owner, clan: v.clan, renown: v.renown, camp: v.npc_level || 0,
            userId: v.user_id, alliance: v.tag, allianceId: v.alliance_id,
          } : null,
        });
      }
    }
    return { cx, cy, radius, mapRadius, tiles };
  }

  function ranking() {
    return q(`SELECT u.name, u.clan, COUNT(DISTINCT v.id) AS villages,
                (SELECT tag FROM alliances a WHERE a.id = u.alliance_id) AS alliance,
                (SELECT COALESCE(SUM(b.level), 0) FROM buildings b JOIN villages v2 ON v2.id = b.village_id WHERE v2.user_id = u.id) AS renown
              FROM users u JOIN villages v ON v.user_id = u.id
              GROUP BY u.id ORDER BY renown DESC, u.created_at ASC LIMIT 100`).all()
      .map((r, i) => ({ rank: i + 1, ...r, clanName: CLANS[r.clan]?.name }));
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

  function cleanText(v, max, what) {
    const out = String(v ?? '').replace(/\r\n/g, '\n').trim();
    if (!out) throw new GameError(`Skriv ${what}.`);
    if (out.length > max) throw new GameError(`${what[0].toUpperCase()}${what.slice(1)} får vara högst ${max} tecken.`);
    return out;
  }

  const sendMessage = (userId, { to, subject, body, alliance }) => tx(() => {
    const me = getUser(userId);
    subject = cleanText(subject || '(inget ämne)', 100, 'ett ämne');
    body = cleanText(body, 5000, 'ett meddelande');
    let recipients;
    if (alliance) {
      if (!me.alliance_id) throw new GameError('Du är inte med i något fölag.');
      recipients = q('SELECT id FROM users WHERE alliance_id = ? AND id != ?').all(me.alliance_id, userId).map((r) => r.id);
      if (!recipients.length) throw new GameError('Det finns inga andra i fölaget än.');
      subject = `[${q('SELECT tag FROM alliances WHERE id = ?').get(me.alliance_id).tag}] ${subject}`;
    } else {
      const r = q('SELECT id FROM users WHERE name = ?').get(String(to ?? '').trim());
      if (!r) throw new GameError('Det finns ingen hövding med det namnet.');
      if (r.id === userId) throw new GameError('Du kan inte skriva till dig själv.');
      recipients = [r.id];
    }
    const t = clock();
    const recent = q('SELECT COUNT(*) AS n FROM messages WHERE from_id = ? AND created_at > ?').get(userId, t - 60_000).n;
    if (recent >= 20) throw new GameError('Du skickar för många meddelanden. Vänta en minut.', 429);
    const ins = q('INSERT INTO messages (from_id, to_id, subject, body, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const r of recipients) ins.run(userId, r, subject, body, t);
    return { sent: recipients.length };
  });

  function messages(userId, box) {
    if (box === 'out') {
      return q(`SELECT m.id, m.subject, m.created_at, 1 AS read, u.name AS other FROM messages m LEFT JOIN users u ON u.id = m.to_id
                WHERE m.from_id = ? AND m.sender_deleted = 0 ORDER BY m.created_at DESC, m.id DESC LIMIT 200`).all(userId);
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
    return { id: m.id, subject: m.subject, body: m.body, createdAt: m.created_at, from: m.from_name, to: m.to_name, incoming: m.to_id === userId };
  }

  function deleteMessage(userId, id) {
    q('UPDATE messages SET recipient_deleted = 1 WHERE id = ? AND to_id = ?').run(id, userId);
    q('UPDATE messages SET sender_deleted = 1 WHERE id = ? AND from_id = ?').run(id, userId);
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
    name = String(name ?? '').trim().replace(/\s+/g, ' ');
    tag = String(tag ?? '').trim();
    if (!/^[\p{L}\p{N} '\-]{3,30}$/u.test(name)) throw new GameError('Namnet ska vara 3–30 tecken.');
    if (!/^[\p{L}\p{N}]{2,5}$/u.test(tag)) throw new GameError('Förkortningen ska vara 2–5 bokstäver eller siffror.');
    if (q('SELECT 1 FROM alliances WHERE name = ? OR tag = ?').get(name, tag)) throw new GameError('Namnet eller förkortningen är upptagen.', 409);
    const id = Number(q('INSERT INTO alliances (name, tag, created_at) VALUES (?, ?, ?)').run(name, tag, clock()).lastInsertRowid);
    q("UPDATE users SET alliance_id = ?, alliance_role = 'leader' WHERE id = ?").run(id, userId);
    q('DELETE FROM alliance_invites WHERE user_id = ?').run(userId);
    return { id };
  });

  const inviteToAlliance = (userId, name) => tx(() => {
    const me = requireLeader(userId);
    const u = q('SELECT * FROM users WHERE name = ?').get(String(name ?? '').trim());
    if (!u) throw new GameError('Det finns ingen hövding med det namnet.');
    if (u.alliance_id === me.alliance_id) throw new GameError(`${u.name} är redan med.`);
    const members = q('SELECT COUNT(*) AS n FROM users WHERE alliance_id = ?').get(me.alliance_id).n;
    if (members >= ALLIANCE_MAX_MEMBERS) throw new GameError(`Ett fölag kan ha högst ${ALLIANCE_MAX_MEMBERS} medlemmar.`);
    q('INSERT OR IGNORE INTO alliance_invites (alliance_id, user_id, created_at) VALUES (?, ?, ?)').run(me.alliance_id, u.id, clock());
    const a = q('SELECT * FROM alliances WHERE id = ?').get(me.alliance_id);
    report(u.id, clock(), 'alliance', `Inbjudan till fölaget ${a.name} [${a.tag}]`, { alliance: { name: a.name, tag: a.tag }, by: me.name });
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
    const rest = q('SELECT id, alliance_role FROM users WHERE alliance_id = ? ORDER BY created_at').all(u.alliance_id);
    if (!rest.length) q('DELETE FROM alliances WHERE id = ?').run(u.alliance_id);
    else if (!rest.some((r) => r.alliance_role === 'leader')) q("UPDATE users SET alliance_role = 'leader' WHERE id = ?").run(rest[0].id);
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
    report(m.id, clock(), 'alliance', 'Du har lämnat fölaget', { by: me.name });
    return { ok: true };
  });

  const setAllianceDescription = (userId, text) => tx(() => {
    const me = requireLeader(userId);
    const d = String(text ?? '').trim();
    if (d.length > 2000) throw new GameError('Beskrivningen får vara högst 2000 tecken.');
    q('UPDATE alliances SET description = ? WHERE id = ?').run(d, me.alliance_id);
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
        villages: q('SELECT name, x, y FROM villages WHERE user_id = ? ORDER BY is_capital DESC, id').all(m.id),
      }));
    const pending = q('SELECT u.name FROM alliance_invites i JOIN users u ON u.id = i.user_id WHERE i.alliance_id = ?').all(a.id).map((r) => r.name);
    return {
      alliance: { id: a.id, name: a.name, tag: a.tag, description: a.description, members, pending, role: u.alliance_role },
      invites,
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
    db, speed, mapRadius, tx, processDue, ensureWorld, createPlayer, settle,
    build, cancelBuild, train, sendTroops, sendResources, returnTroops, renameVillage,
    villageState, me, map, ranking, reports, readReport, deleteReport,
    // Exposed for tests.
    _internal: { getVillage, levelsOf, homeUnits, upkeepOf, slotsOf },
  };
}
