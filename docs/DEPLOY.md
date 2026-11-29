# Launching artguard.me

A checklist for putting ARTGUARD online at **https://artguard.me**. The app is a single Docker container with one data
folder. It needs a host that can run Docker and keep a **persistent volume** mounted at `/data`.

> Run **one** instance only. The database is SQLite and rate limits are kept in memory, so do not scale to several replicas.

## 1. Host

Any Docker host with a persistent volume works: Railway, Render (paid plan with a disk), Fly.io, or a small VPS
(e.g. Hetzner) with Docker and Caddy in front. On a platform host:

1. Create a new service from the GitHub repository and branch. The `Dockerfile` in the repository root is detected automatically.
2. Add a volume mounted at **`/data`**.
3. Set the environment variables (step 4).
4. Deploy, and check `https://<temporary host address>/healthz` returns `{"ok":true}`.

## 2. Domain (DNS at your registrar)

1. In the host's settings, add the custom domains **artguard.me** and **www.artguard.me**.
2. The host shows which DNS records to create (usually an `A`/`ALIAS` record for `artguard.me` and a `CNAME` for `www`).
   Create exactly those at the registrar where you bought artguard.me.
3. HTTPS certificates are issued automatically once DNS has propagated (minutes to a few hours).
4. The app redirects `www.artguard.me` to `artguard.me` by itself.

## 2b. Cloudflare in front (artguard.me is on Cloudflare)

Cloudflare handles the domain, DNS, HTTPS and protection. The app itself runs on the Docker host from step 1.
(Cloudflare Containers cannot host it: their disks are ephemeral, and the app keeps its database, the originals and its signing key on disk.)

1. **DNS** (Cloudflare dashboard → artguard.me → DNS): create the records the host asks for. For `artguard.me` and `www`,
   that is usually a `CNAME` to the host's target; Cloudflare allows a CNAME at the root. Set them to **Proxied** (orange cloud).
   If the host cannot issue its certificate while proxied, set them to *DNS only* until the domain shows as verified there,
   then switch back to Proxied.
2. **SSL/TLS → Overview:** encryption mode **Full (strict)**. Never *Flexible*, which causes redirect loops and unencrypted traffic to the host.
3. **SSL/TLS → Edge Certificates:** turn on **Always Use HTTPS**.
4. **Security → Bots:** turn on **Block AI bots** (complements the app's own blocking). Leave **Bot Fight Mode off**:
   it cannot be bypassed for single paths on the free plan, and it would block Stripe's webhooks to `/stripe/webhook`.
   With Super Bot Fight Mode (paid), add a WAF skip rule for the path `/stripe/webhook`.
5. **Caching:** keep the defaults. Do **not** add a "Cache Everything" rule. Pages and image links are private and short-lived on purpose.
6. **Email → Email Routing:** create `admin@artguard.me` (and e.g. `support@artguard.me`) and forward it to your own inbox. This only
   *receives* mail. Sending still goes through the e-mail provider in step 3; add its SPF/DKIM records in Cloudflare DNS
   (mail records are never proxied). If you use Email Routing, merge its SPF entry and the provider's into **one** SPF record.
7. In the host's environment variables, add `CLIENT_IP_HEADER=cf-connecting-ip` so rate limits and view counts use the visitor's
   real address instead of Cloudflare's. (Someone who finds the host's own address could fake this header and bypass rate limits.
   To rule that out, put the host behind a Cloudflare Tunnel or allow only Cloudflare's IP ranges, if the host supports it.)

## 3. E-mail (required: sign-up confirmation depends on it)

1. Create an account with a transactional e-mail provider (e.g. Postmark, Resend, Brevo or Amazon SES).
2. Add **artguard.me** as a sending domain. The provider gives you DNS records (SPF, DKIM and a return-path/CNAME);
   add them at the registrar and wait until the provider shows the domain as verified.
3. Copy the provider's SMTP settings into `SMTP_URL`, e.g. `smtps://USER:PASSWORD@smtp.provider.com:465`.
4. Also add a **DMARC** record (`_dmarc.artguard.me`, e.g. `v=DMARC1; p=none; rua=mailto:admin@artguard.me`) so mail is not marked as spam.
5. Make sure someone can receive mail at the `ADMIN_EMAIL` address (e.g. with your registrar's mail forwarding).

## 3b. Mailbox (support@, hello@, admin@, legal@, privacy@artguard.me)

Incoming mail is shown under **Admin → Inbox**, where admins can read and reply. It works like this:
Cloudflare Email Routing hands each message to the Worker in `cloudflare/mail-worker.js`. The Worker signs it with an
Ed25519 private key (Worker secret `SIGNING_KEY`, which never leaves Cloudflare) and POSTs it to `/inbound-email`.
The site verifies it with the public key in `INBOUND_MAIL_PUBLIC_KEY`. Originals are kept as `.eml` files in `/data/mail`.

## 4. Environment variables

```
NODE_ENV=production
BASE_URL=https://artguard.me
DATA_DIR=/data
TRUST_PROXY=1
CLIENT_IP_HEADER=cf-connecting-ip
SMTP_URL=smtps://...
MAIL_FROM=ARTGUARD <no-reply@artguard.me>
ADMIN_EMAIL=admin@artguard.me
BETA_PLAN=artist            # remove when you start charging
```

Optional, when you have the keys: `GOOGLE_VISION_API_KEY`, `ETSY_API_KEY` + `ETSY_SHARED_SECRET`,
`EBAY_CLIENT_ID` + `EBAY_CLIENT_SECRET`, and the `STRIPE_*` variables (see `.env.example`).

## 5. First start

1. Open https://artguard.me, sign up with your own address and confirm it with the e-mail link.
   (That also proves the e-mail setup works.)
2. Make yourself admin, from the host's shell or console for the service:
   `node scripts/admin.js grant you@example.com`
3. Register a test artwork and check that the certificate shows **Signature valid** and, after a few minutes,
   that the OpenTimestamps proof can be downloaded.

## 6. Stripe (when you start charging)

Follow "Billing setup" in the README. The webhook URL is **https://artguard.me/stripe/webhook**.

## 7. Backups

Everything lives in `/data`: the database, the artists' original files and the signing key in `/data/keys`.
**Losing it means losing the originals and the site's signing identity.** Turn on the host's volume backups or
snapshots if it has them, and keep an off-site copy as well (e.g. a nightly job copying `/data` to object storage).
Test a restore once before launch.

## 8. Before inviting artists

- [ ] Sign-up, confirmation e-mail, password reset and alert e-mails arrive (check the spam folder too)
- [ ] `https://www.artguard.me` redirects to `https://artguard.me`
- [ ] `/robots.txt` and `/.well-known/tdmrep.json` are served
- [ ] Backups run and a restore has been tested
- [ ] Terms and privacy reviewed by a lawyer (seller details, right of withdrawal)

## Origin protection (Cloudflare → Railway)

Only traffic that has passed through Cloudflare is served. A Cloudflare transform rule
(zone artguard.me, phase `http_request_late_transform`, "ARTGUARD origin auth") sets the
request header `X-Origin-Auth` on every request; the Railway variable `ORIGIN_SECRET` holds
the same value. Requests without it get 403, except `/healthz`, `/stripe/webhook` and
`/inbound-email`, which are authenticated by their own signatures.

To rotate: first change the value in the Cloudflare rule, then `ORIGIN_SECRET` in Railway.
The site is unavailable for the short time between the two changes.

## Sign in with Google

1. Google Cloud Console → APIs & Services → OAuth consent screen: app name ARTGUARD, support e-mail,
   authorised domain `artguard.me`, links to https://artguard.me/privacy and /terms. Scopes: openid, email, profile
   (no sensitive scopes, so no Google review is needed). Publish the app ("In production").
2. Credentials → Create credentials → OAuth client ID → Web application.
   Authorised redirect URI: `https://artguard.me/auth/google/callback` (no JavaScript origins needed).
3. In Railway set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The Google buttons appear after the redeploy.

How accounts are matched: by Google account ID; otherwise by a Google-confirmed e-mail address, which links the
existing account. If that account had never confirmed its address, its password is removed (someone else may have
registered the address). Google-only accounts confirm deletion and e-mail changes by signing in with Google again.
