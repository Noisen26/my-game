// Sends mail via SMTP when SMTP_URL is set; otherwise logs it (and keeps an
// in-memory outbox so tests and local development can read the messages).
import nodemailer from 'nodemailer';

export function createMailer(cfg) {
  const outbox = [];
  const transport = cfg.smtpUrl ? nodemailer.createTransport(cfg.smtpUrl) : null;
  return {
    configured: !!transport,
    outbox,
    async send({ to, subject, text, from, inReplyTo, references, strict = false }) {
      const msg = { from: from || cfg.mailFrom, to, subject, text, ...(inReplyTo ? { inReplyTo } : {}), ...(references ? { references } : {}) };
      if (!transport) {
        outbox.push(msg);
        if (outbox.length > 100) outbox.shift();
        if (!cfg.quiet) console.log(`[mail] (SMTP_URL not set, not sent) to=${to} subject="${subject}"\n${text}\n`);
        return;
      }
      try {
        await transport.sendMail(msg);
      } catch (e) {
        console.error('[mail] failed:', e.message);
        if (strict) throw e; // e.g. replies from the inbox report failures to the admin
      }
    },
  };
}
