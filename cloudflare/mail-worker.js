// Cloudflare Email Worker for artguard.me.
// Email Routing hands every message for support@, hello@, admin@, legal@ and
// privacy@artguard.me to this Worker. It signs the raw message with an Ed25519
// private key (Worker secret SIGNING_KEY, PKCS#8, base64) and POSTs it to the
// site, which verifies it with the matching public key.
//
// Bindings: SIGNING_KEY (secret), INBOX_URL (plain text, e.g. https://artguard.me/inbound-email)

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export default {
  async email(message, env) {
    const raw = await new Response(message.raw).arrayBuffer();
    const ts = Math.floor(Date.now() / 1000);
    const digest = hex(await crypto.subtle.digest('SHA-256', raw));
    const payload = `${ts}.${digest}.${message.from}.${message.to}`;
    const key = await crypto.subtle.importKey('pkcs8', unb64(env.SIGNING_KEY), { name: 'Ed25519' }, false, ['sign']);
    const signature = b64(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(payload)));

    const res = await fetch(env.INBOX_URL, {
      method: 'POST',
      body: raw,
      headers: {
        'content-type': 'message/rfc822',
        'user-agent': 'ARTGUARD-Mail-Worker/1.0',
        // Percent-encoded: HTTP headers cannot carry non-Latin-1 addresses (e.g. 用户@example.cn).
        'x-mail-from': encodeURIComponent(message.from),
        'x-mail-to': encodeURIComponent(message.to),
        'x-artguard-timestamp': String(ts),
        'x-artguard-signature': signature,
      },
    });
    if (!res.ok) {
      // The sender gets a bounce instead of the message silently disappearing.
      message.setReject(`Mailbox temporarily unavailable (${res.status}). Please try again later.`);
    }
  },
};
