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

## 3. E-mail (required: sign-up confirmation depends on it)

1. Create an account with a transactional e-mail provider (e.g. Postmark, Resend, Brevo or Amazon SES).
2. Add **artguard.me** as a sending domain. The provider gives you DNS records (SPF, DKIM and a return-path/CNAME);
   add them at the registrar and wait until the provider shows the domain as verified.
3. Copy the provider's SMTP settings into `SMTP_URL`, e.g. `smtps://USER:PASSWORD@smtp.provider.com:465`.
4. Also add a **DMARC** record (`_dmarc.artguard.me`, e.g. `v=DMARC1; p=none; rua=mailto:admin@artguard.me`) so mail is not marked as spam.
5. Make sure someone can receive mail at the `ADMIN_EMAIL` address (e.g. with your registrar's mail forwarding).

## 4. Environment variables

```
NODE_ENV=production
BASE_URL=https://artguard.me
DATA_DIR=/data
TRUST_PROXY=1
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
