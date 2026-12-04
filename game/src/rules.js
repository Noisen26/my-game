// All game data and formulas. Pure functions only: no database, no clock.
// Every duration here is in milliseconds at speed 1; callers divide by the game speed.

export const RESOURCES = ['wood', 'stone', 'iron', 'food'];

export const RESOURCE_NAMES = { wood: 'Timmer', stone: 'Sten', iron: 'Järn', food: 'Föda' };

export const CLANS = {
  svear: {
    name: 'Svear',
    perk: 'Sköldmur',
    desc: 'Alla trupper får +15 % försvar och palissaden ger dubbelt grundförsvar. För den som vill bygga och hålla.',
    atk: 1, def: 1.15, speed: 1, carry: 1, wallFlat: 2,
  },
  danir: {
    name: 'Danir',
    perk: 'Härnadståg',
    desc: 'Alla trupper får +12 % anfall och tränas 10 % snabbare. För den som vill slå först.',
    atk: 1.12, def: 1, speed: 1, carry: 1, wallFlat: 1, train: 0.9,
  },
  norrmaen: {
    name: 'Norrmän',
    perk: 'Sjöfarare',
    desc: 'Trupper och köpmän rör sig 20 % snabbare och bär 25 % mer. För plundrare och handelsmän.',
    atk: 1, def: 1, speed: 1.2, carry: 1.25, wallFlat: 1,
  },
};

// cost: resources for level 1. time: seconds for level 1 at speed 1. req: buildings needed first.
export const BUILDINGS = {
  hall: {
    name: 'Långhus', max: 20, cost: [70, 60, 40, 30], time: 300, req: {},
    desc: 'Hövdingens säte. Varje nivå gör allt byggande snabbare och låser upp nya byggnader.',
  },
  lumber: {
    name: 'Huggarläger', max: 20, cost: [40, 60, 40, 20], time: 120, req: {}, produces: 'wood',
    desc: 'Fäller timmer i skogarna runt byn.',
  },
  quarry: {
    name: 'Stenbrott', max: 20, cost: [60, 40, 50, 20], time: 130, req: {}, produces: 'stone',
    desc: 'Bryter sten ur berget.',
  },
  mine: {
    name: 'Järngruva', max: 20, cost: [70, 60, 30, 25], time: 150, req: {}, produces: 'iron',
    desc: 'Myrmalm och gruvjärn till vapen och verktyg.',
  },
  farm: {
    name: 'Gård', max: 20, cost: [60, 70, 50, 10], time: 110, req: {}, produces: 'food',
    desc: 'Korn, boskap och fiske. Föda behövs för att hålla trupper vid liv.',
  },
  storehouse: {
    name: 'Förråd', max: 20, cost: [100, 90, 60, 20], time: 200, req: {},
    desc: 'Bestämmer hur mycket av varje råvara byn kan lagra.',
  },
  cellar: {
    name: 'Jordkällare', max: 10, cost: [40, 50, 30, 20], time: 150, req: {},
    desc: 'Gömmer en del av varje råvara så att plundrare inte hittar den.',
  },
  wall: {
    name: 'Palissad', max: 20, cost: [120, 200, 80, 40], time: 500, req: { hall: 2 },
    desc: 'En vall av spetsade stockar. Ger grundförsvar och förstärker alla försvarare.',
  },
  yard: {
    name: 'Övningsplats', max: 20, cost: [180, 140, 160, 60], time: 600, req: { hall: 3 },
    desc: 'Här tränas fotfolk. Högre nivå tränar snabbare.',
  },
  smithy: {
    name: 'Smedja', max: 20, cost: [220, 180, 240, 80], time: 700, req: { hall: 3, yard: 1 },
    desc: 'Smider vapen. Låser upp bättre krigare.',
  },
  stable: {
    name: 'Stall', max: 20, cost: [260, 180, 280, 90], time: 900, req: { hall: 5, smithy: 3 },
    desc: 'Hästar för ryttare. Högre nivå tränar snabbare.',
  },
  market: {
    name: 'Marknad', max: 20, cost: [160, 140, 100, 60], time: 600, req: { hall: 3, storehouse: 2 },
    desc: 'Varje nivå ger en köpman som kan frakta råvaror till andra byar.',
  },
  harbor: {
    name: 'Hamn', max: 10, cost: [300, 160, 120, 80], time: 900, req: { hall: 3, lumber: 5 },
    desc: 'Bara för byar vid en sjö. Långskepp tar härar och köpmän snabbare till andra platser vid vatten.',
  },
  thing: {
    name: 'Tingshus', max: 20, cost: [320, 360, 300, 220], time: 1200, req: { hall: 5, storehouse: 3 },
    desc: 'Här samlas tinget. Tränar nybyggare och jarlar. På huvudgården ger var femte nivå plats för ytterligare en by.',
  },
};

export const BUILDING_ORDER = Object.keys(BUILDINGS);

// atk/def per unit, speed in tiles per hour, carry in resources, upkeep in food per hour.
export const UNITS = {
  spear: {
    name: 'Spjutbärare', at: 'yard', atk: 15, def: 40, speed: 6, carry: 40, upkeep: 1,
    cost: [90, 60, 40, 30], time: 600, req: { yard: 1 },
    desc: 'Billig och stadig i försvar.',
  },
  axe: {
    name: 'Yxkämpe', at: 'yard', atk: 45, def: 20, speed: 6, carry: 50, upkeep: 1,
    cost: [100, 80, 110, 40], time: 780, req: { yard: 1, smithy: 1 },
    desc: 'Kärnan i varje anfall.',
  },
  archer: {
    name: 'Bågskytt', at: 'yard', atk: 25, def: 42, speed: 5, carry: 30, upkeep: 1,
    cost: [100, 50, 60, 30], time: 720, req: { yard: 3, smithy: 3 },
    desc: 'Duger både till anfall och försvar, men är inte bäst på någotdera.',
  },
  scout: {
    name: 'Spejare', at: 'yard', atk: 0, def: 5, speed: 16, carry: 0, upkeep: 1,
    cost: [60, 40, 30, 20], time: 420, req: { yard: 2 },
    desc: 'Smyger in och räknar råvaror, trupper och byggnader. Strider inte.',
  },
  rider: {
    name: 'Ryttare', at: 'stable', atk: 60, def: 25, speed: 14, carry: 90, upkeep: 2,
    cost: [180, 130, 160, 60], time: 1200, req: { stable: 1 },
    desc: 'Snabb och bär mycket. Perfekt för plundring.',
  },
  berserker: {
    name: 'Bärsärk', at: 'yard', atk: 120, def: 20, speed: 5, carry: 40, upkeep: 2,
    cost: [240, 160, 330, 120], time: 1800, req: { yard: 8, smithy: 8 },
    desc: 'Fruktad elitkrigare. Mest anfall per råvara och per föda, men svagt försvar.',
  },
  settler: {
    name: 'Nybyggare', at: 'thing', atk: 0, def: 10, speed: 5, carry: 0, upkeep: 1,
    cost: [400, 450, 400, 350], time: 3600, req: { thing: 1 },
    desc: 'Tre nybyggare kan grunda en ny by på en tom ruta. Kräver en ledig plats (Tingshuset på huvudgården).',
  },
  // The player's champion: one per player, never trained, grows with experience (see HERO).
  hero: {
    name: 'Kämpe', at: null, atk: 80, def: 80, speed: 7, carry: 100, upkeep: 0,
    cost: [0, 0, 0, 0], time: 0, req: {},
    desc: 'Din egen kämpe. Får erfarenhet i strid och leder hären med sina färdigheter.',
  },
  jarl: {
    name: 'Jarl', at: 'thing', atk: 40, def: 40, speed: 4, carry: 0, upkeep: 4,
    cost: [1500, 1200, 1500, 1000], time: 7200, req: { thing: 5 },
    desc: 'Varje jarl som överlever ett segerrikt anfall sänker byns lojalitet med 25. Vid noll tar du över byn.',
  },
};

// Expansion: settlers found new villages, jarls conquer existing ones.
export const SETTLERS_NEEDED = 3;
export const LOYALTY_PER_JARL = 25;
export const LOYALTY_REGEN = 2; // per hour, before game speed
// High enough that a village cannot be taken straight back by a single jarl.
export const LOYALTY_AFTER_CONQUEST = 50;

/** Extra villages the capital's Tingshus allows: one per five levels (other villages' Tingshus give none). */
export function expansionSlots(thingLevel) {
  return Math.floor(thingLevel / 5);
}

export const ALLIANCE_MAX_MEMBERS = 30;

/** Own-property lookup, so names like "constructor" or "__proto__" are never treated as game keys. */
export const has = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);

/** Swedish genitive: "Ragnar" → "Ragnars", "Nils" → "Nils". */
export const genitive = (name) => (/[sxz]$/i.test(name) ? name : `${name}s`);

// Control and invisible formatting characters (bidirectional overrides, zero-width spaces …).
const INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/** Normalise free text from players: NFKC, no invisible or control characters (newlines kept if multiline). */
export function cleanPlayerText(value, { multiline = false } = {}) {
  let s = typeof value === 'string' ? value.normalize('NFKC') : '';
  if (multiline) s = s.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(INVISIBLE, '')).join('\n');
  else s = s.replace(INVISIBLE, '').replace(/\s+/g, ' ');
  return s.trim();
}

/** Names of players, alliances and tags: Latin letters (å, ä, ö, é … included), digits and a few separators. */
export const LATIN_NAME = /^[\p{Script=Latin}\p{Nd}_\- ']+$/u;

export const UNIT_ORDER = Object.keys(UNITS);
/** Units that can be trained (the champion cannot). */
export const TRAINABLE = UNIT_ORDER.filter((u) => UNITS[u].at);

// --- The champion (kämpe) ----------------------------------------------------------------------
export const HERO = {
  maxLevel: 30,
  skills: {
    strength: { name: 'Styrka', max: 30, desc: '+40 anfall och försvar för kämpen själv per poäng.' },
    leader: { name: 'Anförare', max: 10, desc: '+2 % anfall för hela hären kämpen följer med, per poäng.' },
    shield: { name: 'Sköldbärare', max: 10, desc: '+2 % försvar för alla försvarare i byn där kämpen står, per poäng.' },
    looter: { name: 'Plundrare', max: 10, desc: '+5 % bärförmåga för hären kämpen följer med, per poäng.' },
  },
  strengthPerPoint: 40,
  leaderPerPoint: 0.02,
  shieldPerPoint: 0.02,
  looterPerPoint: 0.05,
};

// Adventures: short journeys for the champion alone. Risk of falling, before Styrka lowers it.
export const ADVENTURE = {
  max: 3, // open adventures at a time
  everyHours: 6, // a new one appears this often (before game speed)
  lastsHours: 48,
  minDistance: 3,
  maxDistance: 9,
  levels: {
    1: { name: 'Lätt', risk: 0.05, xp: 40 },
    2: { name: 'Medel', risk: 0.15, xp: 100 },
    3: { name: 'Svår', risk: 0.3, xp: 220 },
  },
  riskPerStrength: 0.01,
  itemChance: { 1: 0.15, 2: 0.3, 3: 0.5 },
};

export const ADVENTURE_SITES = ['Ett övergivet gravfält', 'En trollskog', 'Ett vrak vid stranden', 'En jättegryta', 'En draugs hög', 'Ett rövarnäste', 'En glömd offerlund', 'En grotta i berget'];

// Equipment: one item per slot, three tiers each.
export const ITEM_SLOTS = {
  weapon: { name: 'Vapen', tiers: ['Järnyxa', 'Härdat svärd', 'Runsmitt svärd'], per: 30, effect: (n) => `+${n} anfall för kämpen` },
  armor: { name: 'Brynja', tiers: ['Läderbrynja', 'Ringbrynja', 'Runbrynja'], per: 30, effect: (n) => `+${n} försvar för kämpen` },
  banner: { name: 'Fana', tiers: ['Klanfana', 'Korpfana', 'Runfana'], per: 2, effect: (n) => `+${n} % anfall för hären` },
  amulet: { name: 'Amulett', tiers: ['Benamulett', 'Silveramulett', 'Runamulett'], per: 10, effect: (n) => `+${n} % erfarenhet` },
};
export const itemValue = (slot, tier) => ITEM_SLOTS[slot].per * tier;

/** Experience needed to reach `level` (level 0 needs none). */
export const heroXpFor = (level) => 100 * level * (level + 1) / 2;

export function heroLevel(xp) {
  let level = 0;
  while (level < HERO.maxLevel && xp >= heroXpFor(level + 1)) level++;
  return level;
}

/** Resources and time (ms at speed 1) to raise a fallen champion. */
export function heroRevival(level) {
  const each = 250 * (level + 1);
  return { cost: { wood: each, stone: each, iron: each, food: each }, time: (3600 + 1200 * level) * 1000 };
}

export const START_BUILDINGS = { hall: 1, lumber: 1, quarry: 1, mine: 1, farm: 1, storehouse: 1 };
export const START_RESOURCES = 600;

export const MERCHANT_CARRY = 500;
export const MERCHANT_SPEED = 12;

// Terrain gives the village on that tile +15 % of one resource. Lakes cannot be settled.
export const TERRAIN = {
  meadow: { name: 'Äng', bonus: 'food' },
  forest: { name: 'Skog', bonus: 'wood' },
  hills: { name: 'Kullar', bonus: 'stone' },
  mountain: { name: 'Fjäll', bonus: 'iron' },
  lake: { name: 'Sjö', bonus: null },
};
export const TERRAIN_BONUS = 1.15;

/** A tile lies by the water when one of its eight neighbours is a lake (and it is not a lake itself). */
export function nearWater(x, y) {
  if (terrainAt(x, y) === 'lake') return false;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    if ((dx || dy) && terrainAt(x + dx, y + dy) === 'lake') return true;
  }
  return false;
}

// Longships: +15 % speed per harbour level when both ends of the journey lie by the water.
export const HARBOR_SPEED_PER_LEVEL = 0.15;
export const seaFactor = (harborLevel, fromWater, toWater) =>
  (harborLevel > 0 && fromWater && toWater ? 1 + HARBOR_SPEED_PER_LEVEL * harborLevel : 1);

const roundTo5 = (n) => Math.max(5, Math.round(n / 5) * 5);

/** Resources needed to build `type` up to `level`. */
export function buildCost(type, level) {
  const f = 1.3 ** (level - 1);
  return Object.fromEntries(RESOURCES.map((r, i) => [r, roundTo5(BUILDINGS[type].cost[i] * f)]));
}

/** Build time in ms at speed 1, shortened by the village's Långhus. */
export function buildTime(type, level, hallLevel) {
  const base = BUILDINGS[type].time * 1000 * 1.38 ** (level - 1);
  return Math.round(base / (1 + 0.07 * Math.max(0, hallLevel - 1)));
}

/** Resources per hour from a production building at `level` (speed 1, no bonus). */
export function production(level) {
  if (level <= 0) return 6;
  // Grows a little slower than building costs, so each new level takes longer to pay for itself.
  return Math.round(10 + 14 * level * 1.13 ** level);
}

export function storageCapacity(level) {
  return Math.round(800 * 1.3 ** level);
}

export function hiddenByCellar(level) {
  return level <= 0 ? 0 : Math.round(100 * 1.35 ** level);
}

export function wallBonus(level, clan) {
  return {
    multiplier: 1 + 0.035 * level,
    flat: 15 * level * (CLANS[clan]?.wallFlat ?? 1),
  };
}

export function unitCost(type, count = 1) {
  return Object.fromEntries(RESOURCES.map((r, i) => [r, UNITS[type].cost[i] * count]));
}

/** Training time for one unit, in ms at speed 1. */
export function trainTime(type, buildingLevel, clan) {
  const clanFactor = CLANS[clan]?.train ?? 1;
  return Math.round(UNITS[type].time * 1000 * 0.93 ** Math.max(0, buildingLevel - 1) * clanFactor);
}

/** Which requirements in `req` are not met by `levels`. Returns [] when everything is met. */
export function missingRequirements(req, levels) {
  return Object.entries(req)
    .filter(([b, lvl]) => (levels[b] ?? 0) < lvl)
    .map(([b, lvl]) => ({ building: b, level: lvl }));
}

export function renown(levels) {
  return Object.values(levels).reduce((a, b) => a + b, 0);
}

export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Speed of an army in tiles per hour: the slowest unit sets the pace. */
export function armySpeed(units, clan) {
  const speeds = Object.entries(units).filter(([, n]) => n > 0).map(([t]) => UNITS[t].speed);
  if (!speeds.length) return 0;
  return Math.min(...speeds) * (CLANS[clan]?.speed ?? 1);
}

/** Travel time in ms at speed 1. */
export function travelTime(dist, tilesPerHour) {
  return Math.max(1000, Math.round((dist / tilesPerHour) * 3600_000));
}

export function carryCapacity(units, clan) {
  const sum = Object.entries(units).reduce((s, [t, n]) => s + UNITS[t].carry * n, 0);
  return Math.floor(sum * (CLANS[clan]?.carry ?? 1));
}

export function upkeep(units) {
  // Unknown keys are ignored.
  return Object.entries(units).reduce((s, [t, n]) => s + (UNITS[t]?.upkeep ?? 0) * n, 0);
}

/**
 * Battle between attacking stacks and defending stacks.
 * Each stack: { type, count, clan }. mode: 'attack' (fight to the end) or 'raid' (plunder and leave).
 * Returns losses as fractions so the caller can apply them per stack.
 *
 * attack: the loser is wiped out; the winner loses (weaker/stronger)^1.5.
 * raid:   both sides lose part; with p = (weaker/stronger)^1.5, the winner loses p/(2(1+p)), the loser 1/(1+p).
 *         Raiders grab what they can and leave, so they lose about half as much as in an attack,
 *         but they never wipe out the defenders and never conquer.
 */
export function battle({ attackers, defenders, wallLevel = 0, defenderClan, mode, attackBonus = 0, defenseBonus = 0 }) {
  // A stack may carry extra per-unit strength (the champion's Styrka).
  const atk = attackers.reduce((s, st) => s + (UNITS[st.type].atk + (st.extra ?? 0)) * st.count * (CLANS[st.clan]?.atk ?? 1), 0) * (1 + attackBonus);
  const wall = wallBonus(wallLevel, defenderClan);
  const unitDef = defenders.reduce((s, st) => s + (UNITS[st.type].def + (st.extra ?? 0)) * st.count * (CLANS[st.clan]?.def ?? 1), 0);
  // Every village has a few armed farmers even without troops.
  const def = (unitDef + wall.flat + 10) * wall.multiplier * (1 + defenseBonus);

  const attackerWins = atk > def;
  const strong = Math.max(atk, def);
  const weak = Math.min(atk, def);
  const p = strong > 0 ? (weak / strong) ** 1.5 : 0;

  let winnerLoss, loserLoss;
  if (mode === 'raid') {
    winnerLoss = p / (1 + p) / 2;
    loserLoss = 1 / (1 + p);
  } else {
    winnerLoss = p;
    loserLoss = 1;
  }
  return {
    attack: Math.round(atk),
    defense: Math.round(def),
    attackerWins,
    attackerLoss: attackerWins ? winnerLoss : loserLoss,
    defenderLoss: attackerWins ? loserLoss : winnerLoss,
  };
}

/** Apply a loss fraction to a units map; returns { survivors, lost }. */
export function applyLosses(units, fraction) {
  const survivors = {};
  const lost = {};
  for (const [t, n] of Object.entries(units)) {
    const dead = fraction >= 1 ? n : Math.min(n, Math.round(n * fraction));
    lost[t] = dead;
    survivors[t] = n - dead;
  }
  return { survivors, lost };
}

/** Take up to `capacity` from `available`, spread as evenly as possible over the resources. */
export function plunder(available, capacity) {
  const take = Object.fromEntries(RESOURCES.map((r) => [r, 0]));
  let left = Math.floor(capacity);
  let open = RESOURCES.filter((r) => available[r] >= 1);
  while (left > 0 && open.length) {
    const share = Math.max(1, Math.floor(left / open.length));
    for (const r of open) {
      const room = Math.floor(available[r]) - take[r];
      const t = Math.min(share, room, left);
      take[r] += t;
      left -= t;
      if (left <= 0) break;
    }
    open = open.filter((r) => Math.floor(available[r]) - take[r] >= 1);
  }
  return take;
}

// --- Map generation -------------------------------------------------------------------------

function hash2(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function smoothNoise(x, y, seed, cell) {
  const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
  const fx = (x - gx * cell) / cell, fy = (y - gy * cell) / cell;
  const s = (t) => t * t * (3 - 2 * t);
  const a = hash2(gx, gy, seed), b = hash2(gx + 1, gy, seed);
  const c = hash2(gx, gy + 1, seed), d = hash2(gx + 1, gy + 1, seed);
  const top = a + (b - a) * s(fx), bottom = c + (d - c) * s(fx);
  return top + (bottom - top) * s(fy);
}

/** Terrain of a tile; the same coordinates always give the same terrain. */
export function terrainAt(x, y) {
  const elev = 0.7 * smoothNoise(x, y, 11, 7) + 0.3 * smoothNoise(x, y, 23, 3);
  const wet = 0.7 * smoothNoise(x, y, 37, 8) + 0.3 * smoothNoise(x, y, 41, 3);
  if (elev > 0.73) return 'mountain';
  if (elev > 0.63) return 'hills';
  if (wet > 0.66 && elev < 0.45) return 'lake';
  if (wet > 0.5) return 'forest';
  return 'meadow';
}

/** Whether an NPC camp (Rövarläger) sits on this tile, and how strong it is (0 = none). */
export function campLevelAt(x, y) {
  if (terrainAt(x, y) === 'lake') return 0;
  if (Math.abs(x) < 3 && Math.abs(y) < 3) return 0;
  if (hash2(x, y, 97) > 0.022) return 0;
  const r = hash2(x, y, 101);
  return r < 0.55 ? 1 : r < 0.85 ? 2 : 3;
}

// --- Runstenar: the goal of a season --------------------------------------------------------
// Some way into the season, rune stones rise on the map, guarded by draugar. Whoever holds a stone
// carves runes into it and earns glory (ära) for their fölag every hour. First to the goal wins.
export const STONE = {
  guards: { spear: 400, axe: 150, archer: 200, berserker: 40 },
  wall: 10,
  regenPerHour: 0.05, // the draugar regroup slowly while nobody holds the stone
  gloryPerHour: 1,
  bigGloryPerHour: 2, // the great stone in the middle of the world
  names: ['Korpstenen', 'Ulvstenen', 'Ormstenen', 'Björnstenen', 'Örnstenen', 'Hjortstenen', 'Galtstenen', 'Valstenen'],
  bigName: 'Världsstenen',
};

/** Where the stones should stand: one in the middle and a ring around it (the engine moves each to the nearest free tile). */
export function stoneSites(mapRadius) {
  const count = mapRadius >= 20 ? 8 : 6;
  const r = Math.max(4, Math.round(mapRadius * 0.5));
  const sites = [{ x: 0, y: 0, name: STONE.bigName, big: true }];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + 0.3;
    sites.push({ x: Math.round(Math.cos(a) * r), y: Math.round(Math.sin(a) * r), name: STONE.names[i], big: false });
  }
  return sites;
}

export const CAMP = {
  // Weak guards on rich stores: camps are meant to be worth raiding with a modest army.
  units: (level) => ({ spear: 4 * level * level, axe: 2 * level * level, archer: level * level }),
  buildings: (level) => ({ wall: level * 2, storehouse: 2 + level * 2, lumber: level * 4, quarry: level * 4, mine: level * 4, farm: level * 4, cellar: 0 }),
};
