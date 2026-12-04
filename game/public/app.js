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
  rankingKind: 'players',
  refreshing: false,
};

const RES_ICON = { wood: '🪵', stone: '🪨', iron: '⛓️', food: '🌾' };
const BUILDING_ICON = {
  hall: '🛖', lumber: '🪓', quarry: '⛏️', mine: '⚒️', farm: '🌾', storehouse: '📦', cellar: '🕳️',
  wall: '🪵', yard: '🛡️', smithy: '🔨', stable: '🐎', market: '⚖️', thing: '🏛️',
};
const UNIT_ICON = { spear: '🔱', axe: '🪓', archer: '🏹', scout: '👁️', rider: '🐎', berserker: '🐻', settler: '🧺', jarl: '👑' };
const KIND_NAME = {
  attack: 'Anfall', raid: 'Plundring', scout: 'Spaning', reinforce: 'Förstärkning',
  return: 'Hemfärd', trade: 'Köpmän', trade_return: 'Köpmän på väg hem', settle: 'Nybyggare',
};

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
    throw new Error(data.error || `Fel ${res.status}`);
  }
  return data;
}

async function act(method, path, body, okMsg) {
  try {
    const out = await api(method, path, body);
    if (okMsg) toast(okMsg);
    await refresh();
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

// --- Data loading -------------------------------------------------------------------------------

async function loadMe() {
  const { user } = await api('GET', '/api/me');
  S.me = user;
  if (user && (!S.vid || !user.villages.some((v) => v.id === S.vid))) S.vid = user.villages[0]?.id ?? null;
}

async function refresh() {
  if (!S.me || !S.vid || S.refreshing) return;
  S.refreshing = true;
  try {
    const t0 = Date.now();
    const [v] = await Promise.all([api('GET', `/api/village/${S.vid}`), loadMe()]);
    S.offset = v.now - Math.round((t0 + Date.now()) / 2);
    S.v = v;
    S.fetchedAt = Date.now();
    if (!S.mapCenter) S.mapCenter = { x: v.village.x, y: v.village.y };
    if (S.tab === 'map') await loadMap();
    if (S.tab === 'reports') await loadReports();
    if (S.tab === 'alliance') await loadAlliance();
    renderGame();
  } catch (e) {
    if (S.me) toast(e.message, true);
  } finally {
    S.refreshing = false;
  }
}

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
      await start();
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
          h('button', {}, 'Logga in')))));
}

// --- Rendering: game shell ----------------------------------------------------------------------

function renderGame() {
  const app = document.getElementById('app');
  const v = S.v;
  if (!v) return;
  const tabs = [
    ['village', 'Byn'], ['troops', 'Trupper'], ['map', 'Karta'],
    ['reports', `Rapporter${S.me.unreadReports ? ` (${S.me.unreadReports})` : ''}`],
    ['messages', `Meddelanden${S.me.unreadMessages ? ` (${S.me.unreadMessages})` : ''}`],
    ['alliance', `Fölag${S.me.allianceInvites && !S.me.alliance ? ` (${S.me.allianceInvites})` : ''}`],
    ['ranking', 'Topplista'],
  ];
  const scrollY = window.scrollY;
  const protectedLeft = S.me.protectedUntil - now();

  app.replaceChildren(
    h('header', { class: 'top' },
      h('div', { class: 'brand' }, 'Runriket'),
      h('div', { class: 'who' },
        h('span', {}, S.me.name, S.me.alliance ? ` [${S.me.alliance.tag}]` : '', ' · ', S.me.clanName),
        protectedLeft > 0 ? h('span', { class: 'shield', title: 'Andra spelare kan inte anfalla dig. Fridslöftet bryts om du själv anfaller en spelare.' }, '🛡️ Fridslöfte ', countdown(S.me.protectedUntil)) : null,
        S.me.villages.length > 1
          ? h('select', { onchange: (e) => { S.vid = Number(e.target.value); refresh(); } },
            S.me.villages.map((x) => h('option', { value: x.id, selected: x.id === S.vid }, `${x.capital ? '★ ' : ''}${x.name} (${x.x}|${x.y})`)))
          : null,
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
    default: return renderVillage();
  }
}

async function logout() {
  await api('POST', '/api/logout').catch(() => {});
  S.me = null;
  S.v = null;
  render();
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
          h('td', {}, hostile ? '⚔️ ' : m.direction === 'in' ? '⬅️ ' : '➡️ ', label),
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
      h('h1', {}, v.village.name,
        h('button', { class: 'link small', onclick: renameVillage, title: 'Byt namn' }, '✎')),
      h('p', { class: 'muted' },
        `(${v.village.x}|${v.village.y}) · ${v.village.terrainName}`,
        bonus ? ` · +15 % ${S.rules.resources.find((r) => r.key === bonus).name.toLowerCase()}` : '',
        ` · Rykte ${v.village.renown}`,
        v.village.isCapital ? ' · ★ Huvudgård' : ` · Lojalitet ${v.village.loyalty} %`,
        ` · Byar ${v.slots.used}/${v.slots.allowed}`,
        v.upkeep > 0 ? ` · Trupperna äter ${fmtNum(v.upkeep)} föda/h` : '')),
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
      if (!b.nextLevel) reason = 'Högsta nivå';
      else if (b.missing.length) reason = `Kräver ${b.missing.map((m) => `${m.name} ${m.level}`).join(', ')}`;
      else if (tooBig) reason = 'Bygg ut förrådet först';
      else if (queueFull) reason = 'Byggkön är full';
      return h('article', { class: `building ${b.level === 0 ? 'unbuilt' : ''}` },
        h('header', {},
          h('span', { class: 'bicon' }, BUILDING_ICON[b.type]),
          h('div', {}, h('h3', {}, b.name), h('span', { class: 'level' }, b.level ? `Nivå ${b.level}` : 'Inte byggd'))),
        h('p', { class: 'desc' }, b.desc),
        h('p', { class: 'effect' }, b.level ? b.effect : '', b.nextEffect ? h('span', { class: 'muted' }, b.level ? ' → ' : 'Ger: ', b.nextEffect) : ''),
        b.cost ? h('div', { class: 'costline' }, costRow(b.cost), h('span', { class: 'time' }, '⏳ ', fmtDur(b.time))) : null,
        h('button', {
          class: 'primary',
          disabled: !!reason || lacks,
          onclick: () => act('POST', `/api/village/${S.vid}/build`, { type: b.type }, `${b.name} nivå ${b.nextLevel} påbörjad.`),
        }, reason || (lacks ? 'För lite råvaror' : b.level ? `Bygg ut till nivå ${b.nextLevel}` : 'Bygg')));
    })),
  ];
}

async function renameVillage() {
  const name = prompt('Nytt namn på byn:', S.v.village.name);
  if (name && name !== S.v.village.name) await act('POST', `/api/village/${S.vid}/rename`, { name }, 'Byn har fått nytt namn.');
}

// --- Troops -------------------------------------------------------------------------------------

function renderTroops() {
  const v = S.v;
  const rows = v.units.map((u) => {
    const input = h('input', { type: 'number', min: 1, value: 1, class: 'num' });
    const max = Math.floor(Math.min(...S.rules.resources.map(({ key }) => currentRes(key) / u.cost[key])));
    const locked = u.missing.length > 0;
    return h('tr', { class: locked ? 'locked' : '' },
      h('td', {}, h('strong', {}, UNIT_ICON[u.type], ' ', u.name), h('div', { class: 'muted small' }, u.desc)),
      h('td', { class: 'stats' }, `⚔️${u.atk} 🛡️${u.def} 🏃${u.speed} 🎒${u.carry} 🌾${u.upkeep}`),
      h('td', { class: 'right' }, h('strong', {}, fmtNum(u.home))),
      h('td', {}, costRow(u.cost), h('div', { class: 'muted small' }, '⏳ ', fmtDur(u.time), ' per st')),
      h('td', {}, locked
        ? h('span', { class: 'muted small' }, 'Kräver ', u.missing.map((m) => `${m.name} ${m.level}`).join(', '))
        : h('div', { class: 'train' },
          input,
          h('button', { class: 'link small', onclick: () => (input.value = Math.max(1, max)) }, `max ${Math.max(0, max)}`),
          h('button', {
            class: 'primary',
            onclick: () => act('POST', `/api/village/${S.vid}/train`, { type: u.type, count: Number(input.value) }, `${input.value} ${u.name.toLowerCase()} i träning.`),
          }, 'Träna'))));
  });

  return [
    h('section', { class: 'panel' },
      h('h2', {}, 'Trupper'),
      h('p', { class: 'muted small' }, 'Anfall ⚔️ · Försvar 🛡️ · Fart 🏃 (rutor/h före hastighet) · Bär 🎒 · Äter 🌾 föda/h'),
      h('table', { class: 'list units' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Trupp'), h('th', {}, 'Egenskaper'), h('th', { class: 'right' }, 'Hemma'), h('th', {}, 'Kostnad'), h('th', {}, 'Träna'))),
        h('tbody', {}, rows))),
    v.trainQueue.length
      ? h('section', { class: 'panel' },
        h('h2', {}, 'Träning'),
        h('table', { class: 'list' }, h('tbody', {}, v.trainQueue.map((j) =>
          h('tr', {},
            h('td', {}, UNIT_ICON[j.type], ' ', j.remaining, ' × ', j.name),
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
    S.mapCenter = { x: m.cx + dx, y: m.cy + dy };
    await loadMap();
    renderGame();
  };
  const xIn = h('input', { type: 'number', value: m.cx, class: 'num' });
  const yIn = h('input', { type: 'number', value: m.cy, class: 'num' });

  const grid = h('div', { class: 'map' },
    m.tiles.map((t) => {
      const v = t.village;
      let cls = `tile t-${t.terrain}`;
      if (v) cls += v.userId === S.me.id ? ' own' : v.camp ? ' camp' : S.me.alliance && v.allianceId === S.me.alliance.id ? ' ally' : ' player';
      if (S.selected && S.selected.x === t.x && S.selected.y === t.y) cls += ' sel';
      const title = v ? `${v.name} (${t.x}|${t.y})${v.owner ? ` · ${v.owner}` : ''}` : `${S.rules.terrain[t.terrain]?.name ?? ''} (${t.x}|${t.y})`;
      return h('button', {
        class: cls, title, disabled: t.terrain === 'void',
        onclick: () => { S.selected = t; renderGame(); },
      }, v ? (v.camp ? '⛺' : v.userId === S.me.id ? '🏰' : '🛖') : '');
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
            S.mapCenter = { x: Number(xIn.value) || 0, y: Number(yIn.value) || 0 };
            await loadMap();
            renderGame();
          },
        }, 'x ', xIn, ' y ', yIn, h('button', {}, 'Gå')),
        h('button', { class: 'link', onclick: async () => { S.mapCenter = { x: S.v.village.x, y: S.v.village.y }; await loadMap(); renderGame(); } }, 'Min by')),
      grid,
      h('p', { class: 'legend muted small' },
        '🏰 din by · 🛖 andra hövdingar (grön ram: ditt fölag) · ⛺ rövarläger · ',
        h('span', { class: 'sw t-meadow' }), ' äng ', h('span', { class: 'sw t-forest' }), ' skog ',
        h('span', { class: 'sw t-hills' }), ' kullar ', h('span', { class: 'sw t-mountain' }), ' fjäll ',
        h('span', { class: 'sw t-lake' }), ' sjö')),
    h('aside', { class: 'panel tile-info' }, renderTileInfo()));
}

function travelMs(tilesPerHour, target) {
  const d = Math.hypot(target.x - S.v.village.x, target.y - S.v.village.y);
  return Math.max(1000, Math.round((d / tilesPerHour) * 3600_000 / S.rules.speed));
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
  ];
  if (!v) {
    return [...head, h('p', {}, t.terrain === 'lake' ? 'Öppet vatten.' : 'Obebott land.'),
      terr?.bonus ? h('p', { class: 'muted small' }, `En by här skulle få +15 % ${S.rules.resources.find((r) => r.key === terr.bonus).name.toLowerCase()}.`) : null,
      t.terrain !== 'lake' && t.terrain !== 'void' ? renderSettleForm(t) : null];
  }
  const own = v.userId === S.me.id;
  const info = v.camp
    ? h('p', {}, `Rövarläger av styrka ${'★'.repeat(v.camp)}. Laglösa krigare som vaktar stulet gods. Deras trupper återhämtar sig med tiden.`)
    : h('p', {}, own ? 'Din by.' : `Hövding: ${v.owner}${v.alliance ? ` [${v.alliance}]` : ''} (${S.rules.clans[v.clan]?.name ?? ''}) · Rykte ${v.renown}`);
  if (own) {
    return [...head, info, v.id !== S.vid ? renderSendForm(t, true) : null, v.id !== S.vid ? renderTradeForm(t) : null,
      v.id !== S.vid ? h('button', { class: 'link', onclick: () => { S.vid = v.id; S.tab = 'village'; refresh(); } }, 'Gå till byn') : null];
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
      t.village.camp ? null : h('option', { value: 'reinforce' }, 'Förstärk (stanna och försvara)'));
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
      const payload = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, Number(i.value) || 0]));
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
  const update = () => {
    const total = Object.values(inputs).reduce((s, i) => s + (Number(i.value) || 0), 0);
    need.textContent = `${Math.ceil(total / m.carry)} av ${m.free} lediga köpmän behövs (${m.carry} var). Restid ${fmtDur(travelMs(S.rules.merchantSpeed * (S.rules.clans[S.me.clan].speed || 1), t))}.`;
  };
  const rows = S.rules.resources.map(({ key, name }) => {
    inputs[key] = h('input', { type: 'number', min: 0, value: 0, class: 'num', oninput: update });
    return h('label', { class: 'unit-pick' }, h('span', {}, RES_ICON[key], ' ', name), inputs[key]);
  });
  update();
  return h('form', {
    class: 'send',
    onsubmit: async (e) => {
      e.preventDefault();
      const resources = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, Number(i.value) || 0]));
      await act('POST', `/api/village/${S.vid}/trade`, { x: t.x, y: t.y, resources }, 'Köpmännen är på väg.');
    },
  }, h('h3', {}, 'Skicka råvaror'), rows, need, h('button', {}, 'Skicka köpmän'));
}

// --- Reports ------------------------------------------------------------------------------------

function renderReports() {
  if (S.report) return renderReport(S.report);
  const list = S.reports || [];
  if (!list.length) return h('section', { class: 'panel' }, h('h2', {}, 'Rapporter'), h('p', { class: 'muted' }, 'Inga rapporter än.'));
  return h('section', { class: 'panel' },
    h('h2', {}, 'Rapporter'),
    h('table', { class: 'list' }, h('tbody', {}, list.map((r) =>
      h('tr', { class: r.read ? '' : 'unread', onclick: () => openReport(r.id) },
        h('td', {}, r.title),
        h('td', { class: 'right muted' }, fmtTime(r.created_at)))))));
}

async function openReport(id) {
  try {
    S.report = await api('GET', `/api/reports/${id}`);
    renderGame();
    loadMe().then(() => renderGame());
  } catch (e) {
    toast(e.message, true);
  }
}

function unitTable(rows) {
  const types = S.rules.unitOrder;
  return h('table', { class: 'list battle' },
    h('thead', {}, h('tr', {}, h('th', {}, ''), types.map((t) => h('th', { title: S.rules.units[t].name }, UNIT_ICON[t])))),
    h('tbody', {}, rows.map(([label, units]) =>
      h('tr', {}, h('td', {}, label), types.map((t) => h('td', {}, units ? fmtNum(units[t] || 0) : '?'))))));
}

function resLine(res) {
  return h('span', { class: 'cost' }, S.rules.resources.map(({ key }) => h('span', {}, RES_ICON[key], ' ', fmtNum(res?.[key] || 0))));
}

function renderReport(r) {
  const b = r.body;
  const back = h('button', { class: 'link', onclick: () => { S.report = null; loadReports().then(renderGame); } }, '← Alla rapporter');
  const del = h('button', { class: 'link', onclick: async () => { await api('DELETE', `/api/reports/${r.id}`); S.report = null; await loadReports(); renderGame(); } }, 'Radera');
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
          ? `👑 Jarlen tog över byn. Lojaliteten är nu ${b.conquest.loyalty} %.`
          : b.conquest.reason ?? `👑 Lojaliteten sjönk från ${b.conquest.before} % till ${b.conquest.loyalty} %.`,
        b.conquest.reason && b.conquest.before != null ? ` (${b.conquest.before} % → ${b.conquest.loyalty} %)` : '') : null);
  } else if (r.kind === 'scout') {
    parts.push(h('p', {}, `${placeName(b.attacker)} spanade på ${placeName(b.defender)}. Skickade ${b.sent.scout}, förlorade ${b.lost.scout}.`));
    if (b.intel) {
      parts.push(
        h('h3', {}, 'Råvaror'), h('p', {}, resLine(b.intel.resources)),
        h('h3', {}, 'Trupper i byn'), unitTable([['Antal', b.intel.troops]]),
        h('h3', {}, 'Byggnader'),
        h('p', {}, Object.entries(b.intel.buildings).filter(([, l]) => l > 0).map(([k, l]) => `${S.rules.buildings[k].name} ${l}`).join(' · ')));
    }
  } else if (r.kind === 'reinforce') {
    parts.push(h('p', {}, `Från ${placeName(b.from)} till ${placeName(b.to)}.`), unitTable([['Trupper', b.units]]));
  } else if (r.kind === 'trade') {
    parts.push(h('p', {}, `Från ${placeName(b.from)}: `, resLine(b.cargo)));
  } else if (r.kind === 'settle') {
    parts.push(h('p', {}, b.founded
      ? `Nybyggare från ${placeName(b.from)} har grundat ${placeName(b.to)}.`
      : `Nybyggarna från ${placeName(b.from)} kunde inte grunda en by på (${b.to.x}|${b.to.y}). ${b.reason} De är på väg hem.`));
  } else if (r.kind === 'alliance') {
    parts.push(b.alliance
      ? h('p', {}, `${b.by} bjuder in dig till fölaget ${b.alliance.name} [${b.alliance.tag}]. `,
        h('button', { class: 'link', onclick: () => switchTab('alliance') }, 'Svara under Fölag'))
      : h('p', {}, `${b.by} har tagit bort dig ur fölaget.`));
  } else if (r.kind === 'starvation') {
    parts.push(h('p', {}, 'Födan tog slut och trupper lämnade byn:'), unitTable([['Förlorade', b.lost]]),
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
    parts.push(h('p', { class: 'muted small' }, `Du har ${slots.used} av ${slots.allowed} möjliga byar${slots.pending ? ` och ${slots.pending} på väg` : ''}. Var femte nivå på Tingshuset ger plats för en till.`));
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
        h('tr', { class: m.read ? '' : 'unread', onclick: () => openMessage(m.id) },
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
  const inviteName = h('input', { placeholder: 'Hövdingens namn', required: true });
  const desc = h('textarea', { rows: 4, maxlength: 2000 }, a.description);
  return [invites,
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
            h('td', {}, m.role === 'leader' ? '👑 ' : '', m.name),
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
            h('td', {}, a.rank), h('td', {}, `${a.name} [${a.tag}]`), h('td', { class: 'right' }, a.members), h('td', { class: 'right' }, a.renown))))));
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
  if ((due && Date.now() - S.fetchedAt > 1500) || Date.now() - S.fetchedAt > 20_000) refresh();
}

function render() {
  if (!S.me) renderLogin();
  else renderGame();
}

async function start() {
  S.rules = S.rules || (await api('GET', '/api/rules'));
  await loadMe();
  if (S.me) await refresh();
  render();
}

setInterval(tick, 1000);
start().catch((e) => {
  document.getElementById('app').replaceChildren(h('p', { class: 'loading' }, `Kunde inte starta: ${e.message}`));
});
