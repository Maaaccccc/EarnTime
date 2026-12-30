import express from 'express';
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { openDb } from './db.js';
import { createStore } from './store.js';
import { listGames } from './games.js';
import { currentApk } from './updates.js';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = resolve(process.env.DATA_DIR || join(here, '../data'));
const GAMES_DIR = resolve(process.env.GAMES_DIR || join(here, '../../games'));
const APK_DIR = resolve(process.env.APK_DIR || join(here, '../../APKUpdate'));
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 8) {
  console.error('ADMIN_PASSWORD must be set (at least 8 characters).');
  process.exit(1);
}

const store = createStore(openDb(join(DATA_DIR, 'earntime.db')));
const app = express();
app.set('trust proxy', 'loopback, uniquelocal');
app.use(express.json({ limit: '256kb' }));

// ---------- live connections to phones ----------
const sockets = new Map();   // deviceId -> Set<WebSocket>
const deviceInfo = new Map(); // deviceId -> last "hello" from the phone
const waiting = new Map();    // deviceId -> true while the phone says it is locked until its opening time
const updateStatus = new Map(); // deviceId -> { status, message, ts } of the last app update

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}
function pushState(deviceId) {
  const dev = store.device(deviceId);
  if (!dev) return;
  const msg = { type: 'state', ...store.state(dev) };
  for (const ws of sockets.get(deviceId) || []) send(ws, msg);
}
function sendCommand(deviceId, command) {
  const conns = sockets.get(deviceId);
  if (!conns?.size) return false;
  for (const ws of conns) send(ws, { type: 'command', command });
  return true;
}

// ---------- helpers ----------
const bearer = (req) => (req.get('authorization') || '').replace(/^Bearer\s+/i, '') || null;
const sha = (s) => createHash('sha256').update(String(s)).digest();
const wrap = (fn) => (req, res) => {
  try { fn(req, res); } catch (err) { res.status(400).json({ error: err.message }); }
};

function requireDevice(req, res, next) {
  const dev = store.deviceByToken(bearer(req));
  if (!dev) return res.status(401).json({ error: 'unknown device' });
  req.device = dev;
  next();
}
function requireAdmin(req, res, next) {
  if (!store.session(bearer(req))) return res.status(401).json({ error: 'login required' });
  next();
}
function deviceSummary(dev) {
  return {
    id: dev.id,
    name: dev.name,
    online: !!sockets.get(dev.id)?.size,
    lastSeen: dev.last_seen,
    waiting: !!waiting.get(dev.id),
    info: deviceInfo.get(dev.id) || null,
    update: updateStatus.get(dev.id) || null,
    settings: store.settingsOf(dev),
    apps: JSON.parse(dev.apps),
    state: store.state(dev),
  };
}

// ---------- admin login (simple per-IP throttle) ----------
const failures = new Map(); // ip -> { count, until }
app.post('/api/admin/login', (req, res) => {
  const f = failures.get(req.ip);
  if (f && f.count >= 10 && f.until > Date.now()) return res.status(429).json({ error: 'too many attempts, try later' });
  const ok = timingSafeEqual(sha(req.body?.password ?? ''), sha(ADMIN_PASSWORD));
  if (!ok) {
    failures.set(req.ip, { count: (f?.until > Date.now() ? f.count : 0) + 1, until: Date.now() + 15 * 60 * 1000 });
    return res.status(401).json({ error: 'wrong password' });
  }
  failures.delete(req.ip);
  res.json({ token: store.createSession() });
});
app.post('/api/admin/logout', requireAdmin, (req, res) => {
  store.deleteSession(bearer(req));
  res.json({ ok: true });
});

// ---------- admin API (control panel) ----------
const admin = express.Router();
admin.use(requireAdmin);
admin.param('id', (req, res, next, id) => {
  req.device = store.device(id);
  if (!req.device) return res.status(404).json({ error: 'device not found' });
  next();
});

admin.get('/devices', (req, res) => res.json(store.devices().map(deviceSummary)));
admin.get('/devices/:id', (req, res) => res.json(deviceSummary(req.device)));
admin.get('/devices/:id/history', (req, res) => res.json(store.history(req.device)));

admin.post('/devices/:id/grant', wrap((req, res) => {
  const minutes = Number(req.body?.minutes);
  if (!Number.isFinite(minutes) || minutes === 0 || Math.abs(minutes) > 24 * 60) throw new Error('invalid minutes');
  const applied = store.grant(req.device, minutes, req.body?.note);
  pushState(req.device.id);
  res.json({ ...deviceSummary(store.device(req.device.id)), applied });
}));

admin.post('/devices/:id/lock', wrap((req, res) => {
  store.setLock(req.device, !!req.body?.locked);
  pushState(req.device.id);
  res.json(deviceSummary(store.device(req.device.id)));
}));

admin.post('/devices/:id/open', wrap((req, res) => {
  store.openNow(req.device);
  pushState(req.device.id);
  res.json(deviceSummary(store.device(req.device.id)));
}));

admin.put('/devices/:id/settings', wrap((req, res) => {
  store.updateSettings(req.device, req.body || {});
  pushState(req.device.id);
  res.json(deviceSummary(store.device(req.device.id)));
}));

// ---------- phone app updates (APK in APK_DIR) ----------
admin.get('/update', async (req, res) => {
  const apk = await currentApk(APK_DIR);
  res.json(apk && { file: apk.file, size: apk.size, modified: apk.modified, sha256: apk.sha256 });
});

admin.post('/devices/:id/update', async (req, res) => {
  const apk = await currentApk(APK_DIR);
  if (!apk) return res.status(400).json({ error: 'No APK in the APKUpdate folder' });
  const conns = sockets.get(req.device.id);
  if (!conns?.size) return res.status(409).json({ error: 'Phone is offline, try again when it is online' });
  for (const ws of conns) send(ws, { type: 'command', command: 'update', file: apk.file, sha256: apk.sha256, size: apk.size });
  updateStatus.set(req.device.id, { status: 'sent', message: apk.file, ts: Date.now() });
  store.event(req.device, 'update', null, `sent ${apk.file}`);
  res.json({ sent: true, file: apk.file });
});

// Ask the phone to unblock everything and drop Device Owner (so the app can be uninstalled)
admin.post('/devices/:id/release', (req, res) => {
  res.json({ sent: sendCommand(req.device.id, 'release') });
});

admin.delete('/devices/:id', (req, res) => {
  for (const ws of sockets.get(req.device.id) || []) ws.close(4001, 'removed');
  store.removeDevice(req.device.id);
  res.json({ ok: true });
});

admin.post('/pair-code', wrap((req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) throw new Error('name required');
  res.json(store.createPairCode(name));
}));

app.use('/api/admin', admin);

// ---------- phone API ----------
app.post('/api/device/pair', (req, res) => {
  const result = store.pair(req.body?.code || '');
  if (!result) return res.status(400).json({ error: 'invalid or expired code' });
  res.json(result);
});
app.get('/api/device/update.apk', requireDevice, async (req, res) => {
  const apk = await currentApk(APK_DIR);
  if (!apk) return res.status(404).json({ error: 'no update' });
  res.setHeader('X-Sha256', apk.sha256);
  // no-store: Cloudflare caches .apk files by default, which could serve an old update
  res.sendFile(apk.path, { cacheControl: false, headers: {
    'Content-Type': 'application/vnd.android.package-archive',
    'Cache-Control': 'private, no-store',
  } });
});

app.get('/api/device/state', requireDevice, (req, res) => {
  store.touch(req.device);
  res.json(store.state(req.device));
});

// ---------- games API (called from the games webapp with the device token) ----------
app.get('/api/games', (req, res) => {
  const dev = store.deviceByToken(bearer(req));
  res.json(listGames(GAMES_DIR).map((g) => ({ ...g, playsLeft: dev ? store.playsLeft(dev, g.id) : null })));
});

app.post('/api/games/start', requireDevice, wrap((req, res) => {
  const game = listGames(GAMES_DIR).find((g) => g.id === req.body?.gameId);
  if (!game) throw new Error('unknown game');
  if (store.playsLeft(req.device, game.id) === 0) return res.status(429).json({ error: 'no plays left today' });
  const { gameRounds, newSheetOnWrong } = store.settingsOf(req.device);
  res.json({ playId: store.startPlay(req.device, game.id), rounds: gameRounds[game.id] || game.rounds, newSheetOnWrong });
}));

app.post('/api/games/complete', requireDevice, wrap((req, res) => {
  const { playId, gameId } = req.body || {};
  const score = Number(req.body?.score), total = Number(req.body?.total);
  const game = listGames(GAMES_DIR).find((g) => g.id === gameId);
  if (!game) throw new Error('unknown game');
  const ratio = total > 0 ? score / total : 1;
  const passed = ratio >= game.passScore;
  const awarded = store.finishPlay(req.device, String(playId), passed, { score, total });
  if (awarded === null) throw new Error('this game was already counted');
  pushState(req.device.id);
  res.json({ passed, awarded, playsLeft: store.playsLeft(req.device, gameId), state: store.state(store.device(req.device.id)) });
}));

// ---------- static: panel + games ----------
// no-store = always fetch fresh (Cloudflare overrides plain no-cache with its Browser Cache TTL), so panel and game updates show up immediately
const fresh = { setHeaders: (res) => res.setHeader('Cache-Control', 'private, no-store') };
app.use('/panel', express.static(join(here, '../public/panel'), fresh));
app.use('/games', express.static(GAMES_DIR, fresh));
app.get('/', (req, res) => res.redirect('/panel/'));
app.get('/healthz', (req, res) => res.json({ ok: true }));

// ---------- websocket for phones: /ws/device?token=... ----------
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/device', maxPayload: 512 * 1024 });

wss.on('connection', (ws, req) => {
  const token = new URL(req.url, 'http://x').searchParams.get('token');
  const dev = store.deviceByToken(token);
  if (!dev) return ws.close(4001, 'unknown device');

  const id = dev.id;
  if (!sockets.has(id)) sockets.set(id, new Set());
  // A phone keeps one connection; drop leftovers (e.g. from the app instance an update just replaced)
  for (const old of sockets.get(id)) old.terminate();
  sockets.get(id).clear();
  sockets.get(id).add(ws);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  store.touch(dev);
  pushState(id);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const current = store.device(id);
    if (!current) return ws.close(4001, 'removed');
    if (msg.type === 'usage') {
      const dateChanged = msg.date && msg.date !== current.cur_date;
      waiting.set(id, !!msg.waiting);
      store.reportUsage(current, msg.date, Number(msg.usedMinutes));
      // A new day means a new allowance; tell the phone right away
      if (dateChanged) pushState(id);
    } else if (msg.type === 'hello') {
      deviceInfo.set(id, {
        appVersion: String(msg.appVersion || ''),
        model: String(msg.model || ''),
        android: String(msg.android || ''),
        deviceOwner: !!msg.deviceOwner,
        usageAccess: !!msg.usageAccess,
      });
    } else if (msg.type === 'update_status') {
      const status = String(msg.status || '').slice(0, 20), message = String(msg.message || '').slice(0, 300);
      updateStatus.set(id, { status, message, ts: Date.now() });
      if (status === 'failed') store.event(current, 'update', null, `failed: ${message}`);
    } else if (msg.type === 'apps' && Array.isArray(msg.apps)) {
      store.setApps(current, msg.apps.slice(0, 500).map((a) => ({ pkg: String(a.pkg), label: String(a.label || a.pkg) })));
    }
  });

  ws.on('close', () => {
    sockets.get(id)?.delete(ws);
    store.device(id) && store.touch(store.device(id));
  });
});

// Drop dead connections so "online" in the panel stays honest
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000).unref();

server.listen(PORT, () => {
  console.log(`EarnTime server on :${PORT}  (data: ${DATA_DIR}, games: ${GAMES_DIR})`);
});
