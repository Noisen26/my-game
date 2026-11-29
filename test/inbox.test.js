import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { startApp } from './helpers.js';
import worker from '../cloudflare/mail-worker.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUB = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const PRIV = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
let env, admin;

const email = ({ from = 'Mika Berg <mika@example.org>', to = 'support@artguard.me', subject = 'Question about my registration', body = 'Hello!\nCan I register prints of the same work?', extra = '' } = {}) =>
  [
    `From: ${from}`, `To: ${to}`, `Subject: ${subject}`, 'Message-ID: <abc123@example.org>', 'MIME-Version: 1.0', extra,
    'Content-Type: text/plain; charset=utf-8', '', body, '',
  ].filter((l) => l !== '').join('\r\n').replace('charset=utf-8\r\n', 'charset=utf-8\r\n\r\n');

/** Runs the real Cloudflare Worker against a fake Email Routing message. */
async function deliver(raw, { mailFrom = 'mika@example.org', rcptTo = 'support@artguard.me', key = PRIV } = {}) {
  let rejected = null;
  const message = { from: mailFrom, to: rcptTo, raw: new Blob([raw]).stream(), setReject: (r) => (rejected = r) };
  await worker.email(message, { SIGNING_KEY: key, INBOX_URL: `${env.base}/inbound-email` });
  return rejected;
}

before(async () => {
  env = await startApp({ inboundMailPublicKey: PUB, baseUrl: 'https://artguard.me' });
  admin = env.client();
  await admin.signup('boss');
  spawnSync(process.execPath, [new URL('../scripts/admin.js', import.meta.url).pathname, 'grant', 'boss@example.com'], { env: { ...process.env, DATA_DIR: env.dir } });
});
after(() => env.stop());

test('the Cloudflare Worker delivers signed mail and it lands in the inbox', async () => {
  assert.equal(await deliver(email()), null);
  const m = env.ctx.db.one('SELECT * FROM inbox');
  assert.equal(m.mailbox, 'support');
  assert.equal(m.from_addr, 'mika@example.org');
  assert.equal(m.from_name, 'Mika Berg');
  assert.equal(m.subject, 'Question about my registration');
  assert.match(m.body, /Can I register prints/);
  assert.equal(m.message_id, '<abc123@example.org>');
  assert.ok((await env.ctx.inbox.raw(m.id)).length > 50, 'original .eml kept');
});

test('mailboxes are recognised; HTML-only mail is shown as text without markup', async () => {
  const html = [
    'From: legal@shop.example', 'To: legal@artguard.me', 'Subject: Counter notice', 'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8', '', '<p>We dispute <b>your</b> claim.<script>alert(1)</script></p>', '',
  ].join('\r\n');
  await deliver(html, { mailFrom: 'legal@shop.example', rcptTo: 'legal@artguard.me' });
  const m = env.ctx.db.one(`SELECT * FROM inbox WHERE mailbox = 'legal'`);
  assert.equal(m.body, 'We dispute your claim.');
});

test('forged, tampered and stale deliveries are refused and bounced', async () => {
  const { privateKey: other } = generateKeyPairSync('ed25519');
  const wrongKey = other.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  assert.match(await deliver(email({ subject: 'forged' }), { key: wrongKey }), /temporarily unavailable \(401\)/);
  const before = env.ctx.db.one('SELECT COUNT(*) n FROM inbox').n;
  const raw = email();
  const r = await fetch(`${env.base}/inbound-email`, {
    method: 'POST', body: raw,
    headers: { 'x-mail-from': 'a@b.c', 'x-mail-to': 'support@artguard.me', 'x-artguard-timestamp': String(Math.floor(Date.now() / 1000) - 3600), 'x-artguard-signature': 'AAAA' },
  });
  assert.equal(r.status, 401);
  assert.equal(env.ctx.db.one('SELECT COUNT(*) n FROM inbox').n, before);
});

test('a replayed delivery is not stored twice; non-Latin-1 addresses do not crash the Worker', async () => {
  const before = env.ctx.db.one('SELECT COUNT(*) n FROM inbox').n;
  const raw = email({ subject: 'Replay me' });
  assert.equal(await deliver(raw), null);
  assert.equal(await deliver(raw), null);
  assert.equal(env.ctx.db.one('SELECT COUNT(*) n FROM inbox').n, before + 1);
  assert.equal(await deliver(email({ subject: 'Unicode sender', from: '用户 <用户@example.cn>' }), { mailFrom: '用户@example.cn' }), null);
  assert.equal(env.ctx.db.one(`SELECT from_addr FROM inbox WHERE subject = 'Unicode sender'`).from_addr, '用户@example.cn');
});

test('admins read, reply, archive; others cannot see the inbox', async () => {
  const overview = (await admin.text('/admin')).html;
  assert.match(overview, /Inbox \(\d+\)/);
  const list = (await admin.text('/admin/inbox')).html;
  assert.match(list, /Question about my registration/);
  assert.match(list, /Replies cannot be sent yet/);
  const id = env.ctx.db.one(`SELECT id FROM inbox WHERE mailbox = 'support'`).id;
  const page = (await admin.text(`/admin/inbox/${id}`)).html;
  assert.match(page, /Can I register prints/);
  assert.match(page, /Reply from support@artguard\.me to mika@example\.org/);
  assert.ok(env.ctx.db.one('SELECT read_at FROM inbox WHERE id = ?', id).read_at);
  const raw = await admin.get(`/admin/inbox/${id}/raw`);
  assert.equal(raw.headers.get('content-type'), 'message/rfc822');

  const before = env.ctx.db.one('SELECT replied_at FROM inbox WHERE id = ?', id).replied_at;
  assert.equal((await admin.post(`/admin/inbox/${id}/reply`, { body: 'not sent' })).headers.get('location'), `/admin/inbox/${id}?msg=reply-failed`);
  assert.equal(env.ctx.db.one('SELECT replied_at FROM inbox WHERE id = ?', id).replied_at, before, 'not marked as replied without outgoing mail');
  env.ctx.mailer.configured = true; // pretend SMTP is set up; the test mailer still only records the message
  await admin.post(`/admin/inbox/${id}/reply`, { body: 'Yes, each edition can be registered separately.' });
  const sent = env.ctx.mailer.outbox.at(-1);
  assert.equal(sent.to, 'mika@example.org');
  assert.equal(sent.from, 'ARTGUARD <support@artguard.me>');
  assert.equal(sent.subject, 'Re: Question about my registration');
  assert.equal(sent.inReplyTo, '<abc123@example.org>');
  assert.match(sent.text, /each edition[\s\S]*> Can I register prints/);
  assert.match((await admin.text(`/admin/inbox/${id}`)).html, /Reply sent/);

  await admin.post(`/admin/inbox/${id}/archive`);
  assert.ok(!(await admin.text('/admin/inbox')).html.includes('Question about my registration'));
  assert.match((await admin.text('/admin/inbox?view=archived')).html, /Question about my registration/);

  const user = env.client();
  await user.signup('nosy');
  assert.equal((await user.get('/admin/inbox')).status, 404);
  assert.equal((await user.get(`/admin/inbox/${id}/raw`)).status, 404);
});
