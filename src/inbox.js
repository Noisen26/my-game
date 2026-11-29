// The site's own mailbox. Mail to support@, hello@, admin@, legal@ and
// privacy@artguard.me is received by Cloudflare Email Routing, handed to a
// small Cloudflare Worker (cloudflare/mail-worker.js), which signs it with an
// Ed25519 key that never leaves Cloudflare and POSTs it here. We verify the
// signature with the public key (INBOUND_MAIL_PUBLIC_KEY), store the message
// and show it to admins under /admin/inbox, where they can also reply.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { simpleParser } from 'mailparser';
import { now } from './db.js';

export const MAILBOXES = ['support', 'hello', 'admin', 'legal', 'privacy'];
const MAX_SKEW_SEC = 600;

export function createInbox({ db, cfg, mailer, log = console }) {
  const dir = join(cfg.dataDir, 'mail');
  mkdirSync(dir, { recursive: true });
  let publicKey = null;
  try {
    if (cfg.inboundMailPublicKey) publicKey = createPublicKey({ key: Buffer.from(cfg.inboundMailPublicKey, 'base64'), format: 'der', type: 'spki' });
  } catch (e) {
    log.error?.('[inbox] INBOUND_MAIL_PUBLIC_KEY is not a valid Ed25519 public key:', e.message);
  }

  const signedPayload = (ts, raw, from, to) => `${ts}.${createHash('sha256').update(raw).digest('hex')}.${from}.${to}`;

  const hdr = (req, name) => {
    try {
      return decodeURIComponent(req.get(name) || '');
    } catch {
      return req.get(name) || '';
    }
  };

  function verifyRequest(req, raw) {
    if (!publicKey) return false;
    const ts = Number(req.get('x-artguard-timestamp'));
    const sig = req.get('x-artguard-signature') || '';
    if (!ts || Math.abs(Date.now() / 1000 - ts) > MAX_SKEW_SEC) return false;
    try {
      return verify(null, Buffer.from(signedPayload(ts, raw, hdr(req, 'x-mail-from'), hdr(req, 'x-mail-to'))), publicKey, Buffer.from(sig, 'base64'));
    } catch {
      return false;
    }
  }

  async function receive({ raw, envelopeFrom, envelopeTo }) {
    const mail = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
    const to = String(envelopeTo || mail.to?.value?.[0]?.address || '').toLowerCase();
    const mailbox = MAILBOXES.find((m) => to.startsWith(`${m}@`)) || 'support';
    const from = mail.from?.value?.[0] || { address: envelopeFrom, name: '' };
    const text =
      (mail.text && mail.text.trim()) ||
      (mail.html ? String(mail.html).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim() : '');
    const r = db.run(
      `INSERT INTO inbox (mailbox, to_addr, from_addr, from_name, reply_to, subject, body, message_id, in_reply_to, references_hdr, attachments, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      mailbox, to, String(from.address || envelopeFrom || '').toLowerCase(), from.name || '', mail.replyTo?.value?.[0]?.address || '',
      (mail.subject || '(no subject)').slice(0, 500), (text.length > 200_000 ? `${text.slice(0, 200_000)}\n\n[Message truncated here. Download the original .eml to read all of it.]` : text), mail.messageId || '', mail.inReplyTo || '',
      Array.isArray(mail.references) ? mail.references.join(' ') : mail.references || '',
      JSON.stringify((mail.attachments || []).map((a) => ({ name: a.filename || 'attachment', type: a.contentType, size: a.size }))), now(),
    );
    const id = Number(r.lastInsertRowid);
    await writeFile(join(dir, `${id}.eml`), raw, { mode: 0o600 });
    return id;
  }

  /** Express handler for POST /inbound-email (raw body). */
  async function handler(req, res) {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!raw.length || !verifyRequest(req, raw)) return res.status(401).json({ error: 'bad signature' });
    try {
      // A replayed delivery (same bytes within a day) is acknowledged but not stored twice.
      const rawSha = createHash('sha256').update(raw).digest('hex');
      const dup = db.one('SELECT id FROM inbox WHERE raw_sha256 = ? AND received_at > ?', rawSha, new Date(Date.now() - 864e5).toISOString());
      if (dup) return res.json({ ok: true, id: dup.id, duplicate: true });
      const id = await receive({ raw, envelopeFrom: hdr(req, 'x-mail-from'), envelopeTo: hdr(req, 'x-mail-to') });
      db.run('UPDATE inbox SET raw_sha256 = ? WHERE id = ?', rawSha, id);
      res.json({ ok: true, id });
    } catch (e) {
      log.error?.('[inbox] could not store message:', e.message);
      res.status(500).json({ error: 'could not store' });
    }
  }

  async function reply(id, adminUser, text) {
    if (!mailer.configured) throw new Error('Outgoing mail is not configured');
    const m = db.one('SELECT * FROM inbox WHERE id = ?', id);
    if (!m) throw new Error('Message not found');
    const to = m.reply_to || m.from_addr;
    const subject = /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`;
    const quoted = m.body.split('\n').slice(0, 60).map((l) => `> ${l}`).join('\n');
    const domain = new URL(cfg.baseUrl).hostname;
    await mailer.send({
      from: `${cfg.siteName} <${m.mailbox}@${domain}>`,
      to,
      subject,
      text: `${text}\n\nOn ${m.received_at.slice(0, 16).replace('T', ' ')} UTC, ${m.from_name || m.from_addr} wrote:\n${quoted}`,
      inReplyTo: m.message_id || undefined,
      references: [m.references_hdr, m.message_id].filter(Boolean).join(' ') || undefined,
      strict: true,
    });
    db.run('INSERT INTO inbox_replies (inbox_id, admin_id, body, sent_at) VALUES (?, ?, ?, ?)', id, adminUser.id, text, now());
    db.run('UPDATE inbox SET replied_at = ?, read_at = COALESCE(read_at, ?) WHERE id = ?', now(), now(), id);
  }

  return {
    enabled: !!publicKey,
    handler,
    receive,
    reply,
    signedPayload,
    rawPath: (id) => join(dir, `${Number(id)}.eml`),
    raw: (id) => readFile(join(dir, `${Number(id)}.eml`)),
    unread: () => db.one('SELECT COUNT(*) n FROM inbox WHERE read_at IS NULL AND archived_at IS NULL').n,
  };
}
