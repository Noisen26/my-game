// Image matching, version 2.
//
// Weaknesses measured by independent testing of version 1: mock-ups (a poster
// on a wall), screenshots, one-sided/anchored crops, aspect-ratio crops and
// 90° rotations were rarely found, and different works sharing a layout
// collided. This version:
//
//  * describes a registered artwork by DCT hashes of many crops of it (centre,
//    corners, sides, square and portrait/landscape crops), each with a coarse
//    64-bit hash and a fine 256-bit hash;
//  * describes a suspect image by the whole image in all 8 orientations
//    (rotations and mirror images, derived from one DCT for free) plus
//    sliding windows over several sizes and aspect ratios, which finds an
//    artwork shown small inside a larger photo;
//  * accepts a candidate only if the fine hash confirms it.
//
// Everything works on an integral image of a small greyscale copy, so a
// window costs a few microseconds and no extra image decoding.
import sharp from 'sharp';

const INPUT = { failOn: 'error', limitInputPixels: 200_000_000 };
const BASE = 288; // long side of the working greyscale image

// ------------------------------------------------------------------ primitives

async function greyBase(buf) {
  const { data, info } = await sharp(buf, INPUT)
    .rotate()
    .flatten({ background: '#ffffff' })
    .greyscale()
    .resize(BASE, BASE, { fit: 'inside', withoutEnlargement: false })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const ch = info.channels;
  const I = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += data[(y * W + x) * ch];
      I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
    }
  }
  const px = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) px[i] = data[i * ch];
  return { W, H, I, px };
}

/** Standard deviation of a window (low-information windows are unreliable). */
function windowStd(g, x, y, w, h) {
  const s = sample(g, x, y, w, h, 16);
  let m = 0;
  for (const v of s) m += v;
  m /= s.length;
  let q = 0;
  for (const v of s) q += (v - m) ** 2;
  return Math.sqrt(q / s.length);
}

/**
 * Candidate picture rectangles: framed prints, posters on walls and images in
 * screenshots have long straight edges. Strong vertical and horizontal edge
 * lines are paired into rectangles, each tried with a few inward margins
 * (to skip frame and mat).
 */
function rectangles(g) {
  const { W, H, px } = g;
  const col = new Float64Array(W);
  const row = new Float64Array(H);
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const dx = Math.abs(px[y * W + x + 1] - px[y * W + x - 1]);
      const dy = Math.abs(px[(y + 1) * W + x] - px[(y - 1) * W + x]);
      if (dx > 24) col[x]++;
      if (dy > 24) row[y]++;
    }
  const peaks = (prof, n, len) => {
    const idx = [...prof.keys()].filter((i) => prof[i] > len * 0.18).sort((a, b) => prof[b] - prof[a]);
    const out = [];
    for (const i of idx) {
      if (out.every((j) => Math.abs(i - j) > 3)) out.push(i);
      if (out.length >= 7) break;
    }
    return [0, n - 1, ...out].sort((a, b) => a - b);
  };
  const xs = peaks(col, W, H);
  const ys = peaks(row, H, W);
  const rects = [];
  for (let a = 0; a < xs.length; a++)
    for (let b = a + 1; b < xs.length; b++)
      for (let c = 0; c < ys.length; c++)
        for (let d = c + 1; d < ys.length; d++) {
          const w = xs[b] - xs[a];
          const h = ys[d] - ys[c];
          if (w < W * 0.15 || h < H * 0.15 || w / h > 3 || h / w > 3) continue;
          if (w > W * 0.97 && h > H * 0.97) continue; // the whole image is already covered
          rects.push([xs[a], ys[c], w, h]);
        }
  return rects.slice(0, 400);
}

/** Box-resamples the window [x,y,w,h] of the integral image to n×n. */
function sample(g, x, y, w, h, n) {
  const out = new Float64Array(n * n);
  const W1 = g.W + 1;
  for (let j = 0; j < n; j++) {
    const y0 = Math.round(y + (h * j) / n);
    const y1 = Math.max(y0 + 1, Math.round(y + (h * (j + 1)) / n));
    for (let i = 0; i < n; i++) {
      const x0 = Math.round(x + (w * i) / n);
      const x1 = Math.max(x0 + 1, Math.round(x + (w * (i + 1)) / n));
      const s = g.I[y1 * W1 + x1] - g.I[y0 * W1 + x1] - g.I[y1 * W1 + x0] + g.I[y0 * W1 + x0];
      out[j * n + i] = s / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

const cosTables = new Map();
function cosTable(n, k) {
  const key = `${n}:${k}`;
  if (!cosTables.has(key))
    cosTables.set(key, Array.from({ length: k }, (_, u) => Float64Array.from({ length: n }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / (2 * n)))));
  return cosTables.get(key);
}

/** Low-frequency k×k DCT coefficients of an n×n block (separable). */
function dct(px, n, k) {
  const C = cosTable(n, k);
  const tmp = new Float64Array(n * k); // rows: for each y, k coefficients over x
  for (let y = 0; y < n; y++)
    for (let u = 0; u < k; u++) {
      let s = 0;
      const cu = C[u];
      for (let x = 0; x < n; x++) s += px[y * n + x] * cu[x];
      tmp[y * k + u] = s;
    }
  const out = new Float64Array(k * k); // out[v*k+u]
  for (let u = 0; u < k; u++)
    for (let v = 0; v < k; v++) {
      let s = 0;
      const cv = C[v];
      for (let y = 0; y < n; y++) s += tmp[y * k + u] * cv[y];
      out[v * k + u] = s;
    }
  return out;
}

/** The 8 orientations (dihedral group) of a k×k coefficient matrix. */
function orient(c, k, t, sx, sy) {
  const o = new Float64Array(k * k);
  for (let v = 0; v < k; v++)
    for (let u = 0; u < k; u++) {
      const val = t ? c[u * k + v] : c[v * k + u];
      o[v * k + u] = val * (sx < 0 && u % 2 ? -1 : 1) * (sy < 0 && v % 2 ? -1 : 1);
    }
  return o;
}
const ORIENTS = [[0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1], [1, 1, 1], [1, -1, 1], [1, 1, -1], [1, -1, -1]];

/** Bits = coefficient above the median of the AC coefficients. Returns Uint32Array. */
function bits(c) {
  const ac = Array.from(c).slice(1).sort((a, b) => a - b);
  const med = ac[ac.length >> 1];
  const out = new Uint32Array(Math.ceil(c.length / 32));
  for (let i = 0; i < c.length; i++) if (c[i] > med) out[i >> 5] |= 1 << (i & 31);
  return out;
}

function pop32(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24);
}
export function hammingWords(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += pop32(a[i] ^ b[i]);
  return d;
}
const toHex = (u32) => Array.from(u32, (w) => (w >>> 0).toString(16).padStart(8, '0')).join('');
const fromHex = (h) => Uint32Array.from(h.match(/.{8}/g), (x) => parseInt(x, 16));

// Coarse: 8×8 from 32×32 (64 bits). Fine: 16×16 from 64×64 (256 bits).
function hashesOf(g, x, y, w, h, orientations = [ORIENTS[0]]) {
  const cc = dct(sample(g, x, y, w, h, 32), 32, 8);
  const cf = dct(sample(g, x, y, w, h, 64), 64, 16);
  return orientations.map(([t, sx, sy]) => ({ coarse: bits(orient(cc, 8, t, sx, sy)), fine: bits(orient(cf, 16, t, sx, sy)) }));
}

// ------------------------------------------------------------------ registered side

/** Crops of a registered artwork: [x, y, w, h] as fractions. */
function artworkCrops() {
  const out = [[0, 0, 1, 1]];
  for (const k of [0.88, 0.82, 0.75, 0.62]) {
    for (const ax of [0, 0.5, 1]) for (const ay of [0, 0.5, 1]) out.push([(1 - k) * ax, (1 - k) * ay, k, k]);
  }
  // one-sided crops (15% and 30% off one edge)
  for (const k of [0.94, 0.85, 0.7]) out.push([0, 0, k, 1], [1 - k, 0, k, 1], [0, 0, 1, k], [0, 1 - k, 1, k]);
  return out;
}

/** Signature stored for a registered artwork. */
export async function artworkSignature(buf) {
  const g = await greyBase(buf);
  const ar = g.W / g.H;
  const crops = artworkCrops();
  // aspect-ratio crops (product shaped): square, 4:5, 5:4, 2:3, 3:2 — centred
  for (const target of [1, 0.8, 1.25, 2 / 3, 1.5]) {
    if (Math.abs(target - ar) / ar < 0.08) continue;
    const w = target < ar ? target / ar : 1;
    const h = target < ar ? 1 : ar / target;
    crops.push([(1 - w) / 2, (1 - h) / 2, w, h]);
  }
  const entries = crops.map(([fx, fy, fw, fh]) => {
    const [hh] = hashesOf(g, fx * g.W, fy * g.H, fw * g.W, fh * g.H);
    return { c: toHex(hh.coarse), f: toHex(hh.fine), core: fx === 0 && fy === 0 && fw === 1 && fh === 1 };
  });
  return { v: 2, e: entries };
}

// ------------------------------------------------------------------ suspect side

/** Coarse hash only, in the given orientations (for the many sliding windows). */
function coarseOf(g, x, y, w, h, orientations) {
  const cc = dct(sample(g, x, y, w, h, 32), 32, 8);
  return orientations.map((o) => bits(orient(cc, 8, ...o)));
}

/** Analyses an image that may contain a copy. */
export async function analyseSuspect(buf, { windows = true } = {}) {
  const g = await greyBase(buf);
  const global = hashesOf(g, 0, 0, g.W, g.H, ORIENTS).map((h) => ({ ...h, kind: 'global', std: windowStd(g, 0, 0, g.W, g.H) }));
  const local = [];
  const push = (x, y, w, h, kind) => {
    if (w < 32 || h < 32) return;
    const std = windowStd(g, x, y, w, h);
    if (std < 12) return; // flat windows carry no reliable signal
    const [norm, mirror] = coarseOf(g, x, y, w, h, [ORIENTS[0], ORIENTS[1]]);
    local.push({ coarse: norm, rect: [x, y, w, h], o: ORIENTS[0], kind, std }, { coarse: mirror, rect: [x, y, w, h], o: ORIENTS[1], kind, std });
  };
  if (windows) {
    // 1. Detected rectangles (frames, posters, screenshots), with inward margins.
    for (const [x, y, w, h] of rectangles(g))
      for (const m of [0, 0.03, 0.06, 0.1, 0.14]) push(x + w * m, y + h * m, w * (1 - 2 * m), h * (1 - 2 * m), 'rect');
    // 2. A coarse sliding-window sweep for pictures without clear edges.
    for (const k of [0.9, 0.76, 0.64, 0.54, 0.45, 0.37]) {
      for (const aspect of [0.7, 0.8, 1, 1.25, 1.43]) {
        let h = k * g.H;
        let w = h * aspect;
        if (w > g.W) {
          w = k * g.W;
          h = w / aspect;
        }
        if (w < 40 || h < 40 || h > g.H || w > g.W) continue;
        const sx = Math.max(4, w * 0.22);
        const sy = Math.max(4, h * 0.22);
        const xs = new Set([(g.W - w) / 2]);
        const ys = new Set([(g.H - h) / 2]);
        for (let x = 0; x <= g.W - w + 0.5; x += sx) xs.add(x);
        for (let y = 0; y <= g.H - h + 0.5; y += sy) ys.add(y);
        for (const y of ys) for (const x of xs) push(x, y, w, h, 'window');
      }
    }
  }
  // Fine hashes of windows are computed only for candidates, and cached.
  const fineOf = (s) => (s.fine ??= hashesOf(g, ...s.rect, [s.o])[0].fine);
  return { global, local, fineOf, W: g.W, H: g.H };
}

// ------------------------------------------------------------------ matching

// Thresholds chosen by measurement on 26 artworks × 47 theft transforms and
// 65 unrelated images (see docs/MATCHING.md): ~90% of copies found, no
// matches between distinct works, ~0.4% against unrelated images.
export const LIMITS = { global: { coarse: 12, fine: 64 }, local: { coarse: 10, fine: 64 } };
export const STRONG = { coarse: 6, fine: 40 };

/** Prepared, in-memory form of a stored signature. */
export function prepare(sig) {
  const s = typeof sig === 'string' ? JSON.parse(sig) : sig;
  return s.e.map((e) => ({ c: fromHex(e.c), f: fromHex(e.f), core: e.core }));
}

/**
 * Best match of a suspect against one prepared artwork, or null.
 * Global hashes (whole suspect, all orientations) are compared to every crop
 * of the artwork; sliding windows only to the artwork as a whole.
 */
export function compare(suspect, entries) {
  let best = null;
  const consider = (s, e) => {
    const lim = s.kind === 'global' ? LIMITS.global : LIMITS.local;
    const dc = hammingWords(s.coarse, e.c);
    if (dc > lim.coarse) return;
    const df = hammingWords(s.fine ?? suspect.fineOf(s), e.f);
    if (df > lim.fine) return;
    const score = dc + df / 8;
    if (!best || score < best.score) best = { coarse: dc, fine: df, score, via: s.kind, strong: dc <= STRONG.coarse && df <= STRONG.fine };
  };
  for (const s of suspect.global) for (const e of entries) consider(s, e);
  const cores = entries.filter((e) => e.core);
  for (const s of suspect.local) for (const e of cores) consider(s, e);
  return best;
}
