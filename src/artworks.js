// Artwork registration, storage and perceptual matching.
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect, makePreview, makeThumb, sha256, fingerprint } from './imaging.js';
import { signCertificate } from './timestamp.js';
import { readFile } from 'node:fs/promises';
import { artworkSignature, analyseSuspect, prepare, compare } from './match.js';
import { now } from './db.js';

export class UserError extends Error {
  constructor(message, extra = {}) {
    super(message);
    Object.assign(this, extra);
  }
}

export function createArtworks({ db, cfg, secrets }) {
  const dirs = { originals: join(cfg.dataDir, 'originals'), previews: join(cfg.dataDir, 'previews'), thumbs: join(cfg.dataDir, 'thumbs') };
  Object.values(dirs).forEach((d) => mkdirSync(d, { recursive: true }));

  const newId = () => {
    for (;;) {
      const id = randomBytes(6).toString('base64url');
      if (/^[A-Za-z0-9]/.test(id) && !db.one('SELECT 1 FROM artworks WHERE id = ?', id)) return id;
    }
  };

  // Publicly visible: not hidden by moderators and the owner is not suspended.
  const VISIBLE = 'a.hidden_at IS NULL AND u.suspended_at IS NULL';
  const SELECT = 'SELECT a.*, u.handle, u.display_name, u.suspended_at AS owner_suspended_at FROM artworks a JOIN users u ON u.id = a.user_id';

  // In-memory index of prepared signatures (id -> { user_id, entries }).
  let index = null;
  const loadIndex = () => {
    if (index) return index;
    index = new Map();
    for (const r of db.all('SELECT id, user_id, sig FROM artworks WHERE sig IS NOT NULL')) index.set(r.id, { user_id: r.user_id, entries: prepare(r.sig) });
    return index;
  };
  const visibleIds = () => new Set(db.all(`SELECT a.id FROM artworks a JOIN users u ON u.id = a.user_id WHERE ${VISIBLE}`).map((r) => r.id));

  const api = {
    dirs,
    previewPath: (id) => join(dirs.previews, `${id}.jpg`),
    originalPath: (a) => join(dirs.originals, `${a.id}.${a.format}`),
    thumbPath: (id) => join(dirs.thumbs, `${id}.jpg`),
    get: (id) => db.one(`${SELECT} WHERE a.id = ?`, String(id)),
    isVisible: (a) => !!a && !a.hidden_at && !a.owner_suspended_at,
    byUser: (userId) => db.all('SELECT * FROM artworks WHERE user_id = ? ORDER BY created_at DESC', userId),
    publicByUser: (userId) =>
      db.all(`SELECT * FROM artworks WHERE user_id = ? AND visibility = 'public' AND hidden_at IS NULL ORDER BY created_at DESC`, userId),
    recentPublic: (limit = 24, offset = 0) =>
      db.all(`${SELECT} WHERE a.visibility = 'public' AND ${VISIBLE} AND u.email_verified_at IS NOT NULL ORDER BY a.created_at DESC LIMIT ? OFFSET ?`, limit, offset),
    countPublic: () =>
      db.one(`SELECT COUNT(*) n FROM artworks a JOIN users u ON u.id = a.user_id WHERE a.visibility = 'public' AND ${VISIBLE} AND u.email_verified_at IS NOT NULL`).n,
    /** Visible registrations of an exact file. */
    bySha: (sha) => db.all(`${SELECT} WHERE a.sha256 = ? AND ${VISIBLE} ORDER BY a.created_at`, sha),

    /** Analyses an image that may contain a copy (see match.js). */
    analyse: (buf) => analyseSuspect(buf),

    /**
     * Registered artworks found in a suspect image (from analyse()). Only
     * publicly visible works are considered unless includeHidden is set;
     * with userId, only that artist's works.
     */
    findMatches(suspect, { userId, includeHidden = false } = {}) {
      const idx = loadIndex();
      const visible = includeHidden ? null : visibleIds();
      const out = [];
      for (const [id, a] of idx) {
        if (userId && a.user_id !== userId) continue;
        if (visible && !visible.has(id)) continue;
        const m = compare(suspect, a.entries);
        if (m) out.push({ id, user_id: a.user_id, distance: m.coarse, fine: m.fine, strong: m.strong, via: m.via });
      }
      return out.sort((x, y) => x.distance - y.distance || x.fine - y.fine);
    },

    /** Best match of a suspect against one specific artwork, or null. */
    matchOne(suspect, artworkId) {
      const a = loadIndex().get(artworkId);
      return a ? compare(suspect, a.entries) : null;
    },

    /** Computes v2 signatures for artworks registered before matching v2. */
    async backfillSignatures(limit = 50) {
      let n = 0;
      for (const a of db.all('SELECT id, format FROM artworks WHERE sig IS NULL LIMIT ?', limit)) {
        try {
          const sig = await artworkSignature(await readFile(api.originalPath(a)));
          db.run('UPDATE artworks SET sig = ? WHERE id = ?', JSON.stringify(sig), a.id);
          n++;
        } catch {
          db.run(`UPDATE artworks SET sig = '{"v":2,"e":[]}' WHERE id = ?`, a.id);
        }
      }
      if (n) index = null;
      return n;
    },

    async register(user, buf, fields) {
      const count = db.one('SELECT COUNT(*) n FROM artworks WHERE user_id = ?', user.id).n;
      if (count >= cfg.maxArtworksPerUser) throw new UserError('You have reached the maximum number of artworks for your account.');

      let meta;
      try {
        meta = await inspect(buf);
      } catch {
        throw new UserError('The file could not be read as an image. Use JPEG, PNG, WebP or TIFF.');
      }
      const sha = sha256(buf);
      const own = db.one('SELECT id FROM artworks WHERE sha256 = ? AND user_id = ?', sha, user.id);
      if (own) throw new UserError('You have already registered this exact file.', { existing: own.id });
      const same = api.bySha(sha);
      if (same.length) throw new UserError('This exact file is already registered by another artist.', { conflict: same[0].id });

      const fp = await fingerprint(buf);
      const sig = await artworkSignature(buf);
      // Guard against "claim-jacking": someone registering another artist's work, also
      // as a mirrored, cropped, rotated or mock-up copy (the upload is analysed like a suspect).
      const suspect = await analyseSuspect(buf);
      const hits = api.findMatches(suspect, { includeHidden: true });
      const hiddenIds = new Set(db.all('SELECT id FROM artworks WHERE hidden_at IS NOT NULL').map((r) => r.id));
      const visible = visibleIds();
      for (const h of hits) {
        if (h.user_id === user.id && hiddenIds.has(h.id))
          throw new UserError('This image matches one of your artworks that was removed by our moderators. Contact support if you think this is a mistake.');
        if (h.user_id === user.id && h.strong && !hiddenIds.has(h.id))
          throw new UserError('You have already registered this artwork.', { existing: h.id });
        if (h.user_id !== user.id && visible.has(h.id) && h.strong)
          throw new UserError('This image closely matches an artwork already registered by another artist.', { conflict: h.id });
      }
      // Weaker resemblance to another artist's work: allowed, but flagged for review.
      const review = hits.find((h) => h.user_id !== user.id && visible.has(h.id));

      const id = newId();
      const pageUrl = `${cfg.baseUrl}/a/${id}`;
      const createdAt = now();
      const preview = await makePreview(buf, { artist: user.display_name, title: fields.title, url: `${cfg.host}/a/${id}`, maxPx: cfg.previewMaxPx });
      const thumb = await makeThumb(preview);
      const { body, signature } = signCertificate(secrets, {
        type: 'artwork-registration',
        version: 1,
        id,
        title: fields.title,
        artist: user.display_name,
        artistHandle: user.handle,
        sha256: sha,
        width: meta.width,
        height: meta.height,
        registeredAt: createdAt,
        url: pageUrl,
        issuer: cfg.baseUrl,
      });

      const ext = meta.format === 'jpeg' ? 'jpg' : meta.format;
      await writeFile(join(dirs.originals, `${id}.${ext}`), buf, { mode: 0o600 });
      await writeFile(api.previewPath(id), preview);
      await writeFile(api.thumbPath(id), thumb);
      db.run(
        `INSERT INTO artworks (id, user_id, title, description, year, medium, format, width, height, bytes, sha256, dhash, phashes,
           certificate, signature, visibility, created_at, web_search, keywords, sig)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, user.id, fields.title, fields.description || '', fields.year || '', fields.medium || '', ext, meta.width, meta.height,
        buf.length, sha, fp.dhash, JSON.stringify(fp.phashes), body, signature, fields.visibility === 'unlisted' ? 'unlisted' : 'public', createdAt, fields.webSearch ? 1 : 0, fields.keywords || '', JSON.stringify(sig),
      );
      index = null;
      if (review)
        db.run(
          'INSERT INTO disputes (artwork_id, name, email, message, created_at) VALUES (?, ?, ?, ?, ?)',
          id, 'ARTGUARD (automatic)', cfg.adminEmail || 'system',
          `Automatic check: this new registration resembles ${cfg.baseUrl}/a/${review.id} by another artist (distance ${review.distance}/64). Please compare the two works.`,
          createdAt,
        );
      return api.get(id);
    },

    update(id, fields) {
      db.run(
        'UPDATE artworks SET description = ?, year = ?, medium = ?, visibility = ?, web_search = ?, keywords = ? WHERE id = ?',
        fields.description || '', fields.year || '', fields.medium || '', fields.visibility === 'unlisted' ? 'unlisted' : 'public', fields.webSearch ? 1 : 0, fields.keywords || '', id,
      );
    },

    async remove(id) {
      const a = db.one('SELECT id, format FROM artworks WHERE id = ?', id);
      if (!a) return;
      db.run('DELETE FROM artworks WHERE id = ?', id);
      index = null;
      await Promise.all([
        unlink(join(dirs.originals, `${id}.${a.format}`)).catch(() => {}),
        unlink(api.previewPath(id)).catch(() => {}),
        unlink(api.thumbPath(id)).catch(() => {}),
      ]);
    },
  };
  return api;
}
