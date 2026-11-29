#!/usr/bin/env node
// Builds the site's own images from hand-written SVG (no AI-generated art):
//   public/img/hero-original.jpg  the demo artwork
//   public/img/hero-preview.jpg   the same artwork through the real ARTGUARD
//                                 watermark pipeline: what visitors and scrapers get
//   public/img/og.jpg             1200x630 social sharing image
// Run: node scripts/build-assets.js
import sharp from 'sharp';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/config.js';
import { makePreview } from '../src/imaging.js';

const out = join(ROOT, 'public', 'img');
mkdirSync(out, { recursive: true });

// "Evening over the fjord": an original vector landscape.
const W = 1600;
const H = 2000;
const birds = [[980, 520, 1], [1040, 560, 0.8], [1110, 505, 0.9], [1180, 590, 0.6], [905, 600, 0.7]]
  .map(([x, y, s]) => `<path d="M${x} ${y} q${18 * s} ${-14 * s} ${36 * s} 0 q${18 * s} ${-14 * s} ${36 * s} 0" fill="none" stroke="#3b2340" stroke-width="${5 * s}" stroke-linecap="round"/>`)
  .join('');
const artwork = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f7d9a8"/><stop offset=".35" stop-color="#f2a88a"/>
      <stop offset=".62" stop-color="#c7708a"/><stop offset="1" stop-color="#5b3b6e"/>
    </linearGradient>
    <radialGradient id="glow" cx=".5" cy=".5" r=".5">
      <stop offset="0" stop-color="#fff6dc" stop-opacity=".95"/><stop offset=".45" stop-color="#ffe2b0" stop-opacity=".55"/>
      <stop offset="1" stop-color="#ffd0a0" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#d98a8f"/><stop offset=".5" stop-color="#7a4f7c"/><stop offset="1" stop-color="#2d2347"/>
    </linearGradient>
    <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="7"/>
      <feColorMatrix values="0 0 0 0 .5  0 0 0 0 .45  0 0 0 0 .4  0 0 0 .09 0"/></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#sky)"/>
  <circle cx="560" cy="860" r="520" fill="url(#glow)"/>
  <circle cx="560" cy="860" r="190" fill="#fff1d2"/>
  <path d="M0 980 C180 930 260 760 420 770 C560 780 600 900 740 880 C900 860 980 640 1160 650 C1330 660 1420 820 1600 800 V1240 H0Z" fill="#a8607f" opacity=".75"/>
  <path d="M0 1080 C140 1040 220 900 360 930 C520 965 560 1060 720 1040 C880 1020 960 860 1120 880 C1300 900 1380 1020 1600 990 V1260 H0Z" fill="#7b4675"/>
  <path d="M0 1180 C200 1150 300 1060 470 1090 C640 1120 700 1190 900 1170 C1100 1150 1200 1060 1380 1090 C1480 1105 1540 1140 1600 1150 V1290 H0Z" fill="#4c3060"/>
  <rect y="1270" width="${W}" height="${H - 1270}" fill="url(#water)"/>
  <g fill="#fff1d2" opacity=".75">
    <rect x="470" y="1300" width="180" height="9" rx="4.5"/><rect x="430" y="1350" width="260" height="8" rx="4"/>
    <rect x="500" y="1410" width="120" height="7" rx="3.5"/><rect x="455" y="1480" width="210" height="6" rx="3"/>
    <rect x="520" y="1560" width="80" height="5" rx="2.5"/>
  </g>
  <path d="M0 1700 C260 1640 420 1760 700 1720 C980 1680 1120 1600 1600 1660 V2000 H0Z" fill="#231a33"/>
  <g fill="#1a1326">
    <path d="M1180 1640 l40 -230 l40 230z"/><path d="M1250 1650 l52 -300 l52 300z"/><path d="M1330 1660 l36 -200 l36 200z"/>
    <path d="M1390 1655 l46 -260 l46 260z"/><path d="M110 1700 l34 -190 l34 190z"/><path d="M160 1705 l44 -250 l44 250z"/>
  </g>
  <path d="M760 1735 h150 l-22 30 h-108 z" fill="#1a1326"/><path d="M832 1735 v-110 l58 92 z" fill="#f2e3cf"/>
  ${birds}
  <rect width="${W}" height="${H}" filter="url(#grain)"/>
</svg>`;

const original = await sharp(Buffer.from(artwork)).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
await sharp(original).resize(800).jpeg({ quality: 82, mozjpeg: true }).toFile(join(out, 'hero-original.jpg'));

// The real pipeline, exactly as for an uploaded artwork.
const preview = await makePreview(original, { artist: 'Your name', title: 'Evening over the fjord', url: 'artguard.me/a/7Kq2xV', maxPx: 1000 });
await sharp(preview).resize(640).jpeg({ quality: 80, mozjpeg: true }).toFile(join(out, 'hero-preview.jpg'));

// Social sharing image
const og = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
  <rect width="1200" height="630" fill="#faf7f2"/>
  <rect x="0" y="0" width="14" height="630" fill="#9a3d14"/>
  <rect x="72" y="74" width="56" height="56" rx="13" fill="#9a3d14"/>
  <path d="M100 88 l18 7 v14 c0 12 -8 21 -18 25 c-10 -4 -18 -13 -18 -25 v-14z" fill="#fbeee2"/><circle cx="100" cy="108" r="7" fill="#9a3d14"/>
  <text x="146" y="114" font-family="DejaVu Sans, Inter, sans-serif" font-weight="bold" font-size="34" letter-spacing="5" fill="#1f1b17">ARTGUARD</text>
  <text x="72" y="268" font-family="DejaVu Serif, Georgia, serif" font-weight="bold" font-size="76" fill="#1f1b17">Show your art.</text>
  <text x="72" y="358" font-family="DejaVu Serif, Georgia, serif" font-weight="bold" font-size="76" fill="#1f1b17">Keep it yours.</text>
  <text x="72" y="436" font-family="DejaVu Sans, Inter, sans-serif" font-size="27" fill="#6d655c">Watermarked portfolio · proof of authorship</text>
  <text x="72" y="476" font-family="DejaVu Sans, Inter, sans-serif" font-size="27" fill="#6d655c">· finds copies on marketplaces for you</text>
  <text x="72" y="560" font-family="DejaVu Sans, Inter, sans-serif" font-weight="bold" font-size="28" fill="#9a3d14">artguard.me</text>
</svg>`;
const ogPreview = await sharp(preview).resize(330, 412, { fit: 'cover' }).toBuffer();
const frame = await sharp({ create: { width: 362, height: 444, channels: 3, background: '#ffffff' } })
  .composite([{ input: ogPreview, left: 16, top: 16 }])
  .png()
  .toBuffer();
await sharp(Buffer.from(og))
  .composite([{ input: frame, left: 780, top: 93 }])
  .jpeg({ quality: 86, mozjpeg: true })
  .toFile(join(out, 'og.jpg'));

console.log('Built public/img/hero-original.jpg, hero-preview.jpg, og.jpg');
