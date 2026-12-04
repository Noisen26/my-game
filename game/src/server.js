// HTTP server: a small JSON API plus the static browser client. No dependencies beyond Node.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { openDb } from './db.js';
import { createGame, GameError } from './engine.js';
import { BUILDINGS, UNITS, CLANS, RESOURCES, RESOURCE_NAMES, TERRAIN, MERCHANT_SPEED, BUILDING_ORDER, UNIT_ORDER, SETTLERS_NEEDED, LOYALTY_PER_JARL, CAMP, cleanPlayerText, LATIN_NAME } from './rules.js';

const SESSION_DAYS = 30;
const COOKIE = 'rr_session';

// --- Passwords and sessions -------------------------------------------------------------------

// Async scrypt keeps the event loop free while a password is hashed.
const scrypt = (password, salt, len) => new Promise((resolve, reject) =>
  crypto.scrypt(password, salt, len, (err, key) => (err ? reject(err) : resolve(key))));

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function checkPassword(password, stored) {
  const [scheme, salt, key] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64');
  const got = await scrypt(password, Buffer.from(salt, 'base64'), want.length);
  return crypto.timingSafeEqual(want, got);
}

// Checked against when the name is unknown, so a wrong name takes as long as a wrong password.
let dummyHash;
const getDummyHash = async () => (dummyHash ??= await hashPassword(crypto.randomBytes(16).toString('hex')));

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// --- Helpers ----------------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2',
};

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(data);
}

class TooLarge extends GameError {}

function readJson(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    const type = req.headers['content-type'] || '';
    const declared = Number(req.headers['content-length'] || 0);
    const chunked = !!req.headers['transfer-encoding'];
    // A body-less POST (like logout) needs no content type. Anything with a body must be JSON, which
    // blocks cross-site form posts (they cannot send this content type without CORS).
    if (!declared && !chunked) return resolve({});
    if (!type.startsWith('application/json')) return reject(new GameError('Fel innehållstyp.', 415));
    if (declared > limit) return reject(new TooLarge('För stor förfrågan.', 413));
    let size = 0;
    let done = false;
    const chunks = [];
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(new TooLarge('För stor förfrågan.', 413));
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      let value;
      try {
        value = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {
        return reject(new GameError('Ogiltig JSON.'));
      }
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return reject(new GameError('Förfrågan ska vara ett JSON-objekt.'));
      resolve(value);
    });
    req.on('error', reject);
  });
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const value = safeDecode(part.slice(i + 1).trim());
    if (value !== null) out[part.slice(0, i).trim()] = value;
  }
  return out;
}

function rateLimiter(max, windowMs, clock = () => Date.now()) {
  const hits = new Map();
  let lastPrune = 0;
  return (key) => {
    const t = clock();
    if (t - lastPrune > windowMs) {
      // Drop keys whose hits have all expired, instead of forgetting everyone at once.
      for (const [k, list] of hits) if (t - list[list.length - 1] >= windowMs) hits.delete(k);
      lastPrune = t;
    }
    const list = (hits.get(key) || []).filter((x) => t - x < windowMs);
    list.push(t);
    hits.set(key, list);
    return list.length <= max;
  };
}

const NAME_HELP = 'Namnet ska vara 3–20 tecken: bokstäver, siffror, mellanslag, apostrof, - och _.';
const cleanName = (value) => cleanPlayerText(String(value ?? ''));

// --- App --------------------------------------------------------------------------------------

export function createApp({ game, publicDir = config.publicDir, cookieSecure = config.cookieSecure, trustProxy = config.trustProxy, clock = () => Date.now() }) {
  const db = game.db;
  const loginLimit = rateLimiter(10, 10 * 60_000);
  const loginIpLimit = rateLimiter(60, 10 * 60_000);
  const registerLimit = rateLimiter(5, 60 * 60_000);

  // Behind a reverse proxy every request comes from the proxy, so trust its X-Forwarded-For if told to.
  function clientIp(req) {
    if (trustProxy) {
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
      if (fwd) return fwd;
    }
    return req.socket.remoteAddress || '';
  }

  function startSession(userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    const expires = clock() + SESSION_DAYS * 86400_000;
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), userId, expires);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(clock());
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${cookieSecure ? '; Secure' : ''}`;
  }

  function currentUser(req) {
    const token = cookies(req)[COOKIE];
    if (!token) return null;
    const row = db.prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?').get(sha256(token));
    if (!row || row.expires_at < clock()) return null;
    return row.user_id;
  }

  const rules = {
    speed: game.speed,
    mapRadius: game.mapRadius,
    merchantSpeed: MERCHANT_SPEED,
    resources: RESOURCES.map((r) => ({ key: r, name: RESOURCE_NAMES[r] })),
    clans: CLANS,
    buildings: Object.fromEntries(BUILDING_ORDER.map((b) => [b, { name: BUILDINGS[b].name, desc: BUILDINGS[b].desc, max: BUILDINGS[b].max }])),
    units: Object.fromEntries(UNIT_ORDER.map((u) => [u, UNITS[u]])),
    unitOrder: UNIT_ORDER,
    settlersNeeded: SETTLERS_NEEDED,
    loyaltyPerJarl: LOYALTY_PER_JARL,
    terrain: TERRAIN,
    campUnits: Object.fromEntries([1, 2, 3].map((l) => [l, CAMP.units(l)])),
  };

  const routes = [];
  const route = (method, pattern, auth, handler) => routes.push({ method, pattern, auth, handler });
  const vid = (p) => Number(p.id);

  route('GET', /^\/api\/rules$/, false, () => rules);

  route('POST', /^\/api\/register$/, false, async ({ req, body }) => {
    const name = cleanName(body.name);
    const password = String(body.password ?? '');
    if ([...name].length < 3 || [...name].length > 20 || !LATIN_NAME.test(name)) throw new GameError(NAME_HELP);
    if (password.length < 8 || password.length > 200) throw new GameError('Lösenordet ska vara 8–200 tecken.');
    if (!registerLimit(clientIp(req))) throw new GameError('För många nya konton härifrån. Vänta en stund.', 429);
    const passHash = await hashPassword(password);
    const { userId } = game.createPlayer({ name, passHash, clan: String(body.clan) });
    return { status: 201, body: { ok: true }, headers: { 'Set-Cookie': startSession(userId) } };
  });

  route('POST', /^\/api\/login$/, false, async ({ req, body }) => {
    const name = cleanName(body.name);
    const ip = clientIp(req);
    if (!loginIpLimit(ip) || !loginLimit(`${ip}|${name.toLowerCase()}`)) throw new GameError('För många försök. Vänta en stund.', 429);
    const password = String(body.password ?? '').slice(0, 200);
    const user = db.prepare('SELECT id, pass FROM users WHERE name = ?').get(name);
    const ok = await checkPassword(password, user ? user.pass : await getDummyHash());
    if (!user || !ok) throw new GameError('Fel namn eller lösenord.', 401);
    return { body: { ok: true }, headers: { 'Set-Cookie': startSession(user.id) } };
  });

  route('POST', /^\/api\/logout$/, false, async ({ req }) => {
    const token = cookies(req)[COOKIE];
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(sha256(token));
    return { body: { ok: true }, headers: { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` } };
  });

  route('GET', /^\/api\/me$/, false, ({ user }) => ({ user: user ? game.me(user) : null }));
  route('GET', /^\/api\/village\/(?<id>\d+)$/, true, ({ user, p }) => game.villageState(user, vid(p)));
  route('POST', /^\/api\/village\/(?<id>\d+)\/build$/, true, ({ user, p, body }) => game.build(user, vid(p), String(body.type)));
  route('POST', /^\/api\/village\/(?<id>\d+)\/cancel$/, true, ({ user, p, body }) => game.cancelBuild(user, vid(p), Number(body.job)));
  route('POST', /^\/api\/village\/(?<id>\d+)\/train$/, true, ({ user, p, body }) => game.train(user, vid(p), String(body.type), body.count));
  route('POST', /^\/api\/village\/(?<id>\d+)\/send$/, true, ({ user, p, body }) => game.sendTroops(user, vid(p), body));
  route('POST', /^\/api\/village\/(?<id>\d+)\/trade$/, true, ({ user, p, body }) => game.sendResources(user, vid(p), body));
  route('POST', /^\/api\/village\/(?<id>\d+)\/rename$/, true, ({ user, p, body }) => game.renameVillage(user, vid(p), body.name));
  route('POST', /^\/api\/troops\/return$/, true, ({ user, body }) => game.returnTroops(user, Number(body.station), Number(body.home)));
  route('GET', /^\/api\/messages$/, true, ({ user, url }) => ({ messages: game.messages(user, url.searchParams.get('box')) }));
  route('GET', /^\/api\/messages\/(?<id>\d+)$/, true, ({ user, p }) => game.readMessage(user, vid(p)));
  route('POST', /^\/api\/messages$/, true, ({ user, body }) => game.sendMessage(user, body));
  route('DELETE', /^\/api\/messages\/(?<id>\d+)$/, true, ({ user, p }) => (game.deleteMessage(user, vid(p)), { ok: true }));
  route('GET', /^\/api\/alliance$/, true, ({ user }) => game.allianceView(user));
  route('POST', /^\/api\/alliance$/, true, ({ user, body }) => game.createAlliance(user, body));
  route('POST', /^\/api\/alliance\/invite$/, true, ({ user, body }) => game.inviteToAlliance(user, body.name));
  route('POST', /^\/api\/alliance\/answer$/, true, ({ user, body }) => game.answerInvite(user, Number(body.alliance), !!body.accept));
  route('POST', /^\/api\/alliance\/leave$/, true, ({ user }) => game.leaveAlliance(user));
  route('POST', /^\/api\/alliance\/kick$/, true, ({ user, body }) => game.kickMember(user, Number(body.member)));
  route('POST', /^\/api\/alliance\/description$/, true, ({ user, body }) => game.setAllianceDescription(user, body.description));
  route('GET', /^\/api\/alliances$/, true, () => ({ alliances: game.allianceRanking() }));
  route('POST', /^\/api\/alliance\/pact$/, true, ({ user, body }) => game.proposePact(user, body.tag));
  route('POST', /^\/api\/alliance\/pact\/answer$/, true, ({ user, body }) => game.answerPact(user, body.alliance, body.accept));
  route('POST', /^\/api\/alliance\/war$/, true, ({ user, body }) => game.declareWar(user, body.tag));
  route('POST', /^\/api\/alliance\/relation\/end$/, true, ({ user, body }) => game.endRelation(user, body.alliance));
  route('GET', /^\/api\/alliance\/reports$/, true, ({ user }) => ({ reports: game.allianceReports(user) }));
  route('GET', /^\/api\/alliance\/reports\/(?<id>\d+)$/, true, ({ user, p }) => game.readAllianceReport(user, vid(p)));
  route('GET', /^\/api\/forum$/, true, ({ user }) => ({ threads: game.forumThreads(user) }));
  route('POST', /^\/api\/forum$/, true, ({ user, body }) => game.createThread(user, body));
  route('GET', /^\/api\/forum\/(?<id>\d+)$/, true, ({ user, p }) => game.forumThread(user, vid(p)));
  route('POST', /^\/api\/forum\/(?<id>\d+)$/, true, ({ user, p, body }) => game.replyThread(user, vid(p), body.body));
  route('DELETE', /^\/api\/forum\/(?<id>\d+)$/, true, ({ user, p }) => (game.deleteThread(user, vid(p)), { ok: true }));
  route('GET', /^\/api\/map$/, true, ({ url, user }) => game.map(Number(url.searchParams.get('x')) || 0, Number(url.searchParams.get('y')) || 0, Number(url.searchParams.get('r')) || 7, user));
  route('GET', /^\/api\/ranking$/, true, () => ({ players: game.ranking() }));
  route('GET', /^\/api\/glory$/, true, () => game.gloryView());
  route('GET', /^\/api\/halloffame$/, false, () => ({ seasons: game.hallOfFame() }));
  route('GET', /^\/api\/overview$/, true, ({ user }) => game.overview(user));
  route('GET', /^\/api\/hero$/, true, ({ user }) => game.heroView(user));
  route('POST', /^\/api\/hero\/skill$/, true, ({ user, body }) => game.heroSkill(user, body.skill));
  route('POST', /^\/api\/hero\/revive$/, true, ({ user }) => game.reviveHero(user));
  route('POST', /^\/api\/hero\/adventure$/, true, ({ user, body }) => game.startAdventure(user, body.adventure));
  route('POST', /^\/api\/hero\/equip$/, true, ({ user, body }) => game.equipItem(user, body.item, body.on !== false));
  route('POST', /^\/api\/hero\/drop$/, true, ({ user, body }) => game.dropItem(user, body.item));
  route('GET', /^\/api\/reports$/, true, ({ user }) => ({ reports: game.reports(user) }));
  route('GET', /^\/api\/reports\/(?<id>\d+)$/, true, ({ user, p }) => game.readReport(user, vid(p)));
  route('DELETE', /^\/api\/reports\/(?<id>\d+)$/, true, ({ user, p }) => (game.deleteReport(user, vid(p)), { ok: true }));

  async function handleApi(req, res, url) {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.pattern);
      if (!m) continue;
      const user = currentUser(req);
      if (r.auth && !user) return send(res, 401, { error: 'Logga in först.' });
      const body = req.method === 'POST' ? await readJson(req) : {};
      const out = await r.handler({ req, url, user, body, p: m.groups || {} });
      if (out && out.body !== undefined && (out.status || out.headers)) return send(res, out.status || 200, out.body, out.headers);
      return send(res, 200, out ?? { ok: true });
    }
    return send(res, 404, { error: 'Finns inte.' });
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    let rel = safeDecode(url.pathname);
    if (rel === null || rel.includes('\0')) return send(res, 400, 'Bad request');
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(publicDir, rel));
    if (!file.startsWith(publicDir + path.sep)) return send(res, 404, 'Not found');
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return send(res, 404, 'Not found');
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    });
  }

  return async function handler(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      return serveStatic(req, res, url);
    } catch (e) {
      if (e instanceof TooLarge) {
        // Answer first, then stop reading the rest of the oversized body.
        res.setHeader('Connection', 'close');
        send(res, 413, { error: e.message });
        return req.resume();
      }
      if (e instanceof GameError) return send(res, e.status, { error: e.message });
      console.error(e);
      return send(res, 500, { error: 'Något gick fel på servern.' });
    }
  };
}

// --- Start ------------------------------------------------------------------------------------

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const db = openDb(config.dbFile);
  const game = createGame({
    db, speed: config.speed, mapRadius: config.mapRadius, protectionHours: config.protectionHours,
    stoneDays: config.stoneDays, gloryGoal: config.gloryGoal, resetDays: config.resetDays,
  });
  if (game.ensureWorld()) console.log('Ny värld skapad.');
  setInterval(() => {
    try {
      game.processDue();
    } catch (e) {
      console.error('tick failed', e);
    }
  }, 1000);
  const tidy = () => {
    try {
      game.cleanup();
    } catch (e) {
      console.error('cleanup failed', e);
    }
  };
  tidy();
  setInterval(tidy, 3600_000).unref();
  http.createServer(createApp({ game })).listen(config.port, () => {
    console.log(`Runriket kör på http://localhost:${config.port} (hastighet ${config.speed}x)`);
  });
}
