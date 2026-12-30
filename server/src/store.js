import { randomBytes, randomInt } from 'node:crypto';
import { DEFAULT_SETTINGS } from './db.js';

const PAIR_CODE_TTL_MS = 15 * 60 * 1000;
const EVENT_TYPES = new Set(['grant', 'earn', 'lock', 'unlock', 'settings', 'paired', 'game_start', 'update', 'open']);

export const newId = (bytes = 9) => randomBytes(bytes).toString('base64url');

export function localDate(d = new Date()) {
  // YYYY-MM-DD in the server's timezone (set TZ in the container)
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createStore(db) {
  const q = {
    deviceById: db.prepare('SELECT * FROM devices WHERE id = ?'),
    deviceByToken: db.prepare('SELECT * FROM devices WHERE token = ?'),
    devices: db.prepare('SELECT * FROM devices ORDER BY created_at'),
    insertDevice: db.prepare('INSERT INTO devices (id, name, token, settings, created_at) VALUES (?, ?, ?, ?, ?)'),
    deleteDevice: db.prepare('DELETE FROM devices WHERE id = ?'),
    setSettings: db.prepare('UPDATE devices SET settings = ? WHERE id = ?'),
    setName: db.prepare('UPDATE devices SET name = ? WHERE id = ?'),
    setLock: db.prepare('UPDATE devices SET manual_lock = ? WHERE id = ?'),
    setApps: db.prepare('UPDATE devices SET apps = ? WHERE id = ?'),
    touch: db.prepare('UPDATE devices SET last_seen = ?, cur_date = COALESCE(?, cur_date) WHERE id = ?'),
    ensureDay: db.prepare('INSERT OR IGNORE INTO days (device_id, date) VALUES (?, ?)'),
    day: db.prepare('SELECT * FROM days WHERE device_id = ? AND date = ?'),
    recentDays: db.prepare('SELECT * FROM days WHERE device_id = ? ORDER BY date DESC LIMIT ?'),
    setUsed: db.prepare('UPDATE days SET used_min = ? WHERE device_id = ? AND date = ?'),
    addEarned: db.prepare('UPDATE days SET earned_min = earned_min + ? WHERE device_id = ? AND date = ?'),
    addGranted: db.prepare('UPDATE days SET granted_min = granted_min + ? WHERE device_id = ? AND date = ?'),
    setOpened: db.prepare('UPDATE days SET opened = 1 WHERE device_id = ? AND date = ?'),
    addEvent: db.prepare('INSERT INTO events (device_id, ts, type, minutes, detail) VALUES (?, ?, ?, ?, ?)'),
    events: db.prepare('SELECT * FROM events WHERE device_id = ? ORDER BY ts DESC LIMIT ?'),
    insertCode: db.prepare('INSERT INTO pair_codes (code, name, expires_at) VALUES (?, ?, ?)'),
    takeCode: db.prepare('DELETE FROM pair_codes WHERE code = ? AND expires_at > ? RETURNING name'),
    purgeCodes: db.prepare('DELETE FROM pair_codes WHERE expires_at <= ?'),
    insertPlay: db.prepare('INSERT INTO plays (id, device_id, game_id, started_at) VALUES (?, ?, ?, ?)'),
    finishPlay: db.prepare('UPDATE plays SET done_at = ?, done_date = ? WHERE id = ? AND device_id = ? AND done_at IS NULL RETURNING game_id, started_at'),
    playsOn: db.prepare('SELECT COUNT(*) AS n FROM plays WHERE device_id = ? AND game_id = ? AND done_date = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token, created_at) VALUES (?, ?)'),
    session: db.prepare('SELECT * FROM sessions WHERE token = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  };

  const settingsOf = (dev) => ({ ...DEFAULT_SETTINGS, ...JSON.parse(dev.settings) });
  const dateOf = (dev) => dev.cur_date || localDate();

  function day(deviceId, date) {
    q.ensureDay.run(deviceId, date);
    return q.day.get(deviceId, date);
  }

  function event(deviceId, type, minutes = null, detail = null) {
    if (!EVENT_TYPES.has(type)) throw new Error(`unknown event type ${type}`);
    q.addEvent.run(deviceId, Date.now(), type, minutes, detail);
  }

  return {
    device: (id) => q.deviceById.get(id),
    deviceByToken: (token) => token ? q.deviceByToken.get(token) : undefined,
    devices: () => q.devices.all(),
    event: (dev, type, minutes, detail) => event(dev.id, type, minutes, detail),
    settingsOf,

    // Everything the phone and the panel need to know about today
    state(dev) {
      const settings = settingsOf(dev);
      const date = dateOf(dev);
      const d = day(dev.id, date);
      const limit = settings.dailyMinutes + d.earned_min + d.granted_min;
      return {
        date,
        dailyMinutes: settings.dailyMinutes,
        minutesPerGame: settings.minutesPerGame,
        earnedMinutes: d.earned_min,
        grantedMinutes: d.granted_min,
        usedMinutes: d.used_min,
        limitMinutes: limit,
        remainingMinutes: Math.max(0, limit - d.used_min),
        locked: !!dev.manual_lock,
        openAt: settings.openAt,
        bluetooth: settings.bluetooth,
        maxVolume: settings.maxVolume,
        openedToday: !!d.opened, // belongs to `date`
        allowedApps: settings.allowedApps,
        blockedApps: settings.blockedApps,
        simpleHome: settings.simpleHome,
        homeApps: settings.homeApps,
      };
    },

    createPairCode(name) {
      q.purgeCodes.run(Date.now());
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      q.insertCode.run(code, name, Date.now() + PAIR_CODE_TTL_MS);
      return { code, expiresInMinutes: PAIR_CODE_TTL_MS / 60000 };
    },

    pair(code) {
      const row = q.takeCode.get(String(code).trim(), Date.now());
      if (!row) return null;
      const id = newId(6), token = newId(24);
      q.insertDevice.run(id, row.name, token, JSON.stringify(DEFAULT_SETTINGS), Date.now());
      event(id, 'paired', null, row.name);
      return { id, token, name: row.name };
    },

    removeDevice(id) { q.deleteDevice.run(id); },

    reportUsage(dev, date, usedMinutes) {
      q.touch.run(Date.now(), date || null, dev.id);
      if (date && Number.isFinite(usedMinutes)) {
        day(dev.id, date);
        q.setUsed.run(Math.max(0, usedMinutes), dev.id, date);
      }
    },

    touch(dev) { q.touch.run(Date.now(), null, dev.id); },

    setApps(dev, apps) { q.setApps.run(JSON.stringify(apps), dev.id); },

    // Returns the minutes actually applied: taking time away stops at 0 left,
    // so it can't create a "debt" that later game rewards silently pay off
    grant(dev, minutes, note) {
      const date = dateOf(dev);
      day(dev.id, date);
      if (minutes < 0) {
        const left = this.state(dev).remainingMinutes;
        minutes = Math.max(minutes, -Math.floor(left));
        if (minutes === 0) throw new Error('No time left to remove');
      }
      q.addGranted.run(minutes, dev.id, date);
      event(dev.id, 'grant', minutes, note || null);
      return minutes;
    },

    setLock(dev, locked) {
      q.setLock.run(locked ? 1 : 0, dev.id);
      event(dev.id, locked ? 'lock' : 'unlock');
    },

    // Skip the opening time for today only
    openNow(dev) {
      const date = dateOf(dev);
      day(dev.id, date);
      q.setOpened.run(dev.id, date);
      event(dev.id, 'open');
    },

    updateSettings(dev, patch) {
      const next = { ...settingsOf(dev) };
      for (const key of ['dailyMinutes', 'minutesPerGame', 'maxEarnedPerDay']) {
        if (patch[key] !== undefined) {
          const n = Number(patch[key]);
          if (!Number.isFinite(n) || n < 0 || n > 24 * 60) throw new Error(`invalid ${key}`);
          next[key] = Math.round(n);
        }
      }
      if (patch.openAt !== undefined) {
        if (patch.openAt !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(patch.openAt)) throw new Error('Choose a time for the phone to open');
        next.openAt = patch.openAt;
      }
      if (patch.bluetooth !== undefined) next.bluetooth = !!patch.bluetooth;
      if (patch.maxVolume !== undefined) {
        const n = Number(patch.maxVolume);
        if (!Number.isInteger(n) || n < 10 || n > 100) throw new Error('Maximum volume must be from 10 to 100');
        next.maxVolume = n;
      }
      if (patch.gameRounds !== undefined) {
        const entries = Object.entries(patch.gameRounds || {}).map(([id, n]) => [id, Number(n)]);
        if (!entries.every(([id, n]) => /^[\w-]{1,60}$/.test(id) && Number.isInteger(n) && n >= 1 && n <= 20)) throw new Error('Rounds must be a whole number from 1 to 20');
        next.gameRounds = Object.fromEntries(entries);
      }
      if (patch.gamePlays !== undefined) {
        const entries = Object.entries(patch.gamePlays || {}).map(([id, n]) => [id, Number(n)]);
        if (!entries.every(([id, n]) => /^[\w-]{1,60}$/.test(id) && Number.isInteger(n) && n >= 0 && n <= 50)) throw new Error('Plays per day must be a whole number from 0 to 50');
        next.gamePlays = Object.fromEntries(entries);
      }
      if (patch.newSheetOnWrong !== undefined) next.newSheetOnWrong = !!patch.newSheetOnWrong;
      if (patch.simpleHome !== undefined) next.simpleHome = !!patch.simpleHome;
      for (const key of ['allowedApps', 'blockedApps', 'homeApps']) {
        if (patch[key] !== undefined) {
          if (!Array.isArray(patch[key]) || !patch[key].every((p) => typeof p === 'string')) throw new Error(`invalid ${key}`);
          next[key] = [...new Set(patch[key])];
        }
      }
      // An app can't be both always allowed and always blocked; blocked wins
      next.allowedApps = next.allowedApps.filter((p) => !next.blockedApps.includes(p));
      if (typeof patch.name === 'string' && patch.name.trim()) q.setName.run(patch.name.trim().slice(0, 60), dev.id);
      q.setSettings.run(JSON.stringify(next), dev.id);
      event(dev.id, 'settings', null, JSON.stringify(patch));
    },

    // How many more times a game can be finished today (the phone's day), or null if there is no limit
    playsLeft(dev, gameId) {
      const max = settingsOf(dev).gamePlays[gameId];
      return max ? Math.max(0, max - q.playsOn.get(dev.id, gameId, dateOf(dev)).n) : null;
    },

    startPlay(dev, gameId) {
      const id = newId(12);
      q.insertPlay.run(id, dev.id, gameId, Date.now());
      return id;
    },

    // Returns minutes awarded, or null if the play id is unknown / already used
    finishPlay(dev, playId, passed, detail) {
      const play = q.finishPlay.get(Date.now(), dateOf(dev), playId, dev.id);
      if (!play) return null;
      if (!passed) return 0;
      const settings = settingsOf(dev);
      const date = dateOf(dev);
      const d = day(dev.id, date);
      let award = settings.minutesPerGame;
      if (settings.maxEarnedPerDay > 0) award = Math.max(0, Math.min(award, settings.maxEarnedPerDay - d.earned_min));
      if (award > 0) q.addEarned.run(award, dev.id, date);
      event(dev.id, 'earn', award, JSON.stringify({ game: play.game_id, ...detail }));
      return award;
    },

    history(dev, limit = 50) {
      return {
        events: q.events.all(dev.id, limit),
        days: q.recentDays.all(dev.id, 14),
      };
    },

    createSession() {
      const token = newId(24);
      q.insertSession.run(token, Date.now());
      return token;
    },
    session: (token) => token ? q.session.get(token) : undefined,
    deleteSession: (token) => q.deleteSession.run(token),
  };
}
