import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      pass TEXT NOT NULL,
      clan TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      protected_until INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    -- user_id NULL means an NPC camp (Rövarläger).
    CREATE TABLE IF NOT EXISTS villages (
      id INTEGER PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      x INTEGER NOT NULL,
      y INTEGER NOT NULL,
      wood REAL NOT NULL,
      stone REAL NOT NULL,
      iron REAL NOT NULL,
      food REAL NOT NULL,
      updated_at INTEGER NOT NULL,
      npc_level INTEGER NOT NULL DEFAULT 0,
      UNIQUE (x, y)
    );
    CREATE INDEX IF NOT EXISTS villages_user ON villages(user_id);

    CREATE TABLE IF NOT EXISTS buildings (
      village_id INTEGER NOT NULL REFERENCES villages(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      level INTEGER NOT NULL,
      PRIMARY KEY (village_id, type)
    );

    -- Troops standing in village_id that belong to (and are fed by) home_id.
    CREATE TABLE IF NOT EXISTS units (
      village_id INTEGER NOT NULL REFERENCES villages(id) ON DELETE CASCADE,
      home_id INTEGER NOT NULL REFERENCES villages(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (village_id, home_id, type)
    );
    CREATE INDEX IF NOT EXISTS units_home ON units(home_id);

    CREATE TABLE IF NOT EXISTS build_queue (
      id INTEGER PRIMARY KEY,
      village_id INTEGER NOT NULL REFERENCES villages(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      level INTEGER NOT NULL,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS build_queue_end ON build_queue(ends_at);

    CREATE TABLE IF NOT EXISTS train_queue (
      id INTEGER PRIMARY KEY,
      village_id INTEGER NOT NULL REFERENCES villages(id) ON DELETE CASCADE,
      building TEXT NOT NULL,
      type TEXT NOT NULL,
      remaining INTEGER NOT NULL,
      each_ms INTEGER NOT NULL,
      next_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS train_queue_next ON train_queue(next_at);

    -- kind: attack, raid, scout, reinforce, return, trade, trade_return.
    -- home_id is the village that owns (and feeds) the units on the move.
    CREATE TABLE IF NOT EXISTS movements (
      id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL,
      from_id INTEGER NOT NULL,
      to_id INTEGER NOT NULL,
      home_id INTEGER NOT NULL,
      units TEXT NOT NULL DEFAULT '{}',
      cargo TEXT NOT NULL DEFAULT '{}',
      started_at INTEGER NOT NULL,
      arrives_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS movements_arrive ON movements(arrives_at);
    CREATE INDEX IF NOT EXISTS movements_from ON movements(from_id);
    CREATE INDEX IF NOT EXISTS movements_to ON movements(to_id);

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      read INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS reports_user ON reports(user_id, created_at);

    CREATE TABLE IF NOT EXISTS alliances (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      tag TEXT NOT NULL UNIQUE COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alliance_invites (
      alliance_id INTEGER NOT NULL REFERENCES alliances(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (alliance_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      from_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      to_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      read INTEGER NOT NULL DEFAULT 0,
      sender_deleted INTEGER NOT NULL DEFAULT 0,
      recipient_deleted INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS messages_to ON messages(to_id, created_at);
    CREATE INDEX IF NOT EXISTS messages_from ON messages(from_id, created_at);
  `);

  // Columns added after the first release. ALTER TABLE has no IF NOT EXISTS, so check first.
  const addColumn = (table, column, definition) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  addColumn('villages', 'loyalty', 'REAL NOT NULL DEFAULT 100');
  addColumn('villages', 'is_capital', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('movements', 'to_x', 'INTEGER');
  addColumn('movements', 'to_y', 'INTEGER');
  addColumn('users', 'alliance_id', 'INTEGER REFERENCES alliances(id) ON DELETE SET NULL');
  addColumn('users', 'alliance_role', "TEXT NOT NULL DEFAULT ''");
  // Who owned the target when the movement set out (0 = camp). Checked again on arrival.
  addColumn('movements', 'target_owner', 'INTEGER');
  // Fractional troop regrowth of camps, carried over between settles.
  addColumn('villages', 'camp_regen', "TEXT NOT NULL DEFAULT '{}'");
  // Extra facts about a movement (an adventure's difficulty).
  addColumn('movements', 'info', "TEXT NOT NULL DEFAULT '{}'");
  // Runstenar and the glory they earn.
  addColumn('villages', 'is_stone', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('villages', 'stone_big', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('users', 'glory', 'REAL NOT NULL DEFAULT 0');
  addColumn('alliances', 'glory', 'REAL NOT NULL DEFAULT 0');
  // The champion: one per player. home_id is the village it belongs to (the capital).
  db.exec(`CREATE TABLE IF NOT EXISTS heroes (
             user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
             home_id INTEGER NOT NULL,
             xp REAL NOT NULL DEFAULT 0,
             points TEXT NOT NULL DEFAULT '{}',
             alive INTEGER NOT NULL DEFAULT 1
           );
           -- Diplomacy between alliances. Each pair is stored once, lowest id first.
           -- kind: pact or war. status: proposed (a pact waiting for an answer) or active.
           CREATE TABLE IF NOT EXISTS alliance_relations (
             a_id INTEGER NOT NULL REFERENCES alliances(id) ON DELETE CASCADE,
             b_id INTEGER NOT NULL REFERENCES alliances(id) ON DELETE CASCADE,
             kind TEXT NOT NULL,
             status TEXT NOT NULL,
             proposer_id INTEGER NOT NULL,
             created_at INTEGER NOT NULL,
             PRIMARY KEY (a_id, b_id)
           );
           CREATE TABLE IF NOT EXISTS forum_threads (
             id INTEGER PRIMARY KEY,
             alliance_id INTEGER NOT NULL REFERENCES alliances(id) ON DELETE CASCADE,
             title TEXT NOT NULL,
             author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
             created_at INTEGER NOT NULL,
             updated_at INTEGER NOT NULL
           );
           CREATE INDEX IF NOT EXISTS forum_threads_alliance ON forum_threads(alliance_id, updated_at);
           CREATE TABLE IF NOT EXISTS forum_posts (
             id INTEGER PRIMARY KEY,
             thread_id INTEGER NOT NULL REFERENCES forum_threads(id) ON DELETE CASCADE,
             author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
             body TEXT NOT NULL,
             created_at INTEGER NOT NULL
           );
           CREATE INDEX IF NOT EXISTS forum_posts_thread ON forum_posts(thread_id, created_at);
           CREATE TABLE IF NOT EXISTS hero_adventures (
             id INTEGER PRIMARY KEY,
             user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
             name TEXT NOT NULL,
             x INTEGER NOT NULL,
             y INTEGER NOT NULL,
             difficulty INTEGER NOT NULL,
             expires_at INTEGER NOT NULL
           );
           CREATE TABLE IF NOT EXISTS hero_items (
             id INTEGER PRIMARY KEY,
             user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
             slot TEXT NOT NULL,
             tier INTEGER NOT NULL,
             equipped INTEGER NOT NULL DEFAULT 0,
             found_at INTEGER NOT NULL
           );
           -- Winners of earlier seasons.
           CREATE TABLE IF NOT EXISTS hall_of_fame (
             season INTEGER PRIMARY KEY,
             started_at INTEGER NOT NULL,
             ended_at INTEGER NOT NULL,
             winner TEXT NOT NULL,
             standings TEXT NOT NULL DEFAULT '[]'
           );`);
  addColumn('heroes', 'next_adventure_at', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE INDEX IF NOT EXISTS movements_home ON movements(home_id, kind);
           CREATE INDEX IF NOT EXISTS alliance_invites_user ON alliance_invites(user_id);
           CREATE INDEX IF NOT EXISTS users_alliance ON users(alliance_id);`);
  // Every player's first village is their capital, which cannot be conquered.
  db.exec(`UPDATE villages SET is_capital = 1 WHERE user_id IS NOT NULL AND id IN (SELECT MIN(id) FROM villages WHERE user_id IS NOT NULL GROUP BY user_id)
           AND NOT EXISTS (SELECT 1 FROM villages c WHERE c.user_id = villages.user_id AND c.is_capital = 1)`);
  return db;
}
