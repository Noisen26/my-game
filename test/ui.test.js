import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { startApp } from './helpers.js';
import { extractImageUrls, bestFromSrcset, isShopify, normaliseImage } from '../src/extract.js';
import { friendlyError } from '../src/monitor.js';

let env, user;
const png = (seed) =>
  sharp({ create: { width: 64, height: 64, channels: 3, background: { r: (seed * 53) % 255, g: (seed * 97) % 255, b: (seed * 31) % 255 } } })
    .composite([{ input: Buffer.from(`<svg width="64" height="64"><circle cx="${10 + seed * 7}" cy="30" r="${8 + seed}" fill="#fff"/><rect x="5" y="${seed * 5}" width="20" height="9" fill="#000"/></svg>`), top: 0, left: 0 }])
    .png().toBuffer();

before(async () => {
  env = await startApp({ signupPlan: '' });
  user = env.client();
  await user.signup('freeuser');
});
after(() => env.stop());

test('Free plan: on-demand search and close watch show an upgrade link, not buttons that fail', async () => {
  const id = env.ctx.db.one(`SELECT id FROM users WHERE handle = 'freeuser'`).id;
  const a = await env.ctx.artworks.register(env.ctx.db.one('SELECT * FROM users WHERE id = ?', id), await png(1), { title: 'Upsell test', visibility: 'public' });
  const page = (await user.text(`/dashboard/artworks/${a.id}`)).html;
  assert.doesNotMatch(page, /It's trending: watch closely/);
  assert.match(page, /Available on the Artist and Studio plans/);
});

test('upload page warns and disables the form at the plan limit', async () => {
  const u = env.ctx.db.one(`SELECT * FROM users WHERE handle = 'freeuser'`);
  for (let i = 2; env.ctx.db.one('SELECT COUNT(*) n FROM artworks WHERE user_id = ?', u.id).n < 5; i++)
    await env.ctx.artworks.register(u, await png(i), { title: `Work ${i}`, visibility: 'public' });
  const page = (await user.text('/dashboard/upload')).html;
  assert.match(page, /You have registered 5 of the 5 artworks/);
  assert.match(page, /<fieldset disabled/);
});

test('pausing and resuming a monitored page shows a message; failed first scans are explained', async () => {
  const r = await user.post('/dashboard/monitor', { url: 'https://unreachable.invalid/shop', mode: 'watch' });
  assert.match(r.headers.get('location'), /msg=watch-added-failed/);
  const w = env.ctx.db.one('SELECT * FROM watches');
  assert.doesNotMatch(w.last_status, /fetch failed/);
  assert.equal((await user.post(`/dashboard/monitor/${w.id}/toggle`)).headers.get('location'), '/dashboard/monitor?msg=watch-paused');
  assert.equal((await user.post(`/dashboard/monitor/${w.id}/toggle`)).headers.get('location'), '/dashboard/monitor?msg=watch-resumed');
});

test('friendly network errors', () => {
  assert.match(friendlyError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })), /could not be found/);
  assert.match(friendlyError(new TypeError('fetch failed')), /could not be reached/);
  assert.match(friendlyError(Object.assign(new Error('x'), { code: 'UND_ERR_CONNECT_TIMEOUT' })), /too long/);
  assert.equal(friendlyError(new Error('The page answered with HTTP 404.')), 'The page answered with HTTP 404.');
});

test('privacy and crawler pages give a contact address', async () => {
  assert.match((await user.text('/privacy')).html, /mailto:privacy@/);
  assert.match((await user.text('/bot')).html, /mailto:support@/);
});

test('extraction: lazy attributes, CSS backgrounds, srcset descriptors, junk words, WooCommerce sizes', () => {
  const html = `
    <img src="/placeholder.png" data-lazy-src="/img/lazy-art.jpg">
    <img src="data:image/gif;base64,R0" data-original="/img/orig-art.jpg">
    <div style="background-image: url('../bg/hero-art.webp')"></div>
    <img src="/wp-content/uploads/2026/01/cat-300x300.jpg"><img src="/wp-content/uploads/2026/01/cat-768x768.jpg">
    <img src="/i/iconic-sunset.jpg"><img src="/i/site-logo@2x.png"><img src="/i/pixelart-cat.jpg">
    <img srcset="/s/a-400.jpg 400w, /s/a-1600.jpg 1600w, /s/a-800.jpg 800w">`;
  const urls = extractImageUrls(html, 'https://shop.example/products/x');
  for (const u of ['/img/lazy-art.jpg', '/img/orig-art.jpg', '/bg/hero-art.webp', '/wp-content/uploads/2026/01/cat.jpg', '/i/iconic-sunset.jpg', '/i/pixelart-cat.jpg', '/s/a-1600.jpg'])
    assert.ok(urls.includes(`https://shop.example${u}`), `${u} found`);
  assert.ok(!urls.some((u) => /logo|placeholder|300x300|a-800/.test(u)), urls.join('\n'));
  assert.equal(urls.filter((u) => u.includes('/cat')).length, 1, 'WooCommerce sizes are one image');
  assert.equal(bestFromSrcset('a.jpg 1x, b.jpg 2x'), 'b.jpg');
  assert.equal(normaliseImage('https://s.example/wp-content/uploads/a-150x150.png').url, 'https://s.example/wp-content/uploads/a.png');
  assert.ok(isShopify({ body: Buffer.from('<img src="//shop.example/cdn/shop/files/art.jpg?v=1">') }));
});
