import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_SETTINGS = {
  openAt: '',             // 'HH:MM' = the phone stays fully locked from midnight until this time, '' = off
  bluetooth: true,        // false = Bluetooth stays off and can't be turned on from the phone
  maxVolume: 100,         // highest media volume in percent, 10 to 100, 100 = no limit
  dailyMinutes: 300,      // free allowance every day
  minutesPerGame: 30,     // reward for each finished game
  gameRounds: {},         // rounds to finish per game to get the reward, { gameId: n }; missing = the game's default
  gamePlays: {},          // how many times each game can be finished per day, { gameId: n }; missing or 0 = no limit
  newSheetOnWrong: false, // a wrong answer doesn't count: the round starts over with a new sheet
  maxEarnedPerDay: 0,     // cap on game rewards per day, 0 = no cap
  allowedApps: [],        // packages that never get blocked (on top of phone/launcher/EarnTime)
  blockedApps: [],        // packages that are always hidden from the phone
  simpleHome: false,      // replace the phone's home screen with EarnTime's simple one
  homeApps: [],           // apps shown on the simple home screen, in order (Games is always added)
};

export function openDb(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS devices (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      token       TEXT NOT NULL UNIQUE,
      settings    TEXT NOT NULL,
      manual_lock INTEGER NOT NULL DEFAULT 0,
      cur_date    TEXT,
      apps        TEXT NOT NULL DEFAULT '[]',
      last_seen   INTEGER,
      created_at  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS days (
      device_id   TEXT NOT NULL,
      date        TEXT NOT NULL,
      used_min    REAL NOT NULL DEFAULT 0,
      earned_min  REAL NOT NULL DEFAULT 0,
      granted_min REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (device_id, date)
    );
    CREATE TABLE IF NOT EXISTS events (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      ts        INTEGER NOT NULL,
      type      TEXT NOT NULL,
      minutes   REAL,
      detail    TEXT
    );
    CREATE INDEX IF NOT EXISTS events_device_ts ON events (device_id, ts DESC);
    CREATE TABLE IF NOT EXISTS pair_codes (
      code       TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plays (
      id         TEXT PRIMARY KEY,
      device_id  TEXT NOT NULL,
      game_id    TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      done_at    INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token      TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL
    );
  `);
  // Added later: the phone's date when the game was finished, for the daily play limit
  if (!db.prepare('PRAGMA table_info(plays)').all().some((c) => c.name === 'done_date')) {
    db.exec('ALTER TABLE plays ADD COLUMN done_date TEXT');
  }
  // Added later: 1 = "Open now" was tapped that day, so the phone doesn't wait for openAt
  if (!db.prepare('PRAGMA table_info(days)').all().some((c) => c.name === 'opened')) {
    db.exec('ALTER TABLE days ADD COLUMN opened INTEGER NOT NULL DEFAULT 0');
  }
  return db;
}
