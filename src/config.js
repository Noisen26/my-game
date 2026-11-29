import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig(overrides = {}) {
  const env = process.env;
  const port = Number(env.PORT) || 3000;
  const cfg = {
    port,
    siteName: env.SITE_NAME || 'ARTGUARD',
    // Public base URL, used in watermarks, certificates and e-mails.
    baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    dataDir: env.DATA_DIR || join(ROOT, 'data'),
    secret: env.APP_SECRET || null, // HMAC secret for signed image URLs; generated and persisted if missing
    production: env.NODE_ENV === 'production',
    smtpUrl: env.SMTP_URL || null, // e.g. smtps://user:pass@smtp.example.com
    mailFrom: env.MAIL_FROM || 'ARTGUARD <no-reply@localhost>',
    otsCalendars: (env.OTS_CALENDARS || 'https://a.pool.opentimestamps.org,https://b.pool.opentimestamps.org')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    scheduler: env.DISABLE_SCHEDULER !== '1',
    // Public Bitcoin block explorers (Esplora API) used to check confirmed timestamps against block headers
    bitcoinApis: (env.BITCOIN_APIS || 'https://blockstream.info/api,https://mempool.space/api').split(',').map((s) => s.trim()).filter(Boolean),
    // Header carrying the real visitor IP from a CDN, e.g. cf-connecting-ip behind Cloudflare.
    // Only set this when the origin accepts traffic from the CDN alone, otherwise it can be spoofed.
    clientIpHeader: (env.CLIENT_IP_HEADER || '').toLowerCase() || null,
    // Shared secret that the CDN (Cloudflare transform rule) adds as X-Origin-Auth to every request.
    // When set, requests that bypass the CDN are refused, so CLIENT_IP_HEADER cannot be forged.
    originSecret: env.ORIGIN_SECRET && env.ORIGIN_SECRET.length >= 24 ? env.ORIGIN_SECRET : null,
    adminEmail: env.ADMIN_EMAIL || null,
    // One-time link to make the first admin when no shell is available: /admin-bootstrap?token=...
    // Works only while there is no admin at all. Remove the variable afterwards.
    bootstrapAdminToken: env.BOOTSTRAP_ADMIN_TOKEN && env.BOOTSTRAP_ADMIN_TOKEN.length >= 24 ? env.BOOTSTRAP_ADMIN_TOKEN : null,
    // Public key (base64 SPKI, Ed25519) of the Cloudflare mail Worker that delivers mail to the site's inbox
    inboundMailPublicKey: env.INBOUND_MAIL_PUBLIC_KEY || null, // receives false-claim reports
    trustProxy: env.TRUST_PROXY ? (/^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY) : 'loopback',
    // Reverse image search: 'google' (Cloud Vision Web Detection) or 'tineye'
    searchProvider: (env.SEARCH_PROVIDER || (env.GOOGLE_VISION_API_KEY ? 'google' : env.TINEYE_API_KEY ? 'tineye' : '')).toLowerCase(),
    googleVisionKey: env.GOOGLE_VISION_API_KEY || null,
    tineyeKey: env.TINEYE_API_KEY || null,
    searchIntervalDays: Number(env.SEARCH_INTERVAL_DAYS) || 7,
    searchMonthlyLimit: Number(env.SEARCH_MONTHLY_LIMIT) || 1000, // hard cap on paid API calls per calendar month
    // Marketplace APIs (official): new listings are visible there long before search engines index them
    etsyApiKey: env.ETSY_API_KEY || null,
    etsySharedSecret: env.ETSY_SHARED_SECRET || null,
    ebayClientId: env.EBAY_CLIENT_ID || null,
    ebayClientSecret: env.EBAY_CLIENT_SECRET || null,
    ebayMarketplace: env.EBAY_MARKETPLACE_ID || 'EBAY_US',
    etsyDailyLimit: Number(env.ETSY_DAILY_LIMIT) || 4000,
    ebayDailyLimit: Number(env.EBAY_DAILY_LIMIT) || 4000,
    marketSearchIntervalDays: Number(env.MARKET_SEARCH_INTERVAL_DAYS) || 3,
    // Hot mode: daily searches while an artwork is trending or has just been copied
    hotDays: Number(env.HOT_DAYS) || 28,
    hotViewThreshold: Number(env.HOT_VIEW_THRESHOLD) || 150, // views in 3 days
    // Repeat offenders: shops where a copy was found are re-scanned for every artist's work
    offenderRescanHours: Number(env.OFFENDER_RESCAN_HOURS) || 24,
    offendersPerTick: Number(env.OFFENDERS_PER_TICK) || 20,
    // Billing (Stripe). Without STRIPE_SECRET_KEY the site runs without payments.
    stripeSecretKey: env.STRIPE_SECRET_KEY || null,
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || null,
    stripePrices: {
      artist: { monthly: env.STRIPE_PRICE_ARTIST_MONTHLY || null, yearly: env.STRIPE_PRICE_ARTIST_YEARLY || null },
      studio: { monthly: env.STRIPE_PRICE_STUDIO_MONTHLY || null, yearly: env.STRIPE_PRICE_STUDIO_YEARLY || null },
    },
    currency: env.CURRENCY || 'USD',
    // During a beta, every new account gets this plan for free (e.g. "artist").
    signupPlan: env.BETA_PLAN || null,
    // Sign in with Google (OAuth client of type "Web application"; redirect URI <BASE_URL>/auth/google/callback).
    googleClientId: env.GOOGLE_CLIENT_ID || null,
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || env.GOOGLE_SECRET || null,
    previewMaxPx: 1000,
    maxUploadBytes: 40 * 1024 * 1024,
    maxArtworksPerUser: Number(env.MAX_ARTWORKS_PER_USER) || 500,
    maxWatchesPerUser: Number(env.MAX_WATCHES_PER_USER) || 1000, // hard safety cap; plans set the real limits
    rescanHours: Number(env.RESCAN_HOURS) || 24,
    ...overrides,
  };
  cfg.host = new URL(cfg.baseUrl).host;
  return cfg;
}
