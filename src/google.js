// Sign in with Google (OpenID Connect, authorization code flow with PKCE).
//
// The ID token is received directly from Google's token endpoint over TLS
// in exchange for a one-time code and our client secret, so, as OpenID
// Connect Core §3.1.3.7 allows, its signature does not need to be checked
// separately. We still check issuer, audience, expiry and nonce.
//
// Short-lived state (login attempts, unfinished sign-ups) is kept in the
// oauth_states table, keyed by the hash of a random token that also sits in
// an HttpOnly cookie, so a callback only works in the browser that started it.
import { createHash } from 'node:crypto';
import { newToken, tokenHash, safeEqual } from './security.js';

const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const STATE_MIN = 10;
const PENDING_MIN = 30;

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function decodeJwt(jwt) {
  const part = String(jwt || '').split('.')[1];
  if (!part) throw new Error('No ID token');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

export function createGoogle({ db, cfg, fetchImpl = (...a) => fetch(...a) }) {
  const enabled = !!(cfg.googleClientId && cfg.googleClientSecret);
  const authUrl = cfg.googleAuthUrl || 'https://accounts.google.com/o/oauth2/v2/auth';
  const tokenUrl = cfg.googleTokenUrl || 'https://oauth2.googleapis.com/token';
  const redirectUri = `${cfg.baseUrl}/auth/google/callback`;

  const put = (kind, data, minutes) => {
    const token = newToken();
    db.run('DELETE FROM oauth_states WHERE expires_at < ?', Date.now());
    db.run('INSERT INTO oauth_states (token_hash, kind, data, expires_at) VALUES (?, ?, ?, ?)', tokenHash(token), kind, JSON.stringify(data), Date.now() + minutes * 60e3);
    return token;
  };
  const peek = (kind, token) => {
    if (!token) return null;
    const row = db.one('SELECT * FROM oauth_states WHERE token_hash = ? AND kind = ? AND expires_at > ?', tokenHash(String(token)), kind, Date.now());
    return row ? JSON.parse(row.data) : null;
  };
  const take = (kind, token) => {
    const data = peek(kind, token);
    if (data) db.run('DELETE FROM oauth_states WHERE token_hash = ?', tokenHash(String(token)));
    return data;
  };

  /** Starts a sign-in. intent: login | link | confirm. Returns the URL to send the browser to and the state for its cookie. */
  function start({ intent = 'login', next = '/dashboard', userId = null, loginHint = '' } = {}) {
    const verifier = newToken(32);
    const nonce = newToken(16);
    const state = put('state', { intent, next, userId, verifier, nonce }, STATE_MIN);
    const q = new URLSearchParams({
      client_id: cfg.googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    if (loginHint) q.set('login_hint', loginHint);
    return { url: `${authUrl}?${q}`, state };
  }

  /** Completes a sign-in. Throws on anything unexpected. */
  async function finish({ state, cookieState, code }) {
    if (!state || !cookieState || !safeEqual(String(state), String(cookieState))) throw new Error('state mismatch');
    const saved = take('state', state);
    if (!saved) throw new Error('state expired');
    if (!code) throw new Error('no code');
    const r = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: cfg.googleClientId,
        client_secret: cfg.googleClientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: saved.verifier,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.id_token) throw new Error(`token endpoint: ${r.status} ${body.error || ''}`.trim());
    const t = decodeJwt(body.id_token);
    if (!ISSUERS.has(t.iss)) throw new Error('wrong issuer');
    if ((Array.isArray(t.aud) ? !t.aud.includes(cfg.googleClientId) : t.aud !== cfg.googleClientId)) throw new Error('wrong audience');
    if (!t.exp || t.exp * 1000 < Date.now() - 60e3) throw new Error('expired');
    if (!t.nonce || !safeEqual(String(t.nonce), saved.nonce)) throw new Error('nonce mismatch');
    if (!t.sub) throw new Error('no subject');
    return {
      saved,
      profile: {
        sub: String(t.sub),
        email: String(t.email || '').toLowerCase(),
        emailVerified: t.email_verified === true || t.email_verified === 'true',
        name: String(t.name || t.given_name || '').slice(0, 80),
      },
    };
  }

  return {
    enabled,
    redirectUri,
    start,
    finish,
    savePending: (profile, next) => put('signup', { ...profile, next }, PENDING_MIN),
    pending: (token) => peek('signup', token),
    takePending: (token) => take('signup', token),
  };
}
