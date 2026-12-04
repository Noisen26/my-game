// Settings come from environment variables so the same code runs locally and in production.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function num(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export const config = {
  port: num('PORT', 3100),
  // Game speed: 1 is normal. 10 makes everything (production, building, travel) ten times faster.
  speed: num('SPEED', 1),
  dbFile: process.env.DB_FILE || path.join(root, 'data', 'runriket.db'),
  publicDir: path.join(root, 'public'),
  // The map runs from -radius to +radius on both axes.
  mapRadius: num('MAP_RADIUS', 40),
  cookieSecure: process.env.COOKIE_SECURE === '1',
  // Set TRUST_PROXY=1 behind a reverse proxy so rate limits use the X-Forwarded-For address.
  trustProxy: process.env.TRUST_PROXY === '1',
  // Days (before game speed) until the rune stones rise, and the glory needed to win the season.
  stoneDays: num('STONE_DAYS', 14),
  gloryGoal: num('GLORY_GOAL', 1000),
  // Days (before game speed) between a season's end and the start of a fresh world.
  resetDays: num('SEASON_RESET_DAYS', 3),
  // Hours of protection for new players, before game speed is applied.
  protectionHours: num('PROTECTION_HOURS', 72),
};
