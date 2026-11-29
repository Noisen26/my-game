import { html, fmtDate, fmtDay } from '../html.js';
import { csrfField, pageHead } from './layout.js';
import { PLANS } from '../plans.js';

const tabs = (path, unread = 0) => {
  const t = (href, label) => html`<a href="${href}" class="${path === href ? 'active' : ''}">${label}</a>`;
  return html`<nav class="tabs">
    ${t('/admin', 'Overview')}${t('/admin/disputes', 'Disputes')}${t('/admin/users', 'Users')}${t('/admin/offenders', 'Repeat sellers')}${t('/admin/inbox', unread ? `Inbox (${unread})` : 'Inbox')}${t('/admin/log', 'Audit log')}
  </nav>`;
};
let unreadCount = 0;
export const setUnread = (n) => (unreadCount = n);
const shell = (path, body) => html`<p class="eyebrow">Admin</p>${tabs(path, unreadCount)}${body}`;

const disputeBadge = (d) =>
  d.status === 'open'
    ? html`<span class="badge badge-new">Open</span>`
    : html`<span class="badge ${d.resolution === 'upheld' ? 'badge-removed' : ''}">${d.resolution === 'upheld' ? 'Upheld' : 'Rejected'}</span>`;

const disputeTable = (rows) =>
  rows.length
    ? html`<div class="table-wrap"><table class="table">
        <thead><tr><th>Received</th><th>Artwork</th><th>Reported by</th><th>Status</th><th></th></tr></thead>
        <tbody>${rows.map(
          (d) => html`<tr>
            <td class="nowrap">${fmtDay(d.created_at)}</td>
            <td>${d.title ?? html`<span class="muted">deleted (${d.artwork_id})</span>`}${d.owner_handle ? html`<div class="small muted">@${d.owner_handle}</div>` : ''}</td>
            <td>${d.name}<div class="small muted">${d.email}</div></td>
            <td>${disputeBadge(d)}</td>
            <td><a href="/admin/disputes/${d.id}">Open →</a></td>
          </tr>`,
        )}</tbody></table></div>`
    : html`<p class="empty">Nothing here.</p>`;

export function overview({ stats, open }) {
  const stat = (n, label, href, alert) => html`<a class="stat ${alert && n ? 'stat-alert' : ''}" href="${href}"><strong>${n}</strong><span>${label}</span></a>`;
  return shell(
    '/admin',
    html`${pageHead('Moderation')}
<div class="stats">
  ${stat(stats.openDisputes, 'open disputes', '/admin/disputes', true)}
  ${stat(stats.users, 'users', '/admin/users')}
  ${stat(stats.artworks, 'artworks', '/admin/users')}
  ${stat(stats.suspended, 'suspended users', '/admin/users?filter=suspended')}
  ${stat(stats.hidden, 'hidden artworks', '/admin/users')}
  ${stat(stats.matches, 'matches found', '/admin')}
  ${stat(stats.watches, 'monitored pages', '/admin')}
  ${stat(stats.blockedWatches, 'pages blocking the monitor', '/admin')}
  ${stat(stats.offenders, 'repeat sellers watched', '/admin/offenders')}
  ${stats.api.map(([p, n, max]) => stat(`${n} / ${max}`, `${p} API calls today`, '/admin'))}
  ${stat(stats.searches, `web searches this month${stats.searchProvider ? ` (${stats.searchProvider})` : ''}`, '/admin')}
</div>
<h2>Open disputes</h2>
${disputeTable(open)}`,
  );
}

export function disputes({ rows, status }) {
  const f = (key, label) => html`<a href="/admin/disputes?status=${key}" class="${status === key ? 'active' : ''}">${label}</a>`;
  return shell('/admin/disputes', html`${pageHead('Disputes', 'Reports that an artwork was registered by someone who is not its author.')}
<nav class="filters">${f('open', 'Open')}${f('resolved', 'Resolved')}${f('all', 'All')}</nav>
${disputeTable(rows)}`);
}

const actionForm = (csrf, action, label, { danger = false, confirm = '', note = true, extra = '' } = {}) => html`
<form method="post" action="${action}" class="form admin-action" ${confirm ? html`data-confirm="${confirm}"` : ''}>
  ${csrfField(csrf)}${extra}
  ${note ? html`<input name="note" maxlength="500" placeholder="Reason (shown to the people notified)">` : ''}
  <button class="btn btn-small ${danger ? 'btn-danger' : 'btn-ghost'}">${label}</button>
</form>`;

export function disputeDetail({ csrf, d, a, src, owner, ownerStats, others }) {
  return shell(
    '/admin/disputes',
    html`${pageHead(`Dispute #${d.id}`, html`Received ${fmtDate(d.created_at)} · ${disputeBadge(d)}`)}
<div class="two-col">
  <div>
    <section class="card-form">
      <h3>Report</h3>
      <p><strong>${d.name}</strong> &lt;${d.email}&gt;</p>
      <p class="desc">${d.message}</p>
      ${d.status !== 'open' ? html`<p class="small muted">Resolved ${fmtDate(d.resolved_at)}: ${d.resolution}</p>` : ''}
    </section>
    ${others.length
      ? html`<h3>Other disputes from this address or about this artwork</h3>
        <ul class="plain">${others.map((o) => html`<li><a href="/admin/disputes/${o.id}">#${o.id} · ${fmtDay(o.created_at)}</a> ${disputeBadge(o)}</li>`)}</ul>`
      : ''}
  </div>
  <div>
    ${a
      ? html`<section class="card-form">
          <h3>Artwork</h3>
          <img class="edit-img" src="${src}" alt="${a.title}">
          <p><a href="/a/${a.id}">${a.title}</a>${a.hidden_at ? html` <span class="badge badge-new">Hidden</span>` : ''}</p>
          <dl class="kv small">
            <dt>Registered</dt><dd>${fmtDate(a.created_at)}</dd>
            <dt>Original</dt><dd>${a.width} × ${a.height} px ${a.format.toUpperCase()}</dd>
            <dt>SHA-256</dt><dd><code class="hash">${a.sha256}</code></dd>
          </dl>
        </section>`
      : html`<p class="flash flash-err">The artwork has been deleted.</p>`}
    ${owner
      ? html`<section class="card-form">
          <h3>Owner</h3>
          <p><a href="/admin/users/${owner.id}">${owner.display_name}</a> (@${owner.handle}) · ${owner.email}
            ${owner.suspended_at ? html` <span class="badge badge-new">Suspended</span>` : ''}</p>
          <p class="small muted">Joined ${fmtDay(owner.created_at)} · ${ownerStats.artworks} artworks · ${ownerStats.disputes} disputes against them</p>
        </section>`
      : ''}
  </div>
</div>
${d.status === 'open'
  ? html`<h2>Decision</h2>
    <p class="small muted">Upholding hides the artwork, which also stops it from blocking the real author's registration, and notifies both parties.
    Rejecting keeps it as it is and notifies the reporter.</p>
    <form method="post" action="/admin/disputes/${d.id}/uphold" class="form card-form decision" data-confirm="Apply this decision and notify the people involved?">
      ${csrfField(csrf)}
      <label>Reason (included in the e-mails)
        <textarea name="note" rows="2" maxlength="500" placeholder="e.g. Earlier publication on Instagram verified."></textarea></label>
      <div class="row-buttons">
        <button class="btn btn-danger" name="suspend" value="0">Uphold: hide artwork</button>
        <button class="btn btn-danger" name="suspend" value="1">Uphold and suspend owner</button>
        <button class="btn btn-ghost" formaction="/admin/disputes/${d.id}/reject">Reject report</button>
      </div>
    </form>`
  : ''}`,
  );
}

export function users({ rows, q, filter }) {
  return shell(
    '/admin/users',
    html`${pageHead('Users')}
<form method="get" action="/admin/users" class="search-row">
  <input name="q" value="${q}" placeholder="Search e-mail, handle or name">
  <select name="filter"><option value="">All</option><option value="suspended" ${filter === 'suspended' ? 'selected' : ''}>Suspended</option><option value="admin" ${filter === 'admin' ? 'selected' : ''}>Admins</option></select>
  <button class="btn btn-small">Search</button>
</form>
${rows.length
  ? html`<div class="table-wrap"><table class="table">
      <thead><tr><th>User</th><th>Plan</th><th>Joined</th><th>Artworks</th><th>Disputes</th><th>Status</th></tr></thead>
      <tbody>${rows.map(
        (u) => html`<tr>
          <td><a href="/admin/users/${u.id}">${u.display_name}</a><div class="small muted">@${u.handle} · ${u.email}</div></td>
          <td>${PLANS[u.plan]?.name ?? u.plan}${u.comp_plan ? html` <span class="small muted">(granted)</span>` : ''}</td>
          <td class="nowrap">${fmtDay(u.created_at)}</td>
          <td>${u.artworks}</td>
          <td>${u.disputes}</td>
          <td>${u.suspended_at ? html`<span class="badge badge-new">Suspended</span>` : u.is_admin ? html`<span class="badge">Admin</span>` : ''}</td>
        </tr>`,
      )}</tbody></table></div>
    <p class="small muted">Showing up to 100 users.</p>`
  : html`<p class="empty">No users found.</p>`}`,
  );
}

export function userDetail({ csrf, u, items, thumb, disputes: ds, watches }) {
  return shell(
    '/admin/users',
    html`${pageHead(u.display_name, html`@${u.handle} · ${u.email} · joined ${fmtDay(u.created_at)}${u.is_admin ? html` · <span class="badge">Admin</span>` : ''}`)}
${u.suspended_at
  ? html`<div class="flash flash-err">Suspended ${fmtDate(u.suspended_at)}${u.suspended_reason ? html`: ${u.suspended_reason}` : ''}</div>
    ${actionForm(csrf, `/admin/users/${u.id}/unsuspend`, 'Lift suspension', { note: false })}`
  : u.is_admin
    ? html`<p class="small muted">Admins cannot be suspended from the web. Revoke with <code>node scripts/admin.js revoke</code> first.</p>`
    : actionForm(csrf, `/admin/users/${u.id}/suspend`, 'Suspend user', { danger: true, confirm: 'Suspend this user? They are signed out, their works are hidden and their monitor stops.' })}
<section class="card-form admin-plan">
  <h3>Plan: ${PLANS[u.plan]?.name ?? u.plan}</h3>
  <p class="small muted">E-mail ${u.email_verified_at ? 'confirmed' : 'not confirmed'}.
    ${u.sub_status ? html`Stripe subscription: ${PLANS[u.sub_plan]?.name ?? '?'} (${u.sub_status}${u.sub_cancel_at_period_end ? ', cancels at period end' : ''}).` : 'No Stripe subscription.'}</p>
  <form method="post" action="/admin/users/${u.id}/plan" class="search-row">
    ${csrfField(csrf)}
    <select name="plan">
      <option value="">No granted plan</option>
      ${Object.values(PLANS).filter((p) => p.key !== 'free').map((p) => html`<option value="${p.key}" ${u.comp_plan === p.key ? 'selected' : ''}>Grant ${p.name} for free</option>`)}
    </select>
    <button class="btn btn-small btn-ghost">Save</button>
  </form>
</section>
<h2>Artworks (${items.length})</h2>
${items.length
  ? html`<div class="grid">${items.map(
      (a) => html`<div class="card">
        <a class="card-img" href="/a/${a.id}"><img src="${thumb(a.id)}" alt="${a.title}" loading="lazy"></a>
        <div class="card-body">
          <strong>${a.title}</strong>
          <span class="small muted">${fmtDay(a.created_at)}</span>
          ${a.hidden_at ? html`<span class="badge badge-new">Hidden</span>` : ''}
          ${a.hidden_at
            ? actionForm(csrf, `/admin/artworks/${a.id}/unhide`, 'Unhide', { note: false })
            : actionForm(csrf, `/admin/artworks/${a.id}/hide`, 'Hide', { confirm: 'Hide this artwork from the public?' })}
          ${actionForm(csrf, `/admin/artworks/${a.id}/delete`, 'Delete', { danger: true, confirm: 'Delete this artwork and its files permanently?' })}
        </div>
      </div>`,
    )}</div>`
  : html`<p class="empty">No artworks.</p>`}
<h2>Disputes against this user</h2>
${ds.length ? html`<ul class="plain">${ds.map((d) => html`<li><a href="/admin/disputes/${d.id}">#${d.id} · ${d.title ?? d.artwork_id} · ${fmtDay(d.created_at)}</a> ${disputeBadge(d)}</li>`)}</ul>` : html`<p class="muted small">None.</p>`}
<h2>Monitored pages (${watches.length})</h2>
${watches.length ? html`<ul class="plain small">${watches.map((w) => html`<li><span class="trunc">${w.url}</span><span class="muted">${w.last_status || ''}</span></li>`)}</ul>` : html`<p class="muted small">None.</p>`}`,
  );
}

export function log({ rows }) {
  return shell(
    '/admin/log',
    html`${pageHead('Audit log', 'Every moderation action, newest first.')}
${rows.length
  ? html`<div class="table-wrap"><table class="table">
      <thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Target</th><th>Note</th></tr></thead>
      <tbody>${rows.map(
        (r) => html`<tr><td class="nowrap">${fmtDate(r.created_at)}</td><td>${r.admin_handle ? `@${r.admin_handle}` : '-'}</td>
          <td><code>${r.action}</code></td><td>${r.target}</td><td class="small">${r.note}</td></tr>`,
      )}</tbody></table></div>`
  : html`<p class="empty">No actions yet.</p>`}`,
  );
}

export function offenders({ csrf, rows }) {
  return shell(
    '/admin/offenders',
    html`${pageHead('Repeat sellers', 'Shops where copies were found. They are re-scanned daily for every artist\'s work. A shop stops being scanned when all its matches are marked "Not a copy".')}
${rows.length
  ? html`<div class="table-wrap"><table class="table">
      <thead><tr><th>Shop</th><th>Matches</th><th>First seen</th><th>Last scan</th><th></th></tr></thead>
      <tbody>${rows.map(
        (o) => html`<tr class="${o.active ? '' : 'inactive'}">
          <td><a href="${o.url}" rel="noopener noreferrer nofollow" target="_blank">${o.label}</a><div class="small muted">${o.kind}</div></td>
          <td>${o.match_count}</td>
          <td class="nowrap">${fmtDay(o.first_seen_at)}</td>
          <td class="small">${o.last_checked_at ? html`${fmtDate(o.last_checked_at)}<br>${o.last_status}` : 'Not yet'}</td>
          <td><form method="post" action="/admin/offenders/${o.id}/toggle" class="inline">${csrfField(csrf)}<button class="link">${o.active ? 'Pause' : 'Resume'}</button></form></td>
        </tr>`,
      )}</tbody></table></div>`
  : html`<p class="empty">No repeat sellers yet.</p>`}`,
  );
}

export function inboxList({ rows, box, view, mailboxes, domain, live, sending }) {
  const f = (key, label, extra = '') => html`<a href="/admin/inbox?${key}${extra}" class="${(view === 'archived' ? 'archived' : box || 'all') === label.toLowerCase().split('@')[0] || (label === 'All' && !box && view !== 'archived') ? 'active' : ''}">${label}</a>`;
  return shell(
    '/admin/inbox',
    html`${pageHead('Inbox', `Mail sent to the site's addresses at ${domain}.`)}
${!live ? html`<div class="flash flash-err">Not receiving mail yet: INBOUND_MAIL_PUBLIC_KEY is not set on the server.</div>` : ''}
${!sending ? html`<div class="flash flash-err">Replies cannot be sent yet: outgoing mail (SMTP_URL) is not configured.</div>` : ''}
<nav class="filters">
  ${f('', 'All')}
  ${mailboxes.map((m) => f(`box=${m}`, `${m}@`))}
  ${f('view=archived', 'Archived')}
</nav>
${rows.length
  ? html`<div class="table-wrap"><table class="table inbox-table">
      <thead><tr><th>From</th><th>Subject</th><th>To</th><th>Received</th></tr></thead>
      <tbody>${rows.map(
        (m) => html`<tr class="${m.read_at ? '' : 'unread'}">
          <td><a href="/admin/inbox/${m.id}">${m.from_name || m.from_addr}</a>${m.from_name ? html`<div class="small muted">${m.from_addr}</div>` : ''}</td>
          <td><a href="/admin/inbox/${m.id}">${m.subject}</a>${m.replied_at ? html` <span class="badge badge-ok">Replied</span>` : ''}
            <div class="small muted trunc">${m.body.slice(0, 140)}</div></td>
          <td class="small">${m.mailbox}@</td>
          <td class="nowrap small">${fmtDate(m.received_at)}</td>
        </tr>`,
      )}</tbody></table></div>`
  : html`<p class="empty">No messages.</p>`}`,
  );
}

export function inboxMessage({ csrf, m, replies, attachments, domain, sending }) {
  return shell(
    '/admin/inbox',
    html`${pageHead(m.subject, html`From <strong>${m.from_name || m.from_addr}</strong> &lt;${m.from_addr}&gt; to ${m.to_addr} · ${fmtDate(m.received_at)}`)}
<div class="row-buttons">
  <a class="btn btn-ghost btn-small" href="/admin/inbox">← Inbox</a>
  <a class="btn btn-ghost btn-small" href="/admin/inbox/${m.id}/raw">Download original (.eml)</a>
  <form method="post" action="/admin/inbox/${m.id}/${m.archived_at ? 'unarchive' : 'archive'}" class="inline">${csrfField(csrf)}<button class="btn btn-ghost btn-small">${m.archived_at ? 'Move to inbox' : 'Archive'}</button></form>
  <form method="post" action="/admin/inbox/${m.id}/unread" class="inline">${csrfField(csrf)}<button class="btn btn-ghost btn-small">Mark unread</button></form>
</div>
<article class="card-form mail-body"><pre>${m.body || '(empty message)'}</pre></article>
${attachments.length
  ? html`<p class="small muted">Attachments (in the original .eml): ${attachments.map((a) => `${a.name} (${Math.max(1, Math.round(a.size / 1024))} KB)`).join(', ')}.
      Open attachments only from senders you trust.</p>`
  : ''}
${replies.map((r) => html`<article class="card-form mail-reply"><p class="small muted">Reply sent ${fmtDate(r.sent_at)}${r.handle ? ` by @${r.handle}` : ''}</p><pre>${r.body}</pre></article>`)}
<form method="post" action="/admin/inbox/${m.id}/reply" class="form card-form">
  ${csrfField(csrf)}
  <h3>Reply from ${m.mailbox}@${domain} to ${m.reply_to || m.from_addr}</h3>
  <textarea name="body" rows="8" required maxlength="20000"></textarea>
  <button class="btn" ${sending ? '' : 'disabled'}>Send reply</button>
  ${sending ? '' : html`<p class="small muted">Outgoing mail is not configured yet.</p>`}
</form>`,
  );
}
