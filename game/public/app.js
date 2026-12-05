// Runriket browser client. Plain modules, no build step. All text from players goes through
// textContent (never innerHTML), so names cannot inject markup.

const S = {
  rules: null,
  me: null,
  vid: null,
  v: null, // village state from the server
  offset: 0, // server clock minus local clock
  fetchedAt: 0,
  tab: 'village',
  map: null,
  mapCenter: null,
  selected: null,
  reports: null,
  report: null,
  box: 'in',
  messages: null,
  message: null,
  compose: null,
  alliance: null,
  glory: null,
  hero: null,
  overview: null,
  fame: null,
  allianceSub: 'members',
  shared: null, // shared alliance reports
  sharedReport: null,
  forum: null,
  thread: null,
  rankingKind: 'players',
  refreshing: false,
  dirty: false, // the player has typed into a form since the last render
  renaming: false,
};

// Icons come from the game's own sprite (public/icons.svg, made by tools/make-icons.py).
const SVGNS = 'http://www.w3.org/2000/svg';
function icon(id, label) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', `ic ic-${id}`);
  svg.setAttribute('viewBox', '0 0 32 32');
  if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); } else svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVGNS, 'use');
  use.setAttribute('href', `/icons.svg#${id}`);
  svg.append(use);
  return svg;
}
// Each lookup makes a fresh node, since one DOM node can only sit in one place.
const iconSet = (ids) => new Proxy({}, { get: (_, key) => (ids[key] ? icon(ids[key]) : '') });
const RES_ICON = iconSet({ wood: 'res-wood', stone: 'res-stone', iron: 'res-iron', food: 'res-food' });
const BUILDING_ICON = iconSet(Object.fromEntries(['hall', 'lumber', 'quarry', 'mine', 'farm', 'storehouse', 'cellar', 'wall', 'yard', 'smithy', 'stable', 'market', 'harbor', 'thing'].map((k) => [k, `b-${k}`])));
const UNIT_ICON = iconSet(Object.fromEntries(['spear', 'axe', 'archer', 'scout', 'rider', 'berserker', 'settler', 'hero', 'jarl'].map((k) => [k, `u-${k}`])));
const SLOT_ICON = iconSet({ weapon: 'i-weapon', armor: 'i-armor', banner: 'i-banner', amulet: 'i-amulet' });
const stat = (id, value, label) => h('span', { class: 'stat', title: label }, icon(id, label), value);

// --- Small helpers ------------------------------------------------------------------------------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const now = () => Date.now() + S.offset;
const fmtNum = (n) => Math.floor(n).toLocaleString('sv-SE');

function fmtDur(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(s / 86400);
  const hh = Math.floor((s % 86400) / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return d > 0 ? `${d}d ${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

function fmtTime(t) {
  return new Date(t - S.offset).toLocaleString('sv-SE', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: 'numeric', month: 'short' });
}

const countdown = (endsAt) => h('span', { class: 'countdown', dataset: { ends: endsAt } }, fmtDur(endsAt - now()));

function toast(msg, bad = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = bad ? 'show bad' : 'show';
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.className = ''), 3500);
}

async function api(method, path, body) {
  if (body === undefined && method === 'POST') body = {};
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && S.me && path !== '/api/login') {
      S.me = null;
      render();
    }
    const err = new Error(data.error || `Fel ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function act(method, path, body, okMsg) {
  try {
    const out = await api(method, path, body);
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(out) : okMsg);
    await refresh(true);
    return out;
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

function currentRes(r) {
  const v = S.v;
  const hours = (now() - v.now) / 3600_000;
  const rate = v.rates[r];
  const val = v.resources[r] + rate * hours;
  if (rate >= 0) return Math.max(v.resources[r], Math.min(v.capacity, val));
  return Math.max(0, val);
}

const costRow = (cost, count = 1) =>
  h('span', { class: 'cost' }, S.rules.resources.map(({ key }) => {
    const need = cost[key] * count;
    return h('span', { class: currentRes(key) + 1e-6 < need ? 'lack' : '', dataset: { need, res: key } }, RES_ICON[key], ' ', fmtNum(need));
  }));

const unitList = (units) => {
  const items = Object.entries(units || {}).filter(([, n]) => n > 0);
  if (!items.length) return h('span', { class: 'muted' }, 'inga');
  return h('span', { class: 'unitlist' }, items.map(([t, n]) => h('span', { title: S.rules.units[t]?.name }, UNIT_ICON[t] || '', ' ', fmtNum(n))));
};

const placeName = (ref) => (ref ? `${ref.name} (${ref.x}|${ref.y})${ref.owner ? ` · ${ref.owner}` : ''}` : 'okänd plats');

// --- Notifications ------------------------------------------------------------------------------
// While the game is open in a tab, new hostile armies, reports and messages show up in the tab title
// and, if the player allows it, as a notification from the browser. Real push to a closed browser
// needs the game served over HTTPS with a service worker; that comes with a public deployment.

const NOTIFY_KEY = 'runriket.notify';
const canNotify = () => 'Notification' in window;
const notifyEnabled = () => canNotify() && Notification.permission === 'granted' && localStorage.getItem(NOTIFY_KEY) !== 'off';

function updateTitle(me) {
  const threats = me?.threats?.length ?? 0;
  const unread = (me?.unreadReports ?? 0) + (me?.unreadMessages ?? 0);
  document.title = `${threats ? `⚔️${threats} ` : ''}${unread ? `(${unread}) ` : ''}Runriket`;
}

function notify(title, body, tab) {
  if (!notifyEnabled() || !document.hidden) return;
  try {
    const n = new Notification(title, { body, tag: `runriket-${tab}`, icon: '/favicon.svg' });
    n.onclick = () => { window.focus(); switchTab(tab); n.close(); };
  } catch { /* some browsers only allow notifications from a service worker */ }
}

function noticeChanges(prev, cur) {
  updateTitle(cur);
  if (!prev || prev.id !== cur.id) return; // first load after login: nothing is "new"
  const known = new Set((prev.threats ?? []).map((t) => t.id));
  const fresh = (cur.threats ?? []).filter((t) => !known.has(t.id));
  if (fresh.length) {
    const first = fresh[0];
    const text = `${fresh.length === 1 ? 'En fientlig här' : `${fresh.length} fientliga härar`} på väg mot ${first.village}, framme om ${fmtDur(first.arrivesAt - now())}.`;
    toast(`⚔️ ${text}`, true);
    notify('⚔️ Anfall på väg!', text, 'overview');
    play('horn');
  } else if (cur.unreadReports > prev.unreadReports || cur.unreadMessages > prev.unreadMessages) play('chime');
  if (cur.unreadReports > prev.unreadReports) notify('📜 Ny rapport', `${cur.unreadReports} olästa rapporter.`, 'reports');
  if (cur.unreadMessages > prev.unreadMessages) notify('✉️ Nytt meddelande', `${cur.unreadMessages} olästa meddelanden.`, 'messages');
}

async function toggleNotify() {
  if (!canNotify()) return toast('Din webbläsare kan inte visa aviseringar.', true);
  if (notifyEnabled()) {
    localStorage.setItem(NOTIFY_KEY, 'off');
    toast('Aviseringar avstängda.');
  } else {
    const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (perm !== 'granted') return toast('Webbläsaren tillåter inte aviseringar. Ändra det i webbläsarens inställningar för sidan.', true);
    localStorage.removeItem(NOTIFY_KEY);
    toast('Aviseringar på. Du får en avisering om anfall, rapporter och meddelanden när spelet ligger i en annan flik.');
  }
  renderGame();
}

// --- Sound --------------------------------------------------------------------------------------
// Made on the fly with Web Audio, so the game ships no sound files. Off until the player turns it on
// (browsers only allow audio after a click anyway).

const SOUND_KEY = 'runriket.sound';
let audioCtx = null;
const soundOn = () => localStorage.getItem(SOUND_KEY) === 'on';

function tone(ctx, { freq, to, start = 0, dur = 0.3, type = 'sine', gain = 0.12, filter }) {
  const t0 = ctx.currentTime + start;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + dur * 0.6);
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + Math.min(0.08, dur / 4));
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node = osc;
  if (filter) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = filter; osc.connect(f); node = f; }
  node.connect(amp).connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

const SOUNDS = {
  // A war horn: two long, low calls.
  horn: [{ freq: 98, to: 131, dur: 1.1, type: 'sawtooth', gain: 0.16, filter: 700 }, { freq: 98, to: 147, start: 1.25, dur: 1.4, type: 'sawtooth', gain: 0.16, filter: 700 }],
  // A report or a letter: a soft bell.
  chime: [{ freq: 784, dur: 0.6, gain: 0.08 }, { freq: 1175, start: 0.12, dur: 0.8, gain: 0.06 }],
  // A building is done: two knocks of a mallet on wood.
  build: [{ freq: 330, to: 180, dur: 0.12, type: 'triangle', gain: 0.2 }, { freq: 330, to: 180, start: 0.18, dur: 0.14, type: 'triangle', gain: 0.2 }, { freq: 523, start: 0.4, dur: 0.5, gain: 0.06 }],
};

function play(kind) {
  if (!soundOn() || !window.AudioContext) return;
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    for (const t of SOUNDS[kind]) tone(audioCtx, t);
  } catch { /* no sound is fine */ }
}

function toggleSound() {
  if (soundOn()) localStorage.removeItem(SOUND_KEY);
  else { localStorage.setItem(SOUND_KEY, 'on'); play('chime'); }
  toast(soundOn() ? 'Ljud på.' : 'Ljud av.');
  renderGame();
}

// --- Data loading -------------------------------------------------------------------------------

async function loadMe() {
  const { user } = await api('GET', '/api/me');
  const prev = S.me;
  S.me = user;
  if (user) noticeChanges(prev, user);
  if (user && (!S.vid || !user.villages.some((v) => v.id === S.vid))) S.vid = user.villages[0]?.id ?? null;
}

// force: re-render even if the player is typing (after their own action or a village switch).
// The 20-second auto refresh leaves half-filled forms alone; the numbers still tick locally.
async function refresh(force = false) {
  if (!S.me || !S.vid || S.refreshing) return;
  S.refreshing = true;
  let retry = false;
  try {
    const t0 = Date.now();
    const [v] = await Promise.all([api('GET', `/api/village/${S.vid}`), loadMe()]);
    S.offset = v.now - Math.round((t0 + Date.now()) / 2);
    // A job that was in this village's queue and is gone now has been finished.
    if (S.v?.village.id === v.village.id && S.v.buildQueue.some((j) => !v.buildQueue.some((k) => k.id === j.id) && j.endsAt <= now() + 2000)) play('build');
    S.v = v;
    S.fetchedAt = Date.now();
    if (!S.mapCenter) S.mapCenter = { x: v.village.x, y: v.village.y };
    if (S.tab === 'map') await loadMap();
    if (S.tab === 'reports' && !S.report) await loadReports();
    if (S.tab === 'alliance') await loadAlliance();
    if (S.tab === 'stones') await loadGlory();
    if (S.tab === 'troops') await loadHero();
    if (S.tab === 'overview') await loadOverview();
    if (force || !S.dirty) renderGame();
  } catch (e) {
    if (e.status === 404 && S.me) {
      // The village was conquered (or is gone): fall back to one we still own.
      const lost = S.v && S.v.village.id === S.vid ? S.v.village.name : null;
      S.vid = null;
      S.renaming = false;
      await loadMe().catch(() => {});
      toast(lost ? `${lost} är inte längre din by.` : 'Byn finns inte längre.', true);
      retry = !!S.vid;
    } else if (S.me) toast(e.message, true);
  } finally {
    S.refreshing = false;
  }
  if (retry) await refresh(true);
}

const clampMap = (n) => Math.max(-S.rules.mapRadius, Math.min(S.rules.mapRadius, Math.round(Number(n) || 0)));

async function loadMap() {
  const c = S.mapCenter;
  S.map = await api('GET', `/api/map?x=${c.x}&y=${c.y}&r=7`);
}

async function loadReports() {
  S.reports = (await api('GET', '/api/reports')).reports;
}

// --- Rendering: login ---------------------------------------------------------------------------

function renderLogin() {
  const app = document.getElementById('app');
  let clan = 'svear';
  const clanCards = Object.entries(S.rules.clans).map(([key, c]) =>
    h('label', { class: 'clan-card' },
      h('input', { type: 'radio', name: 'clan', value: key, checked: key === clan, onchange: () => (clan = key) }),
      h('strong', {}, c.name), h('em', {}, c.perk), h('p', {}, c.desc)));

  const regName = h('input', { required: true, minlength: 3, maxlength: 20, autocomplete: 'username', placeholder: 'Hövdingens namn' });
  const regPass = h('input', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password', placeholder: 'Minst 8 tecken' });
  const logName = h('input', { required: true, autocomplete: 'username' });
  const logPass = h('input', { type: 'password', required: true, autocomplete: 'current-password' });

  const submit = (path, getBody) => async (e) => {
    e.preventDefault();
    try {
      await api('POST', path, getBody());
      // A fresh page: nothing from an earlier session stays in memory.
      location.reload();
    } catch (err) {
      toast(err.message, true);
    }
  };

  app.replaceChildren(
    h('main', { class: 'login' },
      h('header', { class: 'hero' },
        h('h1', {}, 'Runriket'),
        h('p', { class: 'tagline' }, 'Bygg din gård, smid dina vapen och gör ditt namn känt från fjäll till hav.'),
        h('ul', { class: 'pitch' },
          h('li', {}, 'Strategi i realtid i webbläsaren. Byn växer även när du sover.'),
          h('li', {}, 'Tre klaner med olika styrkor: Svear, Danir och Norrmän.'),
          h('li', {}, 'Plundra rövarläger, handla med grannar och försvara dig bakom palissaden.'),
          h('li', {}, `Fridslöfte för nya hövdingar. Världens hastighet: ${S.rules.speed}x.`))),
      h('div', { class: 'forms' },
        h('form', { class: 'panel', onsubmit: submit('/api/register', () => ({ name: regName.value, password: regPass.value, clan })) },
          h('h2', {}, 'Ny hövding'),
          h('label', {}, 'Namn', regName),
          h('label', {}, 'Lösenord', regPass),
          h('fieldset', { class: 'clans' }, h('legend', {}, 'Välj klan'), clanCards),
          h('button', { class: 'primary' }, 'Grunda din gård')),
        h('form', { class: 'panel', onsubmit: submit('/api/login', () => ({ name: logName.value, password: logPass.value })) },
          h('h2', {}, 'Logga in'),
          h('label', {}, 'Namn', logName),
          h('label', {}, 'Lösenord', logPass),
          h('button', {}, 'Logga in'))),
      renderFame(S.fame)));
}

// --- Rendering: game shell ----------------------------------------------------------------------

function renderGame() {
  const app = document.getElementById('app');
  const v = S.v;
  if (!v) return;
  const tabs = [
    ['village', 'Byn'], ['overview', 'Översikt'], ['troops', 'Trupper'], ['map', 'Karta'],
    ['reports', `Rapporter${S.me.unreadReports ? ` (${S.me.unreadReports})` : ''}`],
    ['messages', `Meddelanden${S.me.unreadMessages ? ` (${S.me.unreadMessages})` : ''}`],
    ['alliance', `Fölag${S.me.allianceInvites && !S.me.alliance ? ` (${S.me.allianceInvites})` : ''}`],
    ['stones', [icon('s-rune'), ' Runstenar']],
    ['ranking', 'Topplista'],
  ];
  const winner = S.me.season?.winner;
  const scrollY = window.scrollY;
  const protectedLeft = S.me.protectedUntil - now();
  S.dirty = false;

  app.replaceChildren(
    h('header', { class: 'top' },
      h('div', { class: 'brand' }, 'Runriket'),
      h('div', { class: 'who' },
        h('span', {}, S.me.name, S.me.alliance ? ` [${S.me.alliance.tag}]` : '', ' · ', S.me.clanName),
        protectedLeft > 0 ? h('span', { class: 'shield', title: 'Andra spelare kan inte anfalla dig. Fridslöftet bryts om du själv anfaller en spelare.' }, icon('s-def'), ' Fridslöfte ', countdown(S.me.protectedUntil)) : null,
        S.me.villages.length > 1
          ? h('select', { onchange: (e) => { S.vid = Number(e.target.value); S.renaming = false; refresh(true); } },
            S.me.villages.map((x) => h('option', { value: x.id, selected: x.id === S.vid }, `${x.capital ? '★ ' : ''}${x.name} (${x.x}|${x.y})`)))
          : null,
        canNotify() ? h('button', { class: 'link', onclick: toggleNotify, title: 'Avisering från webbläsaren om anfall, rapporter och meddelanden medan spelet är öppet' }, notifyEnabled() ? [icon('s-bell'), ' Aviseringar på'] : [icon('s-bell-off'), ' Aviseringar av']) : null,
        window.AudioContext ? h('button', { class: 'link', onclick: toggleSound, title: 'Horn vid anfall, klocka vid rapporter och meddelanden, knackning när ett bygge blir klart' }, soundOn() ? 'Ljud på' : 'Ljud av') : null,
        h('button', { class: 'link', onclick: logout }, 'Logga ut'))),
    h('div', { class: 'resbar' },
      S.rules.resources.map(({ key, name }) => {
        const rate = v.rates[key];
        return h('div', { class: 'res', title: name },
          h('span', { class: 'icon' }, RES_ICON[key]),
          h('span', { class: 'amount', dataset: { res: key } }, fmtNum(currentRes(key))),
          h('span', { class: 'cap' }, '/', fmtNum(v.capacity)),
          h('span', { class: rate < 0 ? 'rate neg' : 'rate' }, `${rate >= 0 ? '+' : ''}${fmtNum(rate)}/h`));
      })),
    S.me.threats?.length ? h('div', { class: 'threat-banner', role: 'alert' }, icon('s-threat'), ' ',
      S.me.threats.length === 1 ? 'En fientlig här' : `${S.me.threats.length} fientliga härar`, ' på väg. Första når ',
      h('button', { class: 'link', onclick: () => {
        const id = S.me.threats[0].villageId;
        if (!S.me.villages.some((x) => x.id === id)) return switchTab('overview');
        S.vid = id; S.renaming = false; S.tab = 'village'; refresh(true);
      } }, S.me.threats[0].village),
      ' om ', countdown(S.me.threats[0].arrivesAt), '.') : '',
    winner ? h('div', { class: 'winner-banner' }, icon('s-trophy'), ' ', winnerName(winner), ' har vunnit säsongen. ',
      h('button', { class: 'link', onclick: () => switchTab('stones') }, 'Se ställningen')) : '',
    h('nav', { class: 'tabs' }, tabs.map(([k, label]) =>
      h('button', { class: S.tab === k ? 'active' : '', onclick: () => switchTab(k) }, label))),
    h('main', { class: 'content' }, renderTab()));
  window.scrollTo(0, scrollY);
}

async function switchTab(tab) {
  S.tab = tab;
  S.report = null;
  if (tab === 'map') {
    if (!S.mapCenter) S.mapCenter = { x: S.v.village.x, y: S.v.village.y };
    await loadMap().catch((e) => toast(e.message, true));
  }
  if (tab === 'reports') await loadReports().catch((e) => toast(e.message, true));
  if (tab === 'ranking') await loadRanking();
  if (tab === 'messages') { S.message = null; await loadMessages().catch((e) => toast(e.message, true)); }
  if (tab === 'alliance') await loadAlliance().catch((e) => toast(e.message, true));
  if (tab === 'stones') await loadGlory().catch((e) => toast(e.message, true));
  if (tab === 'troops') await loadHero().catch((e) => toast(e.message, true));
  if (tab === 'overview') await loadOverview().catch((e) => toast(e.message, true));
  renderGame();
}

function renderTab() {
  switch (S.tab) {
    case 'troops': return renderTroops();
    case 'map': return renderMap();
    case 'reports': return renderReports();
    case 'ranking': return renderRanking();
    case 'messages': return renderMessages();
    case 'alliance': return renderAlliance();
    case 'stones': return renderGlory();
    case 'overview': return renderOverview();
    default: return renderVillage();
  }
}

async function logout() {
  await api('POST', '/api/logout').catch(() => {});
  // Reload so no state from this account is left for the next one.
  location.reload();
}

// --- Village ------------------------------------------------------------------------------------

function renderMovements() {
  const moves = S.v.movements;
  if (!moves.length) return null;
  return h('section', { class: 'panel' },
    h('h2', {}, 'Förflyttningar'),
    h('table', { class: 'list' },
      h('tbody', {}, moves.map((m) => {
        const hostile = m.direction === 'in' && ['attack', 'raid', 'scout'].includes(m.kind);
        const label = m.direction === 'in'
          ? `${KIND_NAME[m.kind]} från ${placeName(m.from)}`
          : `${KIND_NAME[m.kind]} till ${placeName(m.to)}`;
        return h('tr', { class: hostile ? 'danger' : '' },
          h('td', {}, hostile ? [icon('s-threat'), ' '] : m.direction === 'in' ? '← ' : '→ ', label),
          h('td', {}, m.units && !m.units.merchants ? unitList(m.units) : m.units?.merchants ? `${m.units.merchants} köpmän` : hostile ? 'okänd styrka' : ''),
          h('td', {}, m.cargo && Object.values(m.cargo).some((n) => n > 0)
            ? h('span', { class: 'cost' }, Object.entries(m.cargo).filter(([, n]) => n > 0).map(([r, n]) => h('span', {}, RES_ICON[r], ' ', fmtNum(n))))
            : ''),
          h('td', { class: 'right' }, countdown(m.arrivesAt)));
      }))));
}

function renderVillage() {
  const v = S.v;
  const queue = v.buildQueue;
  const queueFull = queue.length >= v.buildQueueMax;
  const bonus = v.village.terrainBonus;

  return [
    h('section', { class: 'village-head' },
      S.renaming ? renderRename() : h('h1', {}, v.village.name,
        h('button', { class: 'link small', onclick: () => { S.renaming = true; renderGame(); document.querySelector('.rename input')?.select(); }, title: 'Byt namn' }, '✎')),
      h('p', { class: 'muted' },
        `(${v.village.x}|${v.village.y}) · ${v.village.terrainName}`,
        bonus ? ` · +15 % ${S.rules.resources.find((r) => r.key === bonus).name.toLowerCase()}` : '',
        ` · Rykte ${v.village.renown}`,
        v.village.coastal ? [' · ', icon('b-harbor'), ` Vid vatten${v.village.seaSpeed > 1 ? ` (långskepp +${Math.round((v.village.seaSpeed - 1) * 100)} %)` : ''}`] : '',
        v.village.isCapital ? ' · ★ Huvudgård' : ` · Lojalitet ${v.village.loyalty} %`,
        ` · Byar ${v.slots.used}/${v.slots.allowed}`,
        v.upkeep > 0 ? ` · Trupperna äter ${fmtNum(v.upkeep)} föda/h` : '')),
    renderVillageScene(),
    renderQuests(),
    queue.length
      ? h('section', { class: 'panel' },
        h('h2', {}, `Byggkö (${queue.length}/${v.buildQueueMax})`),
        h('table', { class: 'list' }, h('tbody', {}, queue.map((j, i) =>
          h('tr', {},
            h('td', {}, BUILDING_ICON[j.type], ' ', j.name, ' → nivå ', j.level),
            h('td', { class: 'muted' }, i === 0 ? 'byggs nu' : 'väntar'),
            h('td', { class: 'right' }, countdown(j.endsAt)),
            h('td', { class: 'right' }, i === queue.length - 1
              ? h('button', { class: 'link small', onclick: () => act('POST', `/api/village/${S.vid}/cancel`, { job: j.id }, 'Bygget avbröts. Råvarorna är tillbaka.') }, 'Avbryt')
              : ''))))))
      : null,
    renderMovements(),
    h('section', { class: 'buildings' }, v.buildings.map((b) => {
      const lacks = b.cost && S.rules.resources.some(({ key }) => currentRes(key) + 1e-6 < b.cost[key]);
      const tooBig = b.cost && S.rules.resources.some(({ key }) => b.cost[key] > v.capacity);
      let reason = null;
      if (b.blocked) reason = b.blocked;
      else if (!b.nextLevel) reason = 'Högsta nivå';
      else if (b.missing.length) reason = `Kräver ${b.missing.map((m) => `${m.name} ${m.level}`).join(', ')}`;
      else if (tooBig) reason = 'Bygg ut förrådet först';
      else if (queueFull) reason = 'Byggkön är full';
      return h('article', { class: `building ${b.level === 0 ? 'unbuilt' : ''}`, id: `card-${b.type}` },
        h('header', {},
          h('span', { class: 'bicon' }, BUILDING_ICON[b.type]),
          h('div', {}, h('h3', {}, b.name), h('span', { class: 'level' }, b.level ? `Nivå ${b.level}` : 'Inte byggd'))),
        h('p', { class: 'desc' }, b.desc),
        h('p', { class: 'effect' }, b.level ? b.effect : '', b.nextEffect ? h('span', { class: 'muted' }, b.level ? ' → ' : 'Ger: ', b.nextEffect) : ''),
        b.cost ? h('div', { class: 'costline' }, costRow(b.cost), h('span', { class: 'time' }, icon('s-time'), ' ', fmtDur(b.time))) : null,
        h('button', {
          class: 'primary',
          disabled: !!reason || lacks,
          onclick: () => act('POST', `/api/village/${S.vid}/build`, { type: b.type }, `${b.name} nivå ${b.nextLevel} påbörjad.`),
        }, reason || (lacks ? 'För lite råvaror' : b.level ? `Bygg ut till nivå ${b.nextLevel}` : 'Bygg')));
    })),
  ];
}

// --- Village scene ------------------------------------------------------------------------------
// An isometric picture of the steading (public/gfx, made by tools/make-buildings.py). Every built
// building stands on its own plot and changes look at levels 5 and 10. Plots are ground points in the
// 1000x640 scene; layer decides what is drawn in front of the palisade.

const SCENE_SPOTS = {
  thing: [500, 222, 'inner', 45], smithy: [362, 300, 'inner', 62], storehouse: [640, 292, 'inner', 70],
  hall: [500, 362, 'inner', 66], yard: [372, 410, 'inner', 35], stable: [640, 402, 'inner', 55],
  cellar: [432, 452, 'inner', 35], market: [590, 425, 'inner', 45],
  lumber: [88, 350, 'back', 50], mine: [912, 350, 'back', 60],
  quarry: [318, 492, 'front', 55], farm: [680, 492, 'front', 40], harbor: [858, 462, 'front', 50],
};
// Where smoke rises, relative to the plot, per stage.
const SMOKE = { hall: [[0, -50], [0, -59], [0, -69]], smithy: [[24, -47], [32, -48], [41, -50]] };
const stageOf = (level) => (level >= 10 ? 3 : level >= 5 ? 2 : 1);

function svgEl(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c) el.append(c);
  return el;
}

function showCard(type) {
  const card = document.getElementById(`card-${type}`);
  if (!card) return;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  card.classList.remove('flash');
  void card.offsetWidth; // restart the animation
  card.classList.add('flash');
}

function sceneButton(g, type, label) {
  g.setAttribute('tabindex', 0);
  g.setAttribute('role', 'button');
  g.setAttribute('aria-label', label);
  g.prepend(svgEl('title', {}, label));
  g.addEventListener('click', () => showCard(type));
  g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showCard(type); } });
  return g;
}

function badge(x, y, level) {
  return svgEl('g', { class: 'badge' },
    svgEl('path', { d: `M${x - 11} ${y - 12} h22 v10 q0 9 -11 13 q-11 -4 -11 -13 Z` }),
    svgEl('text', { x, y: y + 1, 'text-anchor': 'middle' }, String(level)));
}

// A village on the map: a small longhouse that grows with the village's renown, with a flag in the
// colour of what it is to you (own, your fellowship, pact, war or anyone else).
function mapVillage(v) {
  const stage = v.renown >= 120 ? 3 : v.renown >= 40 ? 2 : 1;
  const flag = v.userId === S.me.id ? 'own' : v.relation === 'war' ? 'war' : v.relation === 'pact' ? 'pact'
    : S.me.alliance && v.allianceId === S.me.alliance.id ? 'ally' : 'other';
  return svgEl('svg', { class: `ic mv ${flag}`, viewBox: '-76 -108 152 132', 'aria-hidden': 'true' },
    svgEl('use', { href: `/gfx/buildings.svg#bld-hall-${stage}`, x: -130, y: -200, width: 260, height: 270 }),
    svgEl('path', { class: 'pole', d: 'M58 8 V-96' }),
    svgEl('path', { class: 'flag', d: 'M58 -96 h30 l-8 11 l8 11 h-30 Z' }),
    v.capital ? svgEl('circle', { class: 'crown', cx: 58, cy: -100, r: 12 }) : null);
}

// Season by the player's calendar: winter Dec-Feb, autumn Sep-Nov, summer otherwise.
function seasonNow() {
  const m = new Date().getMonth();
  return m === 11 || m <= 1 ? 'winter' : m >= 8 ? 'autumn' : 'summer';
}
const calmMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Small seeded random, so a village's people walk the same routes after every redraw.
function seeded(seed) {
  let x = seed >>> 0 || 1;
  return () => ((x = Math.imul(x ^ (x >>> 15), 2246822507) ^ Math.imul(x ^ (x >>> 13), 3266489909)) >>> 0) / 4294967296;
}

// Roads in scene coordinates (see tools/make-buildings.py): from the hall to the gate and the corners.
const ROADS = ['M500 360 L500 585', 'M500 360 Q330 330 120 345', 'M500 360 Q680 330 900 345', 'M500 360 L500 215'];
const TUNICS = ['#a83d2a', '#3f6fa8', '#6c9a45', '#d9a441', '#7d5a8a', '#e9dcc0'];

function villager(rnd, winter) {
  const tunic = winter ? ['#7d2b1d', '#44515f', '#6e4219', '#456b2a'][Math.floor(rnd() * 4)] : TUNICS[Math.floor(rnd() * TUNICS.length)];
  const path = ROADS[Math.floor(rnd() * ROADS.length)];
  const dur = 18 + rnd() * 22;
  const back = rnd() < .5;
  return svgEl('g', { class: 'walker' }, svgEl('g', { transform: 'scale(1.35)' },
    svgEl('ellipse', { cx: 0, cy: 0, rx: 4, ry: 1.6, class: 'shade' }),
    svgEl('path', { d: 'M-3 0 L-2.5 -9 Q0 -11 2.5 -9 L3 0 Z', fill: tunic, stroke: '#24180e', 'stroke-width': .8 }),
    svgEl('circle', { cx: 0, cy: -12.5, r: 2.6, fill: '#e8c39e', stroke: '#24180e', 'stroke-width': .8 }),
    winter ? svgEl('path', { d: 'M-2.8 -13.5 Q0 -17 2.8 -13.5 Z', fill: '#6e4219' }) : null),
    svgEl('animateMotion', { path, dur: `${dur.toFixed(1)}s`, begin: `-${(rnd() * dur).toFixed(1)}s`, repeatCount: 'indefinite', keyPoints: back ? '0;1;1;0;0' : '1;0;0;1;1', keyTimes: '0;.45;.5;.95;1', calcMode: 'linear' }));
}

function bird(rnd) {
  const y = 30 + rnd() * 70, dur = 30 + rnd() * 25;
  return svgEl('path', { class: 'bird', d: 'M-6 0 Q-3 -4 0 0 Q3 -4 6 0' },
    svgEl('animateMotion', { path: `M-40 ${y.toFixed(0)} q260 ${(-30 + rnd() * 60).toFixed(0)} 520 0 t560 0`, dur: `${dur.toFixed(0)}s`, begin: `-${(rnd() * dur).toFixed(0)}s`, repeatCount: 'indefinite' }));
}

function torch(x, y) {
  return svgEl('g', { class: 'torch' },
    svgEl('circle', { cx: x, cy: y - 14, r: 22, fill: 'url(#glow)' }),
    svgEl('path', { d: `M${x} ${y} V${y - 12}`, stroke: '#3a2614', 'stroke-width': 2.4 }),
    svgEl('path', { d: `M${x} ${y - 21} q4 5 0 9 q-4 -4 0 -9 Z`, fill: '#ffb347' },
      svgEl('animate', { attributeName: 'opacity', values: '1;.6;.95;.7;1', dur: '1.3s', repeatCount: 'indefinite' })));
}

function snowfall(rnd) {
  return svgEl('g', { class: 'snow' }, Array.from({ length: 70 }, () => {
    const x = rnd() * 1000, dur = 7 + rnd() * 8, r = .8 + rnd() * 1.8;
    return svgEl('circle', { cx: x.toFixed(0), cy: -10, r: r.toFixed(1) },
      svgEl('animate', { attributeName: 'cy', from: -10, to: 650, dur: `${dur.toFixed(1)}s`, begin: `-${(rnd() * dur).toFixed(1)}s`, repeatCount: 'indefinite' }),
      svgEl('animate', { attributeName: 'cx', values: `${x.toFixed(0)};${(x + 12).toFixed(0)};${(x - 6).toFixed(0)};${x.toFixed(0)}`, dur: `${(dur * .8).toFixed(1)}s`, repeatCount: 'indefinite' }));
  }));
}

// The scene is kept between redraws while nothing in it changes, so people keep walking.
let sceneCache = { key: null, node: null };

function renderVillageScene() {
  const v = S.v;
  const busy = new Set(v.buildQueue.map((j) => j.type));
  const coast = !!v.village.coastal;
  const hour = new Date().getHours();
  const light = hour >= 22 || hour < 5 ? 'night' : hour >= 19 || hour < 7 ? 'dusk' : 'day';
  const season = seasonNow();
  const winter = season === 'winter';
  const people = Math.max(2, Math.min(12, Math.round(v.village.renown / 12)));
  const key = JSON.stringify([v.village.id, v.buildings.map((b) => b.level), [...busy], coast, light, season, people]);
  if (sceneCache.key === key && sceneCache.node) return sceneCache.node;
  const sheet = `/gfx/buildings${winter ? '-winter' : ''}.svg`;
  const rnd = seeded(v.village.id * 7919);
  const layers = { back: [], inner: [], front: [] };
  for (const b of v.buildings) {
    const spot = SCENE_SPOTS[b.type];
    if (!spot || !(b.level > 0 || busy.has(b.type))) continue;
    const [x, y, layer, height] = spot;
    const stage = stageOf(Math.max(1, b.level));
    const label = `${b.name}${b.level ? `, nivå ${b.level}` : ''}${busy.has(b.type) ? ' (byggs)' : ''}`;
    const g = svgEl('g', { class: `spot${b.level === 0 ? ' planned' : ''}` },
      svgEl('use', { href: `${sheet}#bld-${b.type}-${stage}`, x: x - 130, y: y - 200, width: 260, height: 270, filter: 'url(#bshadow)' }),
      b.level ? badge(x, y - height - 18, b.level) : null,
      busy.has(b.type) ? svgEl('use', { href: '/icons.svg#b-smithy', x: x + 16, y: y - height - 34, width: 24, height: 24, class: 'hammer' }) : null,
      b.level && SMOKE[b.type] ? svgEl('g', { class: 'smoke' }, [0, 1, 2].map((q) => {
        const [dx, dy] = SMOKE[b.type][stage - 1];
        return svgEl('circle', { cx: x + dx, cy: y + dy, r: 5 + q, class: `puff p${q}` });
      })) : null);
    layers[layer].push([y, sceneButton(g, b.type, label)]);
  }
  const wall = v.buildings.find((b) => b.type === 'wall');
  const wallStage = wall?.level ? stageOf(wall.level) : 0;
  const wallLabel = `Palissad, nivå ${wall?.level ?? 0}`;
  const sorted = (list) => list.sort((a, b) => a[0] - b[0]).map(([, g]) => g);
  const lit = light !== 'day';
  const node = h('section', { class: `scene ${light} ${season}` },
    svgEl('svg', { viewBox: '0 0 1000 640', class: 'scene-svg', role: 'group', 'aria-label': `Bild av ${v.village.name}` },
      svgEl('defs', {},
        svgEl('filter', { id: 'bshadow', x: '-30%', y: '-30%', width: '160%', height: '160%' },
          svgEl('feDropShadow', { dx: -5, dy: 3, stdDeviation: 2.5, 'flood-color': '#1a1208', 'flood-opacity': .38 })),
        svgEl('radialGradient', { id: 'glow' },
          svgEl('stop', { offset: 0, 'stop-color': '#ffcf7a', 'stop-opacity': .75 }), svgEl('stop', { offset: 1, 'stop-color': '#ff9a3a', 'stop-opacity': 0 }))),
      svgEl('image', { href: `/gfx/village-iso-${coast ? 'coast' : 'inland'}-${season}.svg`, x: 0, y: 0, width: 1000, height: 640 }),
      calmMotion() ? null : svgEl('g', { class: 'birds' }, winter ? [] : Array.from({ length: 3 }, () => bird(rnd))),
      sorted(layers.back),
      wallStage ? svgEl('use', { href: `${sheet}#wall-back-${wallStage}`, x: 0, y: 0, width: 1000, height: 640, class: 'wall' }) : null,
      calmMotion() ? null : svgEl('g', { class: 'people' }, Array.from({ length: people }, () => villager(rnd, winter))),
      sorted(layers.inner),
      wallStage ? sceneButton(svgEl('g', { class: 'spot wall' },
        svgEl('use', { href: `${sheet}#wall-front-${wallStage}`, x: 0, y: 0, width: 1000, height: 640 }),
        badge(500, 510 - [0, 58, 64, 84][wallStage], wall.level)), 'wall', wallLabel) : null,
      sorted(layers.front),
      svgEl('rect', { class: 'tint', x: 0, y: 0, width: 1000, height: 640 }),
      lit ? svgEl('g', { class: 'lights' }, torch(466, 512), torch(534, 512), torch(462, 392), wallStage ? null : torch(500, 250)) : null,
      winter && !calmMotion() ? snowfall(rnd) : null));
  sceneCache = { key, node };
  return node;
}

function renderRename() {
  const input = h('input', { value: S.v.village.name, maxlength: 30, required: true, 'aria-label': 'Byns namn' });
  const cancel = () => { S.renaming = false; renderGame(); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel(); });
  return h('form', {
    class: 'rename row',
    onsubmit: async (e) => {
      e.preventDefault();
      if (input.value.trim() === S.v.village.name) return cancel();
      S.renaming = false;
      if (!(await act('POST', `/api/village/${S.vid}/rename`, { name: input.value }, 'Byn har fått nytt namn.'))) { S.renaming = true; renderGame(); }
    },
  }, input, h('button', { class: 'primary' }, 'Spara'), h('button', { type: 'button', class: 'link', onclick: cancel }, 'Avbryt'));
}

// A short list of first goals for new players. Hidden for good once dismissed or done.
function renderQuests() {
  if (localStorage.getItem('rr_quests_hidden') === '1') return null;
  const lvl = Object.fromEntries(S.v.buildings.map((b) => [b.type, b.level]));
  const home = (t) => S.v.units.find((u) => u.type === t)?.home ?? 0;
  const steps = [
    ['Bygg ut skogshuggare, stenbrott och gruva till nivå 2', lvl.lumber >= 2 && lvl.quarry >= 2 && lvl.mine >= 2],
    ['Bygg ut gården till nivå 3, så att det finns föda för trupper', lvl.farm >= 3],
    ['Bygg ut förrådet till nivå 3', lvl.storehouse >= 3],
    ['Bygg en övningsplats och träna några krigare', lvl.yard >= 1 && S.v.units.some((u) => u.type !== 'settler' && u.home > 0)],
    ['Bygg en palissad som skydd', lvl.wall >= 1],
    ['Skicka kämpen med i en strid så att den får erfarenhet (fliken Trupper)', (S.hero?.xp ?? 0) > 0 || lvl.wall >= 5],
    [['Spana på ett rövarläger (', icon('m-camp'), ' på kartan) och plundra det'], home('scout') > 0 || lvl.wall >= 3],
    ['Bygg en marknad och handla med grannar', lvl.market >= 1],
    ['Bygg Tingshuset till nivå 5 på huvudgården: då får du grunda en ny by', S.v.slots.allowed > 1],
  ];
  const open = steps.filter(([, done]) => !done);
  if (!open.length) return null;
  return h('section', { class: 'panel quests' },
    h('div', { class: 'report-nav' },
      h('h2', {}, `Första stegen (${steps.length - open.length}/${steps.length})`),
      h('button', { class: 'link small', onclick: () => { localStorage.setItem('rr_quests_hidden', '1'); renderGame(); } }, 'Dölj')),
    h('ul', {}, open.slice(0, 3).map(([text]) => h('li', {}, text))));
}

// --- Troops -------------------------------------------------------------------------------------

function renderTroops() {
  const v = S.v;
  const rows = v.units.filter((u) => u.type !== 'hero').map((u) => {
    const input = h('input', { type: 'number', min: 1, step: 1, value: 1, class: 'num', 'aria-label': `Antal ${u.name.toLowerCase()}` });
    const max = Math.floor(Math.min(...S.rules.resources.map(({ key }) => currentRes(key) / u.cost[key])));
    const locked = u.missing.length > 0;
    return h('tr', { class: locked ? 'locked' : '' },
      h('td', {}, h('strong', {}, UNIT_ICON[u.type], ' ', u.name), h('div', { class: 'muted small' }, u.desc)),
      h('td', { class: 'stats' }, stat('s-atk', u.atk, 'Anfall'), stat('s-def', u.def, 'Försvar'), stat('s-speed', u.speed, 'Fart'), stat('s-carry', u.carry, 'Bär'), stat('res-food', u.upkeep, 'Äter')),
      h('td', { class: 'right home' }, h('span', { class: 'cardlabel' }, 'Hemma: '), h('strong', {}, fmtNum(u.home))),
      h('td', {}, costRow(u.cost), h('div', { class: 'muted small' }, icon('s-time'), ' ', fmtDur(u.time), ' per st')),
      h('td', {}, locked
        ? h('span', { class: 'muted small' }, 'Kräver ', u.missing.map((m) => `${m.name} ${m.level}`).join(', '))
        : h('div', { class: 'train' },
          input,
          h('button', { class: 'link small', onclick: () => (input.value = Math.max(1, max)) }, `max ${Math.max(0, max)}`),
          h('button', {
            class: 'primary',
            onclick: () => {
              const count = Math.floor(Number(input.value));
              if (!(count >= 1)) return toast('Ange hur många som ska tränas.', true);
              return act('POST', `/api/village/${S.vid}/train`, { type: u.type, count }, (out) => `${out?.count ?? count} ${u.name.toLowerCase()} i träning.`);
            },
          }, 'Träna'))));
  });

  return [
    renderHero(),
    h('section', { class: 'panel' },
      h('h2', {}, 'Trupper'),
      h('p', { class: 'muted small' }, icon('s-atk'), ' Anfall · ', icon('s-def'), ' Försvar · ', icon('s-speed'), ' Fart (rutor/h före hastighet) · ', icon('s-carry'), ' Bär · ', icon('res-food'), ' Äter föda/h'),
      h('table', { class: 'list units' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Trupp'), h('th', {}, 'Egenskaper'), h('th', { class: 'right' }, 'Hemma'), h('th', {}, 'Kostnad'), h('th', {}, 'Träna'))),
        h('tbody', {}, rows))),
    v.trainQueue.length
      ? h('section', { class: 'panel' },
        h('h2', {}, 'Träning'),
        h('table', { class: 'list' }, h('tbody', {}, v.trainQueue.map((j) =>
          h('tr', {},
            h('td', {}, UNIT_ICON[j.type], ' ', j.type === 'hero' ? 'Kämpen väcks' : `${j.remaining} × ${j.name}`),
            h('td', {}, 'nästa om ', countdown(j.nextAt)),
            h('td', { class: 'right' }, 'klart om ', countdown(j.endsAt)))))))
      : null,
    renderMovements(),
    v.guests.length
      ? h('section', { class: 'panel' },
        h('h2', {}, 'Förstärkning i byn'),
        h('table', { class: 'list' }, h('tbody', {}, v.guests.map((g) =>
          h('tr', {},
            h('td', {}, placeName(g.home)),
            h('td', {}, unitList(g.units)),
            h('td', { class: 'right' }, h('button', { class: 'link small', onclick: () => act('POST', '/api/troops/return', { station: S.vid, home: g.home.id }, 'Förstärkningen skickades hem.') }, 'Skicka hem')))))))
      : null,
    v.abroad.length
      ? h('section', { class: 'panel' },
        h('h2', {}, 'Egna trupper i andra byar'),
        h('table', { class: 'list' }, h('tbody', {}, v.abroad.map((a) =>
          h('tr', {},
            h('td', {}, placeName(a.station)),
            h('td', {}, unitList(a.units)),
            h('td', { class: 'right' }, h('button', { class: 'link small', onclick: () => act('POST', '/api/troops/return', { station: a.station.id, home: S.vid }, 'Trupperna är på väg hem.') }, 'Kalla hem')))))))
      : null,
  ];
}

// --- Map ----------------------------------------------------------------------------------------

function renderMap() {
  const m = S.map;
  if (!m) return h('p', {}, 'Laddar karta…');
  const size = m.radius * 2 + 1;
  const move = (dx, dy) => async () => {
    S.mapCenter = { x: clampMap(m.cx + dx), y: clampMap(m.cy + dy) };
    await loadMap();
    renderGame();
  };
  const R = S.rules.mapRadius;
  const xIn = h('input', { type: 'number', value: m.cx, min: -R, max: R, class: 'num', 'aria-label': 'x' });
  const yIn = h('input', { type: 'number', value: m.cy, min: -R, max: R, class: 'num', 'aria-label': 'y' });

  const grid = h('div', { class: 'map' },
    m.tiles.map((t) => {
      const v = t.village;
      let cls = `tile t-${t.terrain}${(Math.imul(t.x, 73856093) ^ Math.imul(t.y, 19349663)) & 4 ? ' alt' : ''}`;
      if (v) cls += v.userId === S.me.id ? ' own' : v.camp || (v.stone && !v.userId) ? ' camp' : S.me.alliance && v.allianceId === S.me.alliance.id ? ' ally' : ' player';
      if (v?.stone) cls += ' stone';
      if (v?.relation) cls += v.relation === 'war' ? ' war' : ' pact';
      if (S.selected && S.selected.x === t.x && S.selected.y === t.y) cls += ' sel';
      const title = v ? `${v.name} (${t.x}|${t.y})${v.owner ? ` · ${v.owner}` : ''}${v.capital ? ' · huvudgård' : ''}` : `${S.rules.terrain[t.terrain]?.name ?? ''} (${t.x}|${t.y})`;
      const mark = !v ? '' : v.stone || v.camp ? icon(v.stone ? 'm-stone' : 'm-camp') : mapVillage(v);
      return h('button', {
        class: cls, title, 'aria-label': title, disabled: t.terrain === 'void',
        onclick: () => {
          S.selected = t;
          renderGame();
          // On narrow screens the tile panel sits below the map: bring it into view.
          if (window.matchMedia('(max-width: 860px)').matches) document.querySelector('.tile-info')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
      }, mark);
    }));
  // Set through the CSSOM: the content security policy blocks inline style attributes.
  grid.style.gridTemplateColumns = `repeat(${size}, 1fr)`;

  return h('div', { class: 'map-layout' },
    h('section', {},
      h('div', { class: 'map-controls' },
        h('button', { onclick: move(-5, 0) }, '◀'), h('button', { onclick: move(0, 5) }, '▲'),
        h('button', { onclick: move(0, -5) }, '▼'), h('button', { onclick: move(5, 0) }, '▶'),
        h('form', {
          class: 'goto',
          onsubmit: async (e) => {
            e.preventDefault();
            S.mapCenter = { x: clampMap(xIn.value), y: clampMap(yIn.value) };
            await loadMap();
            renderGame();
          },
        }, 'x ', xIn, ' y ', yIn, h('button', {}, 'Gå')),
        h('button', { class: 'link', onclick: async () => { S.mapCenter = { x: S.v.village.x, y: S.v.village.y }; await loadMap(); renderGame(); } }, 'Min by')),
      grid,
      h('p', { class: 'legend muted small' },
        'Flagga: ', h('span', { class: 'fl own' }), ' din by ', h('span', { class: 'fl ally' }), ' ditt fölag ', h('span', { class: 'fl pact' }), ' förbund ', h('span', { class: 'fl war' }), ' krig ', h('span', { class: 'fl other' }), ' andra · guldknapp: huvudgård · husets storlek visar byns rykte · ', icon('m-camp'), ' rövarläger · ', icon('m-stone'), ' runsten · ',
        h('span', { class: 'sw t-meadow' }), ' äng ', h('span', { class: 'sw t-forest' }), ' skog ',
        h('span', { class: 'sw t-hills' }), ' kullar ', h('span', { class: 'sw t-mountain' }), ' fjäll ',
        h('span', { class: 'sw t-lake' }), ' sjö')),
    h('aside', { class: 'panel tile-info' }, renderTileInfo()));
}

function travelMs(tilesPerHour, target) {
  const d = Math.hypot(target.x - S.v.village.x, target.y - S.v.village.y);
  // Longships: faster between two places by the water (seaSpeed already includes the harbour level).
  const sea = target.coastal && S.v.village.coastal ? S.v.village.seaSpeed : 1;
  return Math.max(1000, Math.round((d / (tilesPerHour * sea)) * 3600_000 / S.rules.speed));
}

function renderTileInfo() {
  const t = S.selected;
  if (!t) return h('p', { class: 'muted' }, 'Klicka på en ruta på kartan.');
  const terr = S.rules.terrain[t.terrain];
  const v = t.village;
  const dist = Math.hypot(t.x - S.v.village.x, t.y - S.v.village.y);
  const head = [
    h('h2', {}, v ? v.name : terr?.name ?? 'Okänt'),
    h('p', { class: 'muted' }, `(${t.x}|${t.y}) · ${terr?.name ?? ''} · ${dist.toFixed(1)} rutor bort`),
    t.coastal ? h('p', { class: 'muted small' }, icon('b-harbor'), ' Vid vatten', S.v.village.coastal && S.v.village.seaSpeed > 1 ? `: dina långskepp tar dig hit ${Math.round((S.v.village.seaSpeed - 1) * 100)} % snabbare.` : S.v.village.coastal ? '. Bygg en hamn för att segla hit snabbare.' : '.') : null,
  ];
  if (!v) {
    return [...head, h('p', {}, t.terrain === 'lake' ? 'Öppet vatten.' : 'Obebott land.'),
      terr?.bonus ? h('p', { class: 'muted small' }, `En by här skulle få +15 % ${S.rules.resources.find((r) => r.key === terr.bonus).name.toLowerCase()}.`) : null,
      t.terrain !== 'lake' && t.terrain !== 'void' ? renderSettleForm(t) : null];
  }
  const own = v.userId === S.me.id;
  if (v.stone) return renderStoneInfo(t, head, own);
  const info = v.camp
    ? [h('p', {}, `Rövarläger av styrka ${'★'.repeat(v.camp)}. Laglösa krigare som vaktar stulet gods. Deras trupper återhämtar sig med tiden.`),
      S.rules.campUnits?.[v.camp] ? h('p', { class: 'muted small' }, 'Vaktas fullt utvilat av ungefär: ', unitList(S.rules.campUnits[v.camp]), '. Spana först för att se hur många som finns kvar.') : null]
    : h('p', {}, own ? (v.capital ? 'Din huvudgård.' : 'Din by.') : `Hövding: ${v.owner}${v.alliance ? ` [${v.alliance}]` : ''} (${S.rules.clans[v.clan]?.name ?? ''}) · Rykte ${v.renown}${v.capital ? ' · Huvudgård (kan inte erövras)' : ''}`);
  if (own) {
    return [...head, info, v.id !== S.vid ? renderSendForm(t, true) : null, v.id !== S.vid ? renderTradeForm(t) : null,
      v.id !== S.vid ? h('button', { class: 'link', onclick: () => { S.vid = v.id; S.tab = 'village'; S.renaming = false; refresh(true); } }, 'Gå till byn') : null];
  }
  const ally = S.me.alliance && v.allianceId === S.me.alliance.id;
  return [...head, info,
    v.owner ? h('button', { class: 'link small', onclick: () => compose(v.owner) }, `Skriv till ${v.owner}`) : null,
    renderSendForm(t, ally), v.camp ? null : renderTradeForm(t)];
}

function renderSendForm(t, friendly = false) {
  const units = S.v.units.filter((u) => u.home > 0 && u.type !== 'settler');
  if (!units.length) return h('p', { class: 'muted' }, 'Du har inga trupper hemma att skicka.');
  const inputs = {};
  const eta = h('p', { class: 'muted small' }, '');
  const kind = friendly
    ? h('select', {}, h('option', { value: 'reinforce' }, 'Förstärk (stanna och försvara)'))
    : h('select', {},
      h('option', { value: 'raid' }, 'Plundra (strid kort, ta byte)'),
      h('option', { value: 'attack' }, 'Anfall (strid till sista man; jarlar sänker lojaliteten)'),
      h('option', { value: 'scout' }, 'Spana (endast spejare)'),
      t.village.camp || !t.village.userId ? null : h('option', { value: 'reinforce' }, 'Förstärk (stanna och försvara)'));
  const update = () => {
    const chosen = Object.entries(inputs).filter(([, i]) => Number(i.value) > 0).map(([k]) => k);
    if (!chosen.length) { eta.textContent = 'Välj trupper.'; return; }
    const clan = S.rules.clans[S.me.clan];
    const speed = Math.min(...chosen.map((k) => S.rules.units[k].speed)) * (clan.speed || 1);
    const ms = travelMs(speed, t);
    eta.textContent = `Framme om ${fmtDur(ms)} (kl. ${new Date(Date.now() + ms).toLocaleTimeString('sv-SE')}).`;
  };
  const rows = units.map((u) => {
    inputs[u.type] = h('input', { type: 'number', min: 0, max: u.home, value: 0, class: 'num', oninput: update });
    return h('label', { class: 'unit-pick' }, h('span', {}, UNIT_ICON[u.type], ' ', u.name), inputs[u.type],
      h('button', { type: 'button', class: 'link small', onclick: () => { inputs[u.type].value = u.home; update(); } }, `/${u.home}`));
  });
  update();
  return h('form', {
    class: 'send',
    onsubmit: async (e) => {
      e.preventDefault();
      const payload = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, Math.floor(Number(i.value) || 0)]));
      const out = await act('POST', `/api/village/${S.vid}/send`, { x: t.x, y: t.y, kind: kind.value, units: payload });
      if (out) toast(`Trupperna är på väg. Framme ${fmtTime(out.arrivesAt)}.`);
    },
  }, h('h3', {}, 'Skicka trupper'), rows, kind, eta, h('button', { class: 'primary' }, 'Skicka'));
}

function renderTradeForm(t) {
  const m = S.v.merchants;
  if (!m.total) return h('p', { class: 'muted small' }, 'Bygg en marknad för att skicka råvaror.');
  const inputs = {};
  const need = h('p', { class: 'muted small' });
  const sendBtn = h('button', {}, 'Skicka köpmän');
  const update = () => {
    const amounts = Object.entries(inputs).map(([k, i]) => [k, Math.floor(Number(i.value) || 0)]);
    const total = amounts.reduce((s, [, n]) => s + Math.max(0, n), 0);
    const merchants = Math.ceil(total / m.carry);
    const short = amounts.find(([k, n]) => n > currentRes(k));
    let problem = null;
    if (amounts.some(([, n]) => n < 0)) problem = 'Mängderna kan inte vara negativa.';
    else if (total === 0) problem = 'Ange vad som ska skickas.';
    else if (short) problem = `Du har bara ${fmtNum(currentRes(short[0]))} ${S.rules.resources.find((r) => r.key === short[0]).name.toLowerCase()}.`;
    else if (merchants > m.free) problem = `Det behövs ${merchants} köpmän, men bara ${m.free} är lediga (${m.carry} var).`;
    need.textContent = problem
      ?? `${merchants} av ${m.free} lediga köpmän behövs (${m.carry} var). Restid ${fmtDur(travelMs(S.rules.merchantSpeed * (S.rules.clans[S.me.clan].speed || 1), t))}.`;
    need.classList.toggle('lackline', !!problem && total > 0);
    sendBtn.disabled = !!problem;
  };
  const rows = S.rules.resources.map(({ key, name }) => {
    inputs[key] = h('input', { type: 'number', min: 0, step: 1, value: 0, class: 'num', oninput: update });
    return h('label', { class: 'unit-pick' }, h('span', {}, RES_ICON[key], ' ', name), inputs[key],
      h('button', { type: 'button', class: 'link small', onclick: () => { inputs[key].value = Math.min(Math.floor(currentRes(key)), m.free * m.carry); update(); } }, 'max'));
  });
  update();
  return h('form', {
    class: 'send',
    onsubmit: async (e) => {
      e.preventDefault();
      const resources = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, Math.floor(Number(i.value) || 0)]));
      await act('POST', `/api/village/${S.vid}/trade`, { x: t.x, y: t.y, resources }, 'Köpmännen är på väg.');
    },
  }, h('h3', {}, 'Skicka råvaror'), rows, need, sendBtn);
}

// --- Reports ------------------------------------------------------------------------------------

function renderReports() {
  if (S.report) return renderReport(S.report);
  const list = S.reports || [];
  if (!list.length) return h('section', { class: 'panel' }, h('h2', {}, 'Rapporter'), h('p', { class: 'muted' }, 'Inga rapporter än.'));
  return h('section', { class: 'panel' },
    h('h2', {}, 'Rapporter'),
    h('table', { class: 'list' }, h('tbody', {}, list.map((r) =>
      h('tr', { class: r.read ? 'clickable' : 'clickable unread', onclick: () => openReport(r.id) },
        h('td', {}, r.title),
        h('td', { class: 'right muted' }, fmtTime(r.created_at)))))));
}

async function openReport(id) {
  try {
    S.report = await api('GET', `/api/reports/${id}`);
    // To know whether an invitation can still be answered.
    if (S.report.kind === 'alliance' && S.report.body.alliance?.id) await loadAlliance().catch(() => {});
    renderGame();
    loadMe().then(() => renderGame());
  } catch (e) {
    toast(e.message, true);
  }
}

function unitTable(rows) {
  const types = S.rules.unitOrder;
  return h('table', { class: 'list battle' },
    h('thead', {}, h('tr', {}, h('th', {}, ''), types.map((t) => h('th', { title: S.rules.units[t].name }, UNIT_ICON[t], h('span', { class: 'uname' }, S.rules.units[t].name))))),
    h('tbody', {}, rows.map(([label, units]) =>
      h('tr', {}, h('td', {}, label), types.map((t) => h('td', {}, units ? fmtNum(units[t] || 0) : '?'))))));
}

function resLine(res) {
  return h('span', { class: 'cost' }, S.rules.resources.map(({ key }) => h('span', {}, RES_ICON[key], ' ', fmtNum(res?.[key] || 0))));
}

function renderReport(r) {
  const b = r.body;
  const back = r.shared
    ? h('button', { class: 'link', onclick: () => { S.sharedReport = null; renderGame(); } }, '← Fölagets rapporter')
    : h('button', { class: 'link', onclick: () => { S.report = null; loadReports().then(renderGame); } }, '← Alla rapporter');
  const del = r.shared ? h('span', { class: 'muted small' }, `Rapport från ${r.member}`)
    : h('button', { class: 'link', onclick: async () => { await api('DELETE', `/api/reports/${r.id}`); S.report = null; await loadReports(); renderGame(); } }, 'Radera');
  const parts = [h('div', { class: 'report-nav' }, back, del), h('h2', {}, r.title), h('p', { class: 'muted' }, fmtTime(r.created_at))];

  if (r.kind === 'battle') {
    parts.push(
      h('p', {}, b.mode === 'raid' ? 'Plundring' : 'Anfall', ` · anfallsstyrka ${fmtNum(b.attack)} mot försvar ${fmtNum(b.defense)}`, b.defender.wall ? ` (palissad nivå ${b.defender.wall})` : ''),
      h('h3', {}, 'Anfallare: ', placeName(b.attacker.village)),
      unitTable([['Trupper', b.attacker.units], ['Förluster', b.attacker.lost]]),
      h('h3', {}, 'Försvarare: ', placeName(b.defender.village)),
      unitTable([['Trupper', b.defender.units], ['Förluster', b.defender.lost]]),
      h('p', { class: b.attackerWins ? 'win' : 'loss' }, b.attackerWins ? 'Anfallaren segrade.' : 'Försvararen höll stånd.'),
      b.attackerWins ? h('p', {}, 'Byte: ', resLine(b.loot)) : null,
      b.conquest ? h('p', { class: b.conquest.taken ? 'win' : '' },
        b.conquest.taken
          ? `Jarlen tog över byn${b.conquest.newName ? `, som nu heter ${b.conquest.newName}` : ''}. ${b.conquest.jarlStays ? 'En jarl stannar kvar och styr den. ' : ''}Lojaliteten är nu ${b.conquest.loyalty} %.`
          : b.conquest.reason ?? `Lojaliteten sjönk från ${b.conquest.before} % till ${b.conquest.loyalty} %.`,
        b.conquest.reason && b.conquest.before != null ? ` (${b.conquest.before} % → ${b.conquest.loyalty} %)` : '') : null,
      b.conquest?.lostAbroad ? h('p', {}, 'Byns trupper som var ute gick förlorade med den: ', unitList(b.conquest.lostAbroad)) : null,
      b.conquest?.lostCargo ? h('p', {}, 'Råvaror på väg med byns köpmän gick förlorade: ', resLine(b.conquest.lostCargo)) : null);
  } else if (r.kind === 'scout') {
    parts.push(h('p', {}, `${placeName(b.attacker)} spanade på ${placeName(b.defender)}. Skickade ${b.sent.scout}, förlorade ${b.lost.scout}.`));
    if (b.intel) {
      parts.push(
        h('p', {}, b.intel.capital ? '★ Huvudgård: kan inte erövras.' : b.intel.loyalty != null ? `Lojalitet ${b.intel.loyalty} %` : ''),
        h('h3', {}, 'Råvaror'), h('p', {}, resLine(b.intel.resources)),
        h('h3', {}, 'Trupper i byn'), unitTable([['Antal', b.intel.troops]]),
        h('h3', {}, 'Byggnader'),
        h('p', {}, Object.entries(b.intel.buildings).filter(([, l]) => l > 0).map(([k, l]) => `${S.rules.buildings[k].name} ${l}`).join(' · ')));
    }
  } else if (r.kind === 'reinforce') {
    parts.push(h('p', {}, `Från ${placeName(b.from)} till ${placeName(b.to)}.`), unitTable([['Trupper', b.units]]));
  } else if (r.kind === 'trade') {
    parts.push(h('p', {}, `Från ${placeName(b.from)} till ${placeName(b.to)}: `, resLine(b.cargo)));
    if (b.wasted) parts.push(h('p', { class: 'loss' }, 'Förrådet var fullt. Detta gick förlorat: ', resLine(b.wasted)));
  } else if (r.kind === 'overflow') {
    parts.push(h('p', {}, `${b.what ?? 'Råvaror'} fick inte plats i förrådet i ${placeName(b.village)} och gick förlorade: `, resLine(b.wasted)),
      h('p', { class: 'muted' }, 'Bygg ut förrådet (och jordkällaren för föda) så att mer får plats.'));
  } else if (r.kind === 'turned') {
    parts.push(h('p', {}, `${KIND_NAME[b.kind] ?? 'Förflyttningen'} mot ${placeName(b.to)} vände hem. ${b.reason}`),
      b.units ? unitTable([['Trupper', b.units]]) : null);
  } else if (r.kind === 'conquest') {
    parts.push(h('p', {}, `${b.reason} Förstärkningen därifrån som stod i ${placeName(b.host)} har upplösts.`));
  } else if (r.kind === 'settle') {
    parts.push(h('p', {}, b.founded
      ? `Nybyggare från ${placeName(b.from)} har grundat ${placeName(b.to)}.`
      : `Nybyggarna från ${placeName(b.from)} kunde inte grunda en by på (${b.to.x}|${b.to.y}). ${b.reason} De är på väg hem.`));
  } else if (r.kind === 'alliance') {
    if (b.kicked || (!b.alliance && b.by)) parts.push(h('p', {}, `${b.by} har uteslutit dig ur fölaget.`));
    else if (b.info) parts.push(h('p', {}, `${b.left} lämnade ${b.alliance.name} [${b.alliance.tag}]. ${b.leader === S.me.name ? 'Du' : b.leader} leder nu fölaget.`));
    else if (b.alliance) {
      const pending = S.alliance?.invites?.some((i) => i.id === b.alliance.id);
      const member = S.me.alliance?.id === b.alliance.id;
      parts.push(h('p', {}, `${b.by} bjuder in dig till fölaget ${b.alliance.name} [${b.alliance.tag}]. `,
        pending ? h('button', { class: 'link', onclick: () => switchTab('alliance') }, 'Svara under Fölag')
          : h('span', { class: 'muted' }, member ? 'Du är med i fölaget.' : 'Inbjudan gäller inte längre.')));
    }
  } else if (r.kind === 'diplomacy') {
    if (b.proposal) {
      parts.push(h('p', {}, `${b.proposal.name} [${b.proposal.tag}] vill ingå förbund med ert fölag${b.war ? ' och avsluta kriget' : ''}. Medlemmar i förbundna fölag kan inte anfalla varandra. `),
        h('button', { class: 'link', onclick: () => { S.allianceSub = 'diplomacy'; switchTab('alliance'); } }, 'Svara under Fölag → Diplomati'));
    } else if (b.pact) parts.push(h('p', {}, `Ert fölag har nu förbund med ${b.pact.name} [${b.pact.tag}]. Ni kan inte anfalla varandra.`));
    else if (b.war) parts.push(h('p', {}, b.declared ? `Ert fölag har förklarat krig mot ${b.war.name} [${b.war.tag}].` : `${b.war.name} [${b.war.tag}] har förklarat krig mot ert fölag.`, ' I strider mellan er får kämparna dubbel erfarenhet.'));
    else if (b.ended) parts.push(h('p', {}, b.ended === 'war' ? `Kriget med ${b.with.name} [${b.with.tag}] är över.` : `Förbundet med ${b.with.name} [${b.with.tag}] har upphört.`));
  } else if (r.kind === 'hero') {
    parts.push(b.fell
      ? h('p', {}, `Din kämpe (nivå ${b.level}) föll vid ${placeName(b.where)}. Väck den igen i huvudgården under fliken Trupper.`)
      : h('p', {}, `Din kämpe är nu på nivå ${b.level} och har ${b.gained} ${b.gained === 1 ? 'ny poäng' : 'nya poäng'} att fördela. `,
        h('button', { class: 'link', onclick: () => switchTab('troops') }, 'Till kämpen')));
  } else if (r.kind === 'adventure') {
    if (b.fell) parts.push(h('p', { class: 'loss' }, `Kämpen föll under äventyret vid ${placeName(b.place)}.`));
    else {
      const got = S.rules.resources.filter(({ key }) => b.loot?.[key] > 0).map(({ key }) => [RES_ICON[key], ' ', fmtNum(b.loot[key]), ' ']);
      parts.push(h('p', {}, `Kämpen klarade äventyret vid ${placeName(b.place)} (${b.level}) och fick ${fmtNum(b.xp)} erfarenhet.`),
        got.length ? h('p', {}, 'Byte på väg hem: ', got) : null,
        b.item ? h('p', { class: 'win' }, `Hittade ${b.item.name} (${b.item.effect}). `, h('button', { class: 'link', onclick: () => switchTab('troops') }, 'Till utrustningen')) : null);
    }
  } else if (r.kind === 'glory') {
    if (b.newSeason) {
      parts.push(h('p', {}, `Säsong ${b.newSeason} har börjat i en ny värld. Du har fått en ny huvudgård och en ny kämpe. Konto, fölag och meddelanden finns kvar.`),
        b.previous ? h('p', { class: 'muted' }, `Förra säsongen vanns av ${winnerName(b.previous)}.`) : null);
    } else if (b.risen) {
      parts.push(h('p', {}, `Runstenar har rest sig på kartan, vaktade av draugar. Den som håller en sten ristar runor och samlar ära åt sitt fölag. Först till ${fmtNum(b.goal)} ära vinner säsongen.`),
        h('ul', {}, b.stones.map((st) => h('li', {}, `${st.big ? '★ ' : ''}${st.name} (${st.x}|${st.y})`))),
        h('button', { class: 'link', onclick: () => switchTab('stones') }, 'Till runstenarna'));
    } else if (b.winner) {
      parts.push(h('p', { class: 'win' }, icon('s-trophy'), ` ${winnerName(b.winner)} nådde först målet och har vunnit säsongen.`));
    } else if (b.taken) {
      parts.push(h('p', {}, `${b.taken.by}${b.taken.tag ? ` [${b.taken.tag}]` : ''} har tagit ${placeName(b.taken.stone)}${b.taken.from ? ` från ${b.taken.from}` : ' från draugarna'}.`));
    }
  } else if (r.kind === 'starvation') {
    parts.push(h('p', {}, 'Födan tog slut och trupper lämnade byn (även trupper på väg räknas):'), unitTable([['Förlorade', b.lost]]),
      h('p', { class: 'muted' }, 'Bygg ut gården eller minska antalet trupper.'));
  }
  return h('section', { class: 'panel report' }, parts);
}

function renderSettleForm(t) {
  const n = S.rules.settlersNeeded;
  const have = S.v.units.find((u) => u.type === 'settler')?.home ?? 0;
  const slots = S.v.slots;
  const parts = [h('h3', {}, 'Grunda en ny by')];
  if (slots.free < 1) {
    parts.push(h('p', { class: 'muted small' }, `Du har ${slots.used} av ${slots.allowed} möjliga byar${slots.pending ? ` och ${slots.pending} på väg` : ''}. Var femte nivå på Tingshuset i huvudgården ger plats för en till.`));
  } else if (have < n) {
    parts.push(h('p', { class: 'muted small' }, `Det behövs ${n} nybyggare (du har ${have} hemma). De tränas i Tingshuset.`));
  } else {
    const ms = travelMs(S.rules.units.settler.speed * (S.rules.clans[S.me.clan].speed || 1), t);
    parts.push(
      h('p', { class: 'muted small' }, `${n} nybyggare reser hit på ${fmtDur(ms)} och grundar en by.`),
      h('button', { class: 'primary', onclick: () => act('POST', `/api/village/${S.vid}/send`, { x: t.x, y: t.y, kind: 'settle', units: { settler: n } }, 'Nybyggarna är på väg.') }, 'Skicka nybyggare'));
  }
  return h('div', { class: 'send' }, parts);
}

// --- Messages -----------------------------------------------------------------------------------

async function loadMessages() {
  S.messages = (await api('GET', `/api/messages?box=${S.box}`)).messages;
}

function compose(to = '', subject = '') {
  S.tab = 'messages';
  S.message = null;
  S.compose = { to, subject };
  loadMessages().then(renderGame, () => renderGame());
}

function renderCompose() {
  const c = S.compose;
  const inAlliance = !!S.me.alliance;
  const to = h('input', { value: c.to || '', placeholder: 'Hövdingens namn', required: !c.alliance, disabled: !!c.alliance });
  const all = inAlliance ? h('input', {
    type: 'checkbox', checked: !!c.alliance,
    onchange: (e) => { c.alliance = e.target.checked; c.to = to.value; c.subject = subject.value; c.body = body.value; renderGame(); },
  }) : null;
  const subject = h('input', { value: c.subject || '', maxlength: 100, placeholder: 'Ämne' });
  const body = h('textarea', { rows: 8, maxlength: 5000, required: true }, c.body || '');
  return h('form', {
    class: 'panel compose',
    onsubmit: async (e) => {
      e.preventDefault();
      const out = await act('POST', '/api/messages', { to: to.value, subject: subject.value, body: body.value, alliance: !!c.alliance },
        c.alliance ? 'Meddelandet skickades till fölaget.' : 'Meddelandet skickades.');
      if (out) { S.compose = null; await loadMessages(); renderGame(); }
    },
  },
  h('h2', {}, 'Nytt meddelande'),
  h('label', {}, 'Till', to),
  inAlliance ? h('label', { class: 'check' }, all, ` Till hela fölaget [${S.me.alliance.tag}]`) : null,
  h('label', {}, 'Ämne', subject),
  h('label', {}, 'Meddelande', body),
  h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Skicka'), h('button', { type: 'button', class: 'link', onclick: () => { S.compose = null; renderGame(); } }, 'Avbryt')));
}

function renderMessages() {
  if (S.compose) return renderCompose();
  if (S.message) {
    const m = S.message;
    return h('section', { class: 'panel report' },
      h('div', { class: 'report-nav' },
        h('button', { class: 'link', onclick: () => { S.message = null; loadMessages().then(renderGame); } }, '← Tillbaka'),
        h('span', {},
          m.incoming && m.from ? h('button', { class: 'link', onclick: () => compose(m.from, m.subject.startsWith('Sv: ') ? m.subject : `Sv: ${m.subject}`) }, 'Svara') : null,
          h('button', { class: 'link', onclick: async () => { await api('DELETE', `/api/messages/${m.id}`); S.message = null; await loadMessages(); renderGame(); } }, 'Radera'))),
      h('h2', {}, m.subject),
      h('p', { class: 'muted' }, m.incoming ? `Från ${m.from ?? 'en borttagen hövding'}` : `Till ${m.to}`, ' · ', fmtTime(m.createdAt)),
      h('div', { class: 'message-body' }, m.body));
  }
  const list = S.messages || [];
  return h('section', { class: 'panel' },
    h('div', { class: 'report-nav' },
      h('div', { class: 'subtabs' },
        ['in', 'out'].map((b) => h('button', { class: S.box === b ? 'active' : '', onclick: async () => { S.box = b; await loadMessages(); renderGame(); } }, b === 'in' ? 'Inkorg' : 'Skickat'))),
      h('button', { class: 'primary', onclick: () => compose() }, 'Skriv nytt')),
    list.length
      ? h('table', { class: 'list' }, h('tbody', {}, list.map((m) =>
        h('tr', { class: m.read ? 'clickable' : 'clickable unread', onclick: () => openMessage(m.id) },
          h('td', {}, m.subject),
          h('td', { class: 'muted' }, S.box === 'in' ? 'från ' : 'till ', m.other ?? 'borttagen'),
          h('td', { class: 'right muted' }, fmtTime(m.created_at))))))
      : h('p', { class: 'muted' }, S.box === 'in' ? 'Inkorgen är tom.' : 'Du har inte skickat något än.'));
}

async function openMessage(id) {
  try {
    S.message = await api('GET', `/api/messages/${id}`);
    renderGame();
    loadMe().then(renderGame);
  } catch (e) {
    toast(e.message, true);
  }
}

// --- Alliance -----------------------------------------------------------------------------------

async function loadAlliance() {
  S.alliance = await api('GET', '/api/alliance');
}

function renderAlliance() {
  const data = S.alliance;
  if (!data) return h('p', {}, 'Laddar…');
  const reload = async () => { await loadAlliance(); await loadMe(); renderGame(); };
  const invites = data.invites.length
    ? h('section', { class: 'panel' }, h('h2', {}, 'Inbjudningar'),
      h('table', { class: 'list' }, h('tbody', {}, data.invites.map((i) =>
        h('tr', {},
          h('td', {}, `${i.name} [${i.tag}]`),
          h('td', { class: 'right' },
            h('button', { class: 'primary', onclick: async () => { if (await act('POST', '/api/alliance/answer', { alliance: i.id, accept: true }, `Välkommen till ${i.name}!`)) reload(); } }, 'Gå med'),
            ' ',
            h('button', { class: 'link', onclick: async () => { await act('POST', '/api/alliance/answer', { alliance: i.id, accept: false }); reload(); } }, 'Avböj')))))))
    : null;

  if (!data.alliance) {
    const name = h('input', { required: true, minlength: 3, maxlength: 30, placeholder: 'T.ex. Järnbröderna' });
    const tag = h('input', { required: true, minlength: 2, maxlength: 5, placeholder: 'T.ex. JB' });
    return [invites,
      h('form', {
        class: 'panel',
        onsubmit: async (e) => {
          e.preventDefault();
          if (await act('POST', '/api/alliance', { name: name.value, tag: tag.value }, 'Fölaget är grundat.')) reload();
        },
      },
      h('h2', {}, 'Grunda ett fölag'),
      h('p', { class: 'muted' }, 'Ett fölag är en allians av hövdingar. Medlemmar kan inte anfalla varandra, kan skriva till hela fölaget på en gång och syns med sin förkortning på kartan.'),
      h('label', {}, 'Namn', name),
      h('label', {}, 'Förkortning (2–5 tecken)', tag),
      h('button', { class: 'primary' }, 'Grunda fölaget'))];
  }

  const a = data.alliance;
  const leader = a.role === 'leader';
  const incoming = a.relations.filter((r) => r.incoming).length;
  const sub = h('div', { class: 'subtabs' },
    [['members', 'Medlemmar'], ['diplomacy', `Diplomati${incoming ? ` (${incoming})` : ''}`], ['reports', 'Rapporter'], ['forum', 'Forum']].map(([k, label]) =>
      h('button', { class: S.allianceSub === k ? 'active' : '', onclick: () => openAllianceSub(k) }, label)));
  if (S.allianceSub === 'diplomacy') return [invites, sub, renderDiplomacy(a, leader, reload)];
  if (S.allianceSub === 'reports') return [invites, sub, renderSharedReports()];
  if (S.allianceSub === 'forum') return [invites, sub, renderForum(leader)];
  const inviteName = h('input', { placeholder: 'Hövdingens namn', required: true });
  const desc = h('textarea', { rows: 4, maxlength: 2000 }, a.description);
  return [invites, sub,
    h('section', { class: 'panel' },
      h('div', { class: 'report-nav' },
        h('h2', {}, `${a.name} [${a.tag}]`),
        h('span', {},
          h('button', { class: 'link', onclick: () => { S.compose = { alliance: true }; S.tab = 'messages'; renderGame(); } }, 'Skriv till fölaget'),
          h('button', { class: 'link', onclick: async () => { if (confirm('Vill du lämna fölaget?') && await act('POST', '/api/alliance/leave', {}, 'Du har lämnat fölaget.')) reload(); } }, 'Lämna'))),
      leader
        ? h('form', { onsubmit: async (e) => { e.preventDefault(); if (await act('POST', '/api/alliance/description', { description: desc.value }, 'Beskrivningen sparades.')) reload(); } },
          h('label', {}, 'Beskrivning', desc), h('button', {}, 'Spara'))
        : h('div', { class: 'message-body' }, a.description || h('span', { class: 'muted' }, 'Ingen beskrivning.')),
      h('h3', {}, `Medlemmar (${a.members.length})`),
      h('table', { class: 'list' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Hövding'), h('th', {}, 'Klan'), h('th', {}, 'Byar'), h('th', { class: 'right' }, 'Rykte'), h('th', {}, ''))),
        h('tbody', {}, a.members.map((m) =>
          h('tr', { class: m.name === S.me.name ? 'me' : '' },
            h('td', {}, m.role === 'leader' ? [icon('u-jarl', 'ledare'), ' '] : '', m.name),
            h('td', {}, m.clanName),
            h('td', {}, m.villages.map((v) => h('button', {
              class: 'link small', onclick: async () => { S.tab = 'map'; S.mapCenter = { x: v.x, y: v.y }; await loadMap(); renderGame(); },
            }, `(${v.x}|${v.y})`))),
            h('td', { class: 'right' }, m.renown),
            h('td', { class: 'right' },
              m.name !== S.me.name ? h('button', { class: 'link small', onclick: () => compose(m.name) }, 'Skriv') : null,
              leader && m.name !== S.me.name
                ? h('button', { class: 'link small', onclick: async () => { if (confirm(`Utesluta ${m.name}?`) && await act('POST', '/api/alliance/kick', { member: m.id }, `${m.name} är utesluten.`)) reload(); } }, 'Utesluta')
                : null))))),
      leader
        ? h('form', {
          class: 'row',
          onsubmit: async (e) => { e.preventDefault(); if (await act('POST', '/api/alliance/invite', { name: inviteName.value }, `${inviteName.value} är inbjuden.`)) reload(); },
        }, inviteName, h('button', {}, 'Bjud in'))
        : null,
      a.pending.length ? h('p', { class: 'muted small' }, 'Väntar på svar: ', a.pending.join(', ')) : null)];
}

// --- Champion -----------------------------------------------------------------------------------

async function loadHero() {
  S.hero = await api('GET', '/api/hero');
}

function renderHero() {
  const k = S.hero;
  if (!k) return null;
  const progress = k.nextXp
    ? [h('progress', { max: k.nextXp - k.levelXp, value: k.xp - k.levelXp }), ` ${fmtNum(k.xp)} / ${fmtNum(k.nextXp)} erfarenhet`]
    : [`${fmtNum(k.xp)} erfarenhet (högsta nivå)`];
  let status;
  if (k.reviving) status = h('p', {}, 'Kämpen väcks i ', placeName(k.home), '. Klar om ', countdown(k.reviving.endsAt), '.');
  else if (!k.alive) {
    status = h('div', {},
      h('p', { class: 'loss' }, 'Kämpen har fallit.'),
      h('p', {}, 'Väck den i ', placeName(k.home), ': ', costRow(k.revive.cost), ' ', icon('s-time'), ' ', fmtDur(k.revive.time), ' '),
      h('button', { class: 'primary', onclick: () => act('POST', '/api/hero/revive', {}, 'Kämpen väcks.').then(() => loadHero()).then(renderGame) }, 'Väck kämpen'));
  } else if (k.moving) status = h('p', {}, `${KIND_NAME[k.moving.kind]} ${k.moving.direction === 'in' ? 'från' : 'till'} `, placeName(k.moving.kind === 'return' ? k.moving.from : k.moving.to), ', framme om ', countdown(k.moving.arrivesAt), '.');
  else status = h('p', {}, 'Står i ', placeName(k.where), k.where?.id === k.home.id ? '' : ' som förstärkning', '. Välj Kämpe bland trupperna när du skickar en här.');
  const skills = Object.entries(k.skills).map(([key, sk]) => h('div', { class: 'skill' },
    h('div', {}, h('strong', {}, sk.name, ' ', k.points[key], '/', sk.max), h('div', { class: 'muted small' }, sk.desc)),
    k.free > 0 && k.points[key] < sk.max
      ? h('button', { class: 'primary', 'aria-label': `Höj ${sk.name}`, onclick: async () => { if (await act('POST', '/api/hero/skill', { skill: key })) { await loadHero(); renderGame(); } } }, '+')
      : null));
  return h('section', { class: 'panel champion' },
    h('div', { class: 'report-nav' },
      h('h2', {}, UNIT_ICON.hero, ' ', k.name, ` · nivå ${k.level}`),
      h('span', { class: 'muted' }, stat('s-atk', fmtNum(k.atk), 'Anfall'), stat('s-def', fmtNum(k.def), 'Försvar'), stat('s-speed', k.speed, 'Fart'))),
    h('p', {}, progress),
    status,
    k.free > 0 ? h('p', { class: 'win' }, `${k.free} ${k.free === 1 ? 'poäng' : 'poäng'} att fördela.`) : null,
    h('div', { class: 'skills' }, skills),
    renderAdventures(k),
    renderItems(k),
    h('p', { class: 'muted small' }, 'Kämpen får erfarenhet av fiender som faller i strider den deltar i, och en ny poäng per nivå. Den äter ingenting. Faller den, kan den väckas igen i huvudgården.'));
}

function renderAdventures(k) {
  const canGo = k.alive && k.atHome && !k.reviving;
  const go = (a) => async () => {
    if (await act('POST', '/api/hero/adventure', { adventure: a.id }, `Kämpen ger sig av mot ${a.name}.`)) { await loadHero(); renderGame(); }
  };
  return h('div', { class: 'adventures' },
    h('h3', {}, icon('s-compass'), ' Äventyr'),
    k.adventures.length
      ? h('table', { class: 'list' }, h('tbody', {}, k.adventures.map((a) => h('tr', {},
        h('td', {}, h('strong', {}, a.name), h('div', { class: 'muted small' }, `(${a.x}|${a.y}) · ${a.distance} rutor · försvinner om `, countdown(a.expiresAt))),
        h('td', {}, h('span', { class: `level lvl${a.difficulty}` }, a.level), h('div', { class: a.risk >= 0.2 ? 'small loss' : 'muted small' }, `risk ${Math.round(a.risk * 100)} %`)),
        h('td', { class: 'right' }, h('button', { class: 'primary', disabled: !canGo, onclick: go(a) }, 'Ge dig av'))))))
      : h('p', { class: 'muted' }, 'Inga äventyr just nu. Nya dyker upp med jämna mellanrum.'),
    canGo || !k.adventures.length ? null : h('p', { class: 'muted small' }, 'Kämpen måste vara hemma i huvudgården för att ge sig av.'),
    h('p', { class: 'muted small' }, 'Kämpen färdas ensam. Svårare äventyr ger mer erfarenhet, byte och chans till föremål, men kämpen kan falla. Styrka sänker risken.'));
}

function renderItems(k) {
  const equip = (i, on) => async () => { if (await act('POST', '/api/hero/equip', { item: i.id, on })) { await loadHero(); renderGame(); } };
  const drop = (i) => async () => {
    if (!confirm(`Kasta ${i.name}?`)) return;
    if (await act('POST', '/api/hero/drop', { item: i.id }, `${i.name} kastades.`)) { await loadHero(); renderGame(); }
  };
  const worn = Object.entries(k.slots).map(([slot, name]) => {
    const i = k.items.find((x) => x.slot === slot && x.equipped);
    return h('div', { class: `slot${i ? ' filled' : ''}` }, h('div', { class: 'slot-icon' }, SLOT_ICON[slot]),
      h('div', {}, h('div', { class: 'muted small' }, name), i ? [h('strong', {}, i.name), h('div', { class: 'small' }, i.effect)] : h('span', { class: 'muted' }, 'tom')));
  });
  return h('div', { class: 'items' },
    h('h3', {}, icon('s-pack'), ' Utrustning'),
    h('div', { class: 'slots' }, worn),
    k.items.length
      ? h('table', { class: 'list' }, h('tbody', {}, k.items.map((i) => h('tr', {},
        h('td', {}, SLOT_ICON[i.slot], ' ', h('strong', {}, i.name), ' ', '★'.repeat(i.tier), h('div', { class: 'muted small' }, i.effect)),
        h('td', { class: 'right' },
          i.equipped ? h('button', { onclick: equip(i, false) }, 'Ta av') : h('button', { class: 'primary', onclick: equip(i, true) }, 'Bär'),
          ' ', h('button', { class: 'danger', onclick: drop(i) }, 'Kasta'))))))
      : h('p', { class: 'muted' }, 'Inga föremål ännu. De hittas på äventyr.'));
}

// --- Overview -----------------------------------------------------------------------------------

async function loadOverview() {
  S.overview = await api('GET', '/api/overview');
}

function renderOverview() {
  const o = S.overview;
  if (!o) return h('p', {}, 'Laddar…');
  const go = (id) => () => { S.vid = id; S.tab = 'village'; S.renaming = false; refresh(true); };
  return [
    h('section', { class: 'panel' },
      h('h2', {}, `Dina byar (${o.villages.length})`),
      h('table', { class: 'list overview' },
        h('thead', {}, h('tr', {}, h('th', {}, 'By'), h('th', {}, 'Råvaror'), h('th', {}, 'Bygger'), h('th', {}, 'Tränar'), h('th', {}, 'Trupper hemma'), h('th', {}, 'Hot'))),
        h('tbody', {}, o.villages.map((v) => h('tr', { class: 'clickable', onclick: go(v.id) },
          h('td', {}, h('strong', {}, v.capital ? '★ ' : '', v.name), h('div', { class: 'muted small' }, `(${v.x}|${v.y})${v.capital ? '' : ` · lojalitet ${v.loyalty} %`}`)),
          h('td', {}, h('span', { class: 'cost' }, S.rules.resources.map(({ key }) => h('span', { class: v.resources[key] >= v.capacity * 0.95 ? 'lack' : '', title: `${fmtNum(v.rates[key])}/h` }, RES_ICON[key], ' ', fmtNum(v.resources[key])))),
            h('div', { class: v.rates.food < 0 ? 'small loss' : 'muted small' }, `förråd ${fmtNum(v.capacity)} · föda ${v.rates.food >= 0 ? '+' : ''}${fmtNum(v.rates.food)}/h`)),
          h('td', {}, v.build.length ? [v.build[0].name, ' ', v.build[0].level, ' · ', countdown(v.build[0].endsAt), v.build.length > 1 ? h('div', { class: 'muted small' }, `+${v.build.length - 1} i kö`) : null] : h('span', { class: 'muted' }, '–')),
          h('td', {}, v.training.length ? v.training.map((j) => h('div', {}, UNIT_ICON[j.type], ' ', j.remaining, ' · ', countdown(j.endsAt))) : h('span', { class: 'muted' }, '–')),
          h('td', {}, unitList(v.units)),
          h('td', {}, v.incoming.count ? h('span', { class: 'loss' }, icon('s-threat'), ` ${v.incoming.count} · `, countdown(v.incoming.first)) : h('span', { class: 'muted' }, '–'))))))),
    o.stones.length
      ? h('section', { class: 'panel' },
        h('h2', {}, icon('s-rune'), ' Dina runstenar'),
        h('table', { class: 'list' }, h('tbody', {}, o.stones.map((st) => h('tr', {},
          h('td', {}, h('button', { class: 'link', onclick: toMap(st.x, st.y) }, `${st.name} (${st.x}|${st.y})`)),
          h('td', {}, 'Försvar: ', unitList(st.defenders)),
          h('td', {}, st.incoming ? h('span', { class: 'loss' }, icon('s-threat'), ` ${st.incoming} på väg`) : h('span', { class: 'muted' }, 'lugnt')))))))
      : null,
  ];
}

function renderFame(list) {
  if (!list?.length) return null;
  return h('section', { class: 'panel fame' },
    h('h2', {}, icon('s-trophy'), ' Tidigare säsonger'),
    h('table', { class: 'list' }, h('tbody', {}, list.map((f) => h('tr', {},
      h('td', {}, `Säsong ${f.season}`),
      h('td', {}, h('strong', {}, winnerName(f.winner))),
      h('td', { class: 'muted small' }, f.standings.slice(1, 4).map((x) => `${x.kind === 'alliance' ? `${x.name} [${x.tag}]` : x.name} ${fmtNum(x.glory)}`).join(' · ')),
      h('td', { class: 'right muted' }, new Date(f.endedAt).toLocaleDateString('sv-SE')))))));
}

// --- Rune stones --------------------------------------------------------------------------------

const winnerName = (w) => (w.kind === 'alliance' ? `${w.name} [${w.tag}]` : w.name);

async function loadGlory() {
  S.glory = await api('GET', '/api/glory');
}

const toMap = (x, y) => async () => { S.tab = 'map'; S.mapCenter = { x, y }; S.selected = null; await loadMap(); renderGame(); };

function renderGlory() {
  const g = S.glory;
  if (!g) return h('p', {}, 'Laddar…');
  const intro = h('p', { class: 'muted' },
    'När runstenarna reser sig vaktas de av draugar. Erövra en sten med jarlar, precis som en by (den kräver ingen plats i Tingshuset). ',
    `Så länge du håller den samlar ditt fölag ära varje timme, och den som först når ${fmtNum(g.goal)} ära vinner säsongen. `,
    'Andra kan ta stenen ifrån dig, så skicka förstärkning dit.');
  if (!g.risen) {
    return [h('section', { class: 'panel' }, h('h2', {}, icon('s-rune'), ` Runstenarna · säsong ${g.season}`), intro,
      g.riseAt ? h('p', {}, 'Runstenarna reser sig om ', countdown(g.riseAt), '.') : h('p', {}, 'Den här världen har inga runstenar.'),
      h('p', { class: 'muted small' }, 'Varje sten vaktas av ungefär ', unitList(g.guards), ' bakom en vall av nivå 10. Draugarna samlar sig långsamt igen efter ett anfall.')),
    renderFame(g.hallOfFame)];
  }
  return [
    g.winner ? h('section', { class: 'panel winner' }, h('h2', {}, icon('s-trophy'), ' Säsongen är avgjord'),
      h('p', {}, `${winnerName(g.winner)} nådde först ${fmtNum(g.goal)} ära, ${fmtTime(g.winner.at)}.`),
      g.resetAt ? h('p', {}, 'En ny värld och säsong ', g.season + 1, ' börjar om ', countdown(g.resetAt), '. Konton, fölag och meddelanden finns kvar.') : null) : null,
    h('section', { class: 'panel' },
      h('h2', {}, `Ära · säsong ${g.season}`), intro,
      g.standings.length
        ? h('table', { class: 'list' },
          h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Fölag eller hövding'), h('th', {}, `Ära (mål ${fmtNum(g.goal)})`), h('th', { class: 'right' }, 'Per timme'))),
          h('tbody', {}, g.standings.map((r) => h('tr', { class: (r.kind === 'alliance' ? S.me.alliance?.tag === r.tag : r.name === S.me.name) ? 'me' : '' },
            h('td', {}, r.rank),
            h('td', {}, r.kind === 'alliance' ? `${r.name} [${r.tag}]` : r.name),
            h('td', {}, h('progress', { max: g.goal, value: Math.min(g.goal, r.glory) }), ' ', fmtNum(r.glory)),
            h('td', { class: 'right' }, r.rate ? `+${fmtNum(r.rate)}` : '–')))))
        : h('p', { class: 'muted' }, 'Ingen har tagit en runsten än.')),
    h('section', { class: 'panel' },
      h('h2', {}, 'Stenarna'),
      h('table', { class: 'list' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Sten'), h('th', {}, 'Plats'), h('th', {}, 'Hålls av'), h('th', { class: 'right' }, 'Ära per timme'))),
        h('tbody', {}, g.stones.map((st) => h('tr', {},
          h('td', {}, st.big ? '★ ' : '', st.name),
          h('td', {}, h('button', { class: 'link small', onclick: toMap(st.x, st.y) }, `(${st.x}|${st.y})`)),
          h('td', {}, st.owner ? `${st.owner}${st.alliance ? ` [${st.alliance}]` : ''}` : h('span', { class: 'muted' }, 'draugarna')),
          h('td', { class: 'right' }, fmtNum(st.glory * g.speed)))))),
      h('p', { class: 'muted small' }, 'Ostyrda stenar vaktas fullt utvilade av ungefär ', unitList(g.guards), ' bakom en vall av nivå 10.')),
    renderFame(g.hallOfFame),
  ];
}

function renderStoneInfo(t, head, own) {
  const v = t.village;
  const ally = !own && S.me.alliance && v.allianceId === S.me.alliance.id;
  const holder = v.owner ? `Hålls av ${v.owner}${v.alliance ? ` [${v.alliance}]` : ''}.` : 'Vaktas av draugar.';
  return [...head,
    h('p', {}, `${v.stone.big ? 'Den stora runstenen i världens mitt' : 'En runsten'}. ${holder} Ger ${fmtNum(v.stone.glory * S.rules.speed)} ära per timme åt den som håller den.`),
    h('p', { class: 'muted small' }, own || ally
      ? 'Skicka förstärkning hit för att hålla stenen.'
      : 'Erövra den med jarlar i ett anfall. Fridslöfte skyddar inte runstenar.'),
    !own && v.owner ? h('button', { class: 'link small', onclick: () => compose(v.owner) }, `Skriv till ${v.owner}`) : null,
    renderSendForm(t, own || ally)];
}

async function openAllianceSub(k) {
  S.allianceSub = k;
  S.sharedReport = null;
  S.thread = null;
  try {
    if (k === 'reports') S.shared = (await api('GET', '/api/alliance/reports')).reports;
    if (k === 'forum') S.forum = (await api('GET', '/api/forum')).threads;
  } catch (e) {
    toast(e.message, true);
  }
  renderGame();
}

function renderDiplomacy(a, leader, reload) {
  const tag = h('input', { placeholder: 'Förkortning, t.ex. JB', maxlength: 5, required: true, 'aria-label': 'Fölagets förkortning' });
  const relationRow = (r) => {
    const name = `${r.alliance.name} [${r.alliance.tag}]`;
    const what = r.kind === 'war' ? [icon('s-war'), ' Krig'] : r.status === 'active' ? [icon('s-pact'), ' Förbund'] : r.incoming ? [icon('s-letter'), ' Vill ingå förbund'] : [icon('s-time'), ' Förbund föreslaget'];
    const buttons = [];
    if (leader && r.incoming) {
      buttons.push(h('button', { class: 'primary', onclick: async () => { if (await act('POST', '/api/alliance/pact/answer', { alliance: r.alliance.id, accept: true }, `Förbund med ${name}.`)) reload(); } }, 'Godta'),
        h('button', { class: 'link', onclick: async () => { if (await act('POST', '/api/alliance/pact/answer', { alliance: r.alliance.id, accept: false }, 'Förslaget avböjdes.')) reload(); } }, 'Avböj'));
    } else if (leader) {
      const label = r.kind === 'war' ? 'Sluta fred' : r.status === 'active' ? 'Bryt förbundet' : 'Dra tillbaka';
      buttons.push(h('button', { class: 'link', onclick: async () => { if (confirm(`${label} med ${name}?`) && await act('POST', '/api/alliance/relation/end', { alliance: r.alliance.id }, 'Klart.')) reload(); } }, label));
    }
    return h('tr', { class: r.kind === 'war' ? 'danger' : '' }, h('td', {}, what), h('td', {}, name), h('td', { class: 'muted' }, 'sedan ', fmtTime(r.since)), h('td', { class: 'right' }, buttons));
  };
  return h('section', { class: 'panel' },
    h('h2', {}, 'Diplomati'),
    h('p', { class: 'muted' }, 'Förbund kräver att båda ledarna säger ja. Medlemmar i förbundna fölag kan inte anfalla varandra. Krig förklaras av en sida; i strider mellan fölag i krig får kämparna dubbel erfarenhet. Kartan visar förbund med blå ram och fiender med röd.'),
    a.relations.length ? h('table', { class: 'list' }, h('tbody', {}, a.relations.map(relationRow))) : h('p', { class: 'muted' }, 'Inga förbund eller krig.'),
    leader
      ? h('form', { class: 'row', onsubmit: (e) => e.preventDefault() },
        tag,
        h('button', { type: 'button', onclick: async () => { if (await act('POST', '/api/alliance/pact', { tag: tag.value }, 'Förslaget skickades.')) reload(); } }, icon('s-pact'), ' Föreslå förbund'),
        h('button', { type: 'button', class: 'danger', onclick: async () => { if (tag.value && confirm(`Förklara krig mot ${tag.value}?`) && await act('POST', '/api/alliance/war', { tag: tag.value }, 'Krig är förklarat.')) reload(); } }, icon('s-war'), ' Förklara krig'))
      : h('p', { class: 'muted small' }, 'Bara ledaren kan ingå förbund eller förklara krig.'));
}

function renderSharedReports() {
  if (S.sharedReport) return renderReport(S.sharedReport);
  const list = S.shared || [];
  return h('section', { class: 'panel' },
    h('h2', {}, 'Fölagets rapporter'),
    h('p', { class: 'muted small' }, 'Strids- och spaningsrapporter från alla medlemmar.'),
    list.length
      ? h('table', { class: 'list' }, h('tbody', {}, list.map((r) => h('tr', {
        class: 'clickable',
        onclick: async () => { try { S.sharedReport = await api('GET', `/api/alliance/reports/${r.id}`); renderGame(); } catch (e) { toast(e.message, true); } },
      }, h('td', { class: 'muted' }, r.member), h('td', {}, r.title), h('td', { class: 'right muted' }, fmtTime(r.created_at))))))
      : h('p', { class: 'muted' }, 'Inga rapporter än.'));
}

function renderForum(leader) {
  const t = S.thread;
  if (t) {
    const reply = h('textarea', { rows: 4, maxlength: 5000, required: true, 'aria-label': 'Svar' });
    return h('section', { class: 'panel report' },
      h('div', { class: 'report-nav' },
        h('button', { class: 'link', onclick: () => openAllianceSub('forum') }, '← Alla trådar'),
        t.canDelete ? h('button', { class: 'link', onclick: async () => { if (confirm('Radera tråden?') && await act('DELETE', `/api/forum/${t.id}`, undefined, 'Tråden är raderad.')) openAllianceSub('forum'); } }, 'Radera tråden') : null),
      h('h2', {}, t.title),
      t.posts.map((p) => h('div', { class: 'post' }, h('p', { class: 'muted small' }, p.author ?? 'borttagen hövding', ' · ', fmtTime(p.created_at)), h('div', { class: 'message-body' }, p.body))),
      h('form', {
        onsubmit: async (e) => {
          e.preventDefault();
          if (await act('POST', `/api/forum/${t.id}`, { body: reply.value })) { S.thread = await api('GET', `/api/forum/${t.id}`); renderGame(); }
        },
      }, h('label', {}, 'Svara', reply), h('button', { class: 'primary' }, 'Skicka')));
  }
  const title = h('input', { maxlength: 100, required: true, placeholder: 'Rubrik' });
  const body = h('textarea', { rows: 4, maxlength: 5000, required: true });
  const list = S.forum || [];
  return [
    h('section', { class: 'panel' },
      h('h2', {}, 'Forum'),
      list.length
        ? h('table', { class: 'list' }, h('tbody', {}, list.map((th) => h('tr', {
          class: 'clickable',
          onclick: async () => { try { S.thread = await api('GET', `/api/forum/${th.id}`); renderGame(); } catch (e) { toast(e.message, true); } },
        }, h('td', {}, h('strong', {}, th.title)), h('td', { class: 'muted' }, th.author ?? ''), h('td', { class: 'muted' }, `${th.posts} inlägg`), h('td', { class: 'right muted' }, fmtTime(th.updated_at))))))
        : h('p', { class: 'muted' }, 'Inga trådar än.')),
    h('form', {
      class: 'panel',
      onsubmit: async (e) => {
        e.preventDefault();
        const out = await act('POST', '/api/forum', { title: title.value, body: body.value }, 'Tråden är skapad.');
        if (out) { S.thread = await api('GET', `/api/forum/${out.id}`); renderGame(); }
      },
    }, h('h3', {}, 'Ny tråd'), h('label', {}, 'Rubrik', title), h('label', {}, 'Inlägg', body), h('button', { class: 'primary' }, 'Skapa tråden')),
  ];
}

// --- Ranking ------------------------------------------------------------------------------------

async function loadRanking() {
  if (S.rankingKind === 'alliances') S.ranking = (await api('GET', '/api/alliances').catch(() => ({ alliances: [] }))).alliances;
  else S.ranking = (await api('GET', '/api/ranking').catch(() => ({ players: [] }))).players;
}

function renderRanking() {
  const list = S.ranking || [];
  const switcher = h('div', { class: 'subtabs' },
    [['players', 'Hövdingar'], ['alliances', 'Fölag']].map(([k, label]) =>
      h('button', { class: S.rankingKind === k ? 'active' : '', onclick: async () => { S.rankingKind = k; await loadRanking(); renderGame(); } }, label)));
  if (S.rankingKind === 'alliances') {
    return h('section', { class: 'panel' },
      h('h2', {}, 'Topplista'), switcher,
      h('table', { class: 'list' },
        h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Fölag'), h('th', { class: 'right' }, 'Medlemmar'), h('th', { class: 'right' }, 'Rykte'))),
        h('tbody', {}, list.map((a) =>
          h('tr', { class: S.me.alliance?.id === a.id ? 'me' : '' },
            h('td', {}, a.rank), h('td', {}, `${a.name} [${a.tag}]`), h('td', { class: 'right' }, a.members), h('td', { class: 'right' }, a.renown))))),
      list.length ? null : h('p', { class: 'muted' }, 'Inga fölag än. Grunda det första under fliken Fölag.'));
  }
  return h('section', { class: 'panel' },
    h('h2', {}, 'Topplista'), switcher,
    h('p', { class: 'muted small' }, 'Rykte är summan av alla byggnadsnivåer.'),
    h('table', { class: 'list' },
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Hövding'), h('th', {}, 'Klan'), h('th', { class: 'right' }, 'Byar'), h('th', { class: 'right' }, 'Rykte'))),
      h('tbody', {}, list.map((p) =>
        h('tr', { class: p.name === S.me.name ? 'me' : '' },
          h('td', {}, p.rank), h('td', {}, p.name, p.alliance ? h('span', { class: 'muted' }, ` [${p.alliance}]`) : ''), h('td', {}, p.clanName), h('td', { class: 'right' }, p.villages), h('td', { class: 'right' }, p.renown))))));
}

// --- Live updates -------------------------------------------------------------------------------

function tick() {
  if (!S.v) return;
  for (const el of document.querySelectorAll('.amount[data-res]')) el.textContent = fmtNum(currentRes(el.dataset.res));
  for (const el of document.querySelectorAll('.cost [data-need]')) {
    el.classList.toggle('lack', currentRes(el.dataset.res) + 1e-6 < Number(el.dataset.need));
  }
  let due = false;
  for (const el of document.querySelectorAll('.countdown[data-ends]')) {
    const left = Number(el.dataset.ends) - now();
    el.textContent = fmtDur(left);
    if (left <= 0) due = true;
  }
  if ((due && !S.dirty && Date.now() - S.fetchedAt > 1500) || Date.now() - S.fetchedAt > 20_000) refresh();
}

function render() {
  if (!S.me) renderLogin();
  else renderGame();
}

async function start() {
  S.rules = S.rules || (await api('GET', '/api/rules'));
  await loadMe();
  if (!S.me) S.fame = (await api('GET', '/api/halloffame').catch(() => ({ seasons: [] }))).seasons;
  if (S.me) await refresh(true);
  render();
}

// Typing in a form marks the page dirty, so the background refresh does not wipe it.
document.addEventListener('input', (e) => { if (e.target.closest('.content')) S.dirty = true; });
setInterval(tick, 1000);
start().catch((e) => {
  document.getElementById('app').replaceChildren(h('p', { class: 'loading' }, `Kunde inte starta: ${e.message}`));
});
