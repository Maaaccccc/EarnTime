const app = document.querySelector('#app');
const barActions = document.querySelector('#barActions');
const TOKEN_KEY = 'earntime.admin';
let devices = [];
let openId = null;      // device whose details drawer is open
let pollTimer = null;

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (m) => {
  const neg = m < 0; m = Math.abs(Math.round(m));
  const h = Math.floor(m / 60), r = m % 60;
  return (neg ? '−' : '') + (h ? `${h}h ${String(r).padStart(2, '0')}m` : `${r}m`);
};
/** '15:00' -> '3:00 PM' */
const clock = (hhmm) => {
  const [hour, min] = hhmm.split(':');
  return `${hour % 12 || 12}:${min} ${hour < 12 ? 'AM' : 'PM'}`;
};
const volumeText = (percent) => (Number(percent) === 100 ? 'no limit' : `${percent}%`);
const ago = (ts) => {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
};
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${localStorage.getItem(TOKEN_KEY) || ''}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/admin/login') { logout(); throw new Error('Please log in'); }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function toast(msg) {
  const t = h(`<div class="toast">${esc(msg)}</div>`);
  document.body.append(t);
  setTimeout(() => t.remove(), 2500);
}

// ---------- login ----------
function showLogin() {
  clearInterval(pollTimer);
  barActions.hidden = true;
  app.replaceChildren(document.querySelector('#loginTpl').content.cloneNode(true));
  document.querySelector('#loginForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const { token } = await api('/admin/login', { method: 'POST', body: { password: e.target.password.value } });
      localStorage.setItem(TOKEN_KEY, token);
      start();
    } catch (err) {
      document.querySelector('#loginError').textContent = err.message;
    }
  };
}
function logout() {
  api('/admin/logout', { method: 'POST' }).catch(() => {});
  localStorage.removeItem(TOKEN_KEY);
  showLogin();
}

// ---------- device list ----------
async function refresh() {
  try {
    devices = await api('/admin/devices');
    render();
  } catch (err) {
    console.warn(err);
  }
}

function render() {
  if (!devices.length) {
    app.replaceChildren(h(`<div class="card empty"><p>No phones yet.</p><button class="primary" id="emptyAdd">＋ Add a phone</button></div>`));
    app.querySelector('#emptyAdd').onclick = addPhone;
    return;
  }
  // Keep existing cards so an open settings drawer isn't wiped by polling
  const ids = new Set(devices.map((d) => d.id));
  [...app.children].forEach((c) => { if (!ids.has(c.dataset.id)) c.remove(); });
  for (const d of devices) {
    let card = app.querySelector(`.device[data-id="${d.id}"]`);
    if (!card) {
      card = h(`<section class="card device" data-id="${d.id}"><div class="summary"></div><div class="details" hidden></div></section>`);
      app.append(card);
    }
    card.querySelector('.summary').replaceChildren(summary(d));
    const status = card.querySelector('[data-update-status]');
    if (status) status.innerHTML = updateLine(d.update);
  }
}

function summary(d) {
  const s = d.state;
  const pct = s.limitMinutes > 0 ? Math.min(100, (s.usedMinutes / s.limitMinutes) * 100) : 100;
  const out = s.remainingMinutes <= 0;
  const warn = [];
  if (d.info && !d.info.deviceOwner) warn.push('App is not Device Owner, so it can\'t block apps');
  if (d.info && !d.info.usageAccess) warn.push('Usage access is off, so time isn\'t counted');

  const el = h(`
    <div>
      <div class="dev-head">
        <div>
          <h2>${esc(d.name)}</h2>
          <span class="status ${d.online ? 'on' : ''}">${d.online ? '● Online' : `○ Offline · ${ago(d.lastSeen)}`}</span>
        </div>
        ${s.locked ? '<span class="pill locked">🔒 Locked</span>' : d.waiting ? `<span class="pill locked">🔒 Until ${clock(s.openAt)}</span>` : out ? '<span class="pill out">Time\'s up</span>' : ''}
      </div>
      ${warn.map((w) => `<p class="warn">⚠️ ${esc(w)}</p>`).join('')}
      <div class="remaining ${out ? 'out' : ''}">
        <span class="label">Left today</span>
        <span class="value">${fmt(s.remainingMinutes)}</span>
      </div>
      <div class="meter"><div style="width:${pct}%"></div></div>
      <div class="stats">
        <span>Used <b>${fmt(s.usedMinutes)}</b></span>
        <span>Daily <b>${fmt(s.dailyMinutes)}</b></span>
        <span>Games <b>+${fmt(s.earnedMinutes)}</b></span>
        <span>Given <b>${s.grantedMinutes >= 0 ? '+' : ''}${fmt(s.grantedMinutes)}</b></span>
      </div>
      <div class="actions">
        <button data-grant="15">+15m</button>
        <button data-grant="30" class="primary">+30m</button>
        <button data-grant="60">+1h</button>
        <button data-grant="-15" class="ghost">−15m</button>
      </div>
      ${d.waiting ? `<div class="actions"><button data-open class="primary">🔓 Open now (today only)</button></div>` : ''}
      <div class="actions">
        <button data-lock="${s.locked ? 0 : 1}" class="${s.locked ? 'primary' : 'danger'}">${s.locked ? '🔓 Unlock' : '🔒 Lock now'}</button>
        <button data-simple class="${d.settings.simpleHome ? 'primary' : ''}" aria-pressed="${d.settings.simpleHome}">
          ${d.settings.simpleHome ? '📱 Simple mode: ON' : '📱 Simple mode: OFF'}</button>
        <button data-toggle class="ghost">${openId === d.id ? 'Close ▲' : 'More ▼'}</button>
      </div>
    </div>`);

  el.querySelectorAll('[data-grant]').forEach((b) => {
    b.onclick = async () => {
      const minutes = Number(b.dataset.grant);
      let applied = minutes;
      await act(async () => { applied = (await api(`/admin/devices/${d.id}/grant`, { method: 'POST', body: { minutes } })).applied; },
        () => `${applied > 0 ? 'Added' : 'Removed'} ${Math.abs(applied)} min`);
    };
  });
  el.querySelector('[data-lock]').onclick = (e) => {
    const locked = e.target.dataset.lock === '1';
    act(() => api(`/admin/devices/${d.id}/lock`, { method: 'POST', body: { locked } }), locked ? 'Phone locked' : 'Phone unlocked');
  };
  el.querySelector('[data-open]')?.addEventListener('click', () => {
    act(() => api(`/admin/devices/${d.id}/open`, { method: 'POST' }), 'Phone opened for today');
  });
  el.querySelector('[data-simple]').onclick = async () => {
    const on = !d.settings.simpleHome;
    await act(() => api(`/admin/devices/${d.id}/settings`, { method: 'PUT', body: { simpleHome: on } }),
      on ? 'Simple mode on: only the Home apps and Games' : 'Simple mode off: normal home screen');
    if (openId === d.id) renderDetails(d.id); // keep the drawer's checkbox in sync
  };
  el.querySelector('[data-toggle]').onclick = () => toggleDetails(d.id);
  return el;
}

async function act(fn, okMsg) {
  try { await fn(); toast(typeof okMsg === 'function' ? okMsg() : okMsg); } catch (err) { toast(err.message); }
  await refresh();
}

// ---------- details drawer: settings, allowed apps, history ----------
async function toggleDetails(id) {
  const prev = openId;
  openId = openId === id ? null : id;
  if (prev) app.querySelector(`.device[data-id="${prev}"] .details`)?.setAttribute('hidden', '');
  render();
  if (openId) await renderDetails(openId);
}

async function renderDetails(id) {
  const d = devices.find((x) => x.id === id);
  const box = app.querySelector(`.device[data-id="${id}"] .details`);
  if (!d || !box) return;
  const [{ events, days }, firstApk, games] = await Promise.all([api(`/admin/devices/${id}/history`), api('/admin/update'), api('/games')]);
  let apk = firstApk; // replaced by "Check for update"
  const st = d.settings;
  const allowed = new Set(st.allowedApps);
  const blocked = new Set(st.blockedApps);
  const homeList = [...st.homeApps]; // order = order of the buttons on the simple home screen
  const labelOf = (pkg) => d.apps.find((a) => a.pkg === pkg)?.label || pkg;
  const apps = [...d.apps].sort((a, b) => a.label.localeCompare(b.label));
  const modeOf = (pkg) => (blocked.has(pkg) ? 'blocked' : allowed.has(pkg) ? 'allowed' : 'normal');

  box.replaceChildren(h(`
    <div>
      <form class="settings">
        <h3>Rules</h3>
        <label>Name <input name="name" value="${esc(d.name)}"></label>
        <label>Free time every day (minutes) <input name="dailyMinutes" type="number" min="0" max="1440" value="${st.dailyMinutes}"></label>
        <label>Minutes earned per game <input name="minutesPerGame" type="number" min="0" max="1440" value="${st.minutesPerGame}"></label>
        <label>Max earned from games per day (0 = no limit) <input name="maxEarnedPerDay" type="number" min="0" max="1440" value="${st.maxEarnedPerDay}"></label>
        <h3>Opening time</h3>
        <label class="toggle"><input type="checkbox" name="openOn" ${st.openAt ? 'checked' : ''}>
          <span><b>Lock the phone until a set time</b>: every day from midnight, the phone shows a black screen that says when it opens.
          No apps and no EarnTime games. Your kid can still answer calls and call emergency numbers.
          Needs phone app 0.4.6 or newer.</span></label>
        <div data-open-at ${st.openAt ? '' : 'hidden'}><label>Opens every day at <input name="openAt" type="time" required value="${esc(st.openAt || '15:00')}"></label></div>
        <h3>Sound and Bluetooth</h3>
        <label class="toggle"><input type="checkbox" name="bluetooth" ${st.bluetooth ? 'checked' : ''}>
          <span><b>Allow Bluetooth</b>: your kid can turn it on and off. Unticked: it stays off, so wireless earphones, speakers,
          watches and hearing devices don't work. Earphones with a cable still do.</span></label>
        <label><span>Maximum volume: <b data-volume>${volumeText(st.maxVolume)}</b></span>
          <input name="maxVolume" type="range" min="10" max="100" step="10" value="${st.maxVolume}"></label>
        <p class="hint">For videos, music and games, on the speaker and on earphones. Ringtone, alarms and calls stay as they are.
          Both settings need phone app 0.4.7 or newer.</p>
        <h3>Games</h3>
        <p class="hint"><b>Rounds</b>: how many your kid plays to earn <b data-reward>${st.minutesPerGame}</b> minutes, 1 to 20.
          <b>Times a day</b>: how often your kid can finish that game each day, 0 = no limit. It resets the next day.</p>
        <div class="rounds"><div class="head"><span>Game</span><span>Rounds</span><span>Times a day</span></div>${games.map((g) => `
          <div><span>${esc(g.title)}</span>
            <input aria-label="${esc(g.title)}: rounds" type="number" name="rounds" data-game="${esc(g.id)}" min="1" max="20" step="1" required inputmode="numeric" value="${st.gameRounds?.[g.id] || g.rounds}">
            <input aria-label="${esc(g.title)}: times a day" type="number" name="plays" data-game="${esc(g.id)}" min="0" max="50" step="1" required inputmode="numeric" value="${st.gamePlays?.[g.id] || 0}"></div>`).join('')}</div>
        <label class="toggle"><input type="checkbox" name="newSheetOnWrong" ${st.newSheetOnWrong ? 'checked' : ''}>
          <span><b>New sheet after a wrong answer</b>: the round doesn't count, and your kid gets a new one to answer.
          Off: your kid can try again on the same sheet. Memory Match, Letters and Numbers, and Color the Picture have no wrong answers.</span></label>
        <h3>Home screen</h3>
        <label class="toggle"><input type="checkbox" name="simpleHome" ${st.simpleHome ? 'checked' : ''}>
          <span><b>Simple home screen</b>: replaces the phone's home screen with EarnTime's. It shows only
          the apps chosen below, plus Games and the time left. No other icons, no news page.</span></label>
        <p class="hint">Apps on the simple home screen (top to bottom). Games is always there.</p>
        <div class="home-apps" data-home-list></div>
        <select data-home-add><option value="">＋ Add an app to the home screen…</option></select>
        <h3>Apps</h3>
        <p class="hint"><b>Normal</b>: uses your kid's time, paused when time runs out.
          <b>Always allowed</b>: never paused, doesn't use time.
          <b>Blocked</b>: hidden from the phone completely.
          Phone, the home screen, Settings and EarnTime are always available.</p>
        <div class="apps">${apps.length ? apps.map((a) => `
          <label class="app ${modeOf(a.pkg)}">
            <span>${esc(a.label)}</span>
            <select name="app" data-pkg="${esc(a.pkg)}">
              <option value="normal" ${modeOf(a.pkg) === 'normal' ? 'selected' : ''}>Normal</option>
              <option value="allowed" ${modeOf(a.pkg) === 'allowed' ? 'selected' : ''}>Always allowed</option>
              <option value="blocked" ${modeOf(a.pkg) === 'blocked' ? 'selected' : ''}>Blocked</option>
            </select>
          </label>`).join('')
          : '<p class="hint">The app list appears once the phone connects.</p>'}</div>
        <button class="primary">Save</button>
      </form>

      <h3>Last 14 days</h3>
      <table class="days"><tr><th>Day</th><th>Used</th><th>Games</th><th>Given</th></tr>
        ${days.map((x) => `<tr><td>${esc(x.date)}</td><td>${fmt(x.used_min)}</td><td>+${fmt(x.earned_min)}</td><td>${fmt(x.granted_min)}</td></tr>`).join('') || '<tr><td colspan="4">No data yet</td></tr>'}
      </table>

      <h3>Activity</h3>
      <ul class="events">${events.map((e) => eventLine(e, games)).join('') || '<li>No activity yet</li>'}</ul>

      <h3>Phone app</h3>
      <div data-apk-info></div>
      <p class="hint update-status" data-update-status>${updateLine(d.update)}</p>
      <div class="actions"><button data-check>🔄 Check for update</button></div>
      <div class="actions"><button class="primary" data-update>⬆️ Update Phone</button></div>

      <h3>Danger zone</h3>
      <div class="actions">
        <button class="ghost" data-release>Release phone</button>
        <button class="danger" data-remove>Remove</button>
      </div>
      <p class="hint">Release unblocks everything and removes EarnTime's Device Owner rights so it can be uninstalled.</p>
    </div>`));
  box.hidden = false;

  // Home screen app picker: reorder, remove, add
  const listEl = box.querySelector('[data-home-list]'), addEl = box.querySelector('[data-home-add]');
  const drawHome = () => {
    listEl.replaceChildren(...(homeList.length ? homeList.map((pkg, i) => h(`
      <div class="home-app">
        <span>${esc(labelOf(pkg))}</span>
        <button type="button" class="ghost" data-up ${i === 0 ? 'disabled' : ''} aria-label="Move up">▲</button>
        <button type="button" class="ghost" data-down ${i === homeList.length - 1 ? 'disabled' : ''} aria-label="Move down">▼</button>
        <button type="button" class="ghost" data-remove aria-label="Remove">✕</button>
      </div>`)) : [h('<p class="hint">No apps yet: only Games will show.</p>')]));
    listEl.querySelectorAll('.home-app').forEach((row, i) => {
      row.querySelector('[data-up]').onclick = () => { [homeList[i - 1], homeList[i]] = [homeList[i], homeList[i - 1]]; drawHome(); };
      row.querySelector('[data-down]').onclick = () => { [homeList[i + 1], homeList[i]] = [homeList[i], homeList[i + 1]]; drawHome(); };
      row.querySelector('[data-remove]').onclick = () => { homeList.splice(i, 1); drawHome(); };
    });
    addEl.replaceChildren(h('<option value="">＋ Add an app to the home screen…</option>'),
      ...apps.filter((a) => !homeList.includes(a.pkg)).map((a) => h(`<option value="${esc(a.pkg)}">${esc(a.label)}${blocked.has(a.pkg) ? ' (blocked)' : ''}</option>`)));
  };
  addEl.onchange = () => { if (addEl.value) { homeList.push(addEl.value); drawHome(); } };
  drawHome();

  box.querySelectorAll('select[name=app]').forEach((sel) => {
    sel.onchange = () => { sel.closest('.app').className = `app ${sel.value}`; };
  });
  const openOn = box.querySelector('[name=openOn]');
  openOn.onchange = () => { box.querySelector('[data-open-at]').hidden = !openOn.checked; };
  const volume = box.querySelector('[name=maxVolume]');
  volume.oninput = () => { box.querySelector('[data-volume]').textContent = volumeText(volume.value); };
  const perGame = box.querySelector('[name=minutesPerGame]');
  perGame.oninput = () => { box.querySelector('[data-reward]').textContent = perGame.value || 0; };
  box.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = {
      name: f.name.value,
      dailyMinutes: Number(f.dailyMinutes.value),
      minutesPerGame: Number(f.minutesPerGame.value),
      maxEarnedPerDay: Number(f.maxEarnedPerDay.value),
      openAt: f.openOn.checked ? f.openAt.value : '',
      bluetooth: f.bluetooth.checked,
      maxVolume: Number(f.maxVolume.value),
      newSheetOnWrong: f.newSheetOnWrong.checked,
      gameRounds: Object.fromEntries([...f.querySelectorAll('[name=rounds]')].map((x) => [x.dataset.game, Number(x.value)])),
      gamePlays: Object.fromEntries([...f.querySelectorAll('[name=plays]')].map((x) => [x.dataset.game, Number(x.value)])),
    };
    if (apps.length) {
      const picks = [...f.querySelectorAll('select[name=app]')];
      body.allowedApps = picks.filter((x) => x.value === 'allowed').map((x) => x.dataset.pkg);
      body.blockedApps = picks.filter((x) => x.value === 'blocked').map((x) => x.dataset.pkg);
    }
    body.homeApps = homeList;
    body.simpleHome = f.simpleHome.checked;
    await act(() => api(`/admin/devices/${id}/settings`, { method: 'PUT', body }), 'Saved');
  };
  // Redraws only this section, so unsaved changes in the rules form are kept
  const checkBtn = box.querySelector('[data-check]');
  const drawApk = () => {
    const now = devices.find((x) => x.id === id) || d;
    box.querySelector('[data-apk-info]').innerHTML = apkInfo(now, apk);
    box.querySelector('[data-update]').disabled = !(apk && now.online);
  };
  drawApk();
  checkBtn.onclick = async () => {
    checkBtn.disabled = true;
    checkBtn.textContent = '🔄 Checking…';
    try {
      [devices, apk] = await Promise.all([api('/admin/devices'), api('/admin/update')]);
      render();
      drawApk();
      toast(updateCheck(devices.find((x) => x.id === id)?.info?.appVersion, apk));
    } catch (err) { toast(err.message); }
    checkBtn.disabled = false;
    checkBtn.textContent = '🔄 Check for update';
  };
  box.querySelector('[data-update]').onclick = async () => {
    if (!confirm(`Install ${apk.file} on ${d.name}? EarnTime restarts on the phone for a few seconds.`)) return;
    try {
      await api(`/admin/devices/${id}/update`, { method: 'POST' });
      toast('Update sent to phone');
    } catch (err) { toast(err.message); }
  };
  box.querySelector('[data-release]').onclick = async () => {
    if (!confirm(`Release ${d.name}? All apps get unblocked and EarnTime stops controlling the phone.`)) return;
    const r = await api(`/admin/devices/${id}/release`, { method: 'POST' });
    toast(r.sent ? 'Release sent to phone' : 'Phone is offline, try again when it is online');
  };
  box.querySelector('[data-remove]').onclick = async () => {
    if (!confirm(`Remove ${d.name} from the panel? Release it first if you want to uninstall the app.`)) return;
    openId = null;
    await act(() => api(`/admin/devices/${id}`, { method: 'DELETE' }), 'Removed');
  };
}

// ---------- phone app updates ----------
const versionIn = (s) => String(s ?? '').match(/\d+(?:\.\d+)+/)?.[0];

/** Compares the phone's version with the one in the APK's file name (e.g. earntime-0.4.5.apk). */
function updateCheck(phoneVersion, apk) {
  if (!apk) return 'No update file on the server';
  const have = versionIn(phoneVersion), found = versionIn(apk.file);
  if (!found) return '❔ Can\'t tell if this is newer: no version number in the file name';
  if (!have) return `❔ Version ${found} is on the server, but the phone's version is unknown`;
  const diff = found.localeCompare(have, undefined, { numeric: true });
  if (diff > 0) return `🆕 Update available: ${have} → ${found}`;
  return diff === 0 ? `✅ Up to date (${have})` : `✅ No update: the phone has ${have}, the file is older (${found})`;
}

function apkInfo(d, apk) {
  return `
    <p class="hint">On the phone now: <b>${esc(d.info?.appVersion || 'unknown')}</b>${d.online ? '' : ' (phone offline)'}</p>
    <p class="hint">In the APKUpdate folder: ${apk
      ? `<b>${esc(apk.file)}</b> · ${(apk.size / 1048576).toFixed(1)} MB · ${new Date(apk.modified).toLocaleString()}`
      : '<b>nothing</b> (put an .apk file in the APKUpdate folder on the server)'}</p>
    <p class="hint"><b>${esc(updateCheck(d.info?.appVersion, apk))}</b></p>`;
}

function updateLine(u) {
  if (!u) return '';
  const label = { sent: '📨 Sent to phone', downloading: '⬇️ Downloading', installing: '⚙️ Installing',
    done: '✅ Installed', failed: '❌ Failed' }[u.status] || esc(u.status);
  return `Last update: ${label}${u.message ? ` · ${esc(u.message)}` : ''} · ${ago(u.ts)}`;
}

function eventLine(e, games) {
  const when = new Date(e.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  let text;
  switch (e.type) {
    case 'grant': text = `${e.minutes > 0 ? 'You gave' : 'You removed'} ${fmt(Math.abs(e.minutes))}${e.detail ? ` (${esc(e.detail)})` : ''}`; break;
    case 'earn': {
      let info = {}; try { info = JSON.parse(e.detail); } catch {}
      const id = String(info.game || 'a game');
      const title = games.find((g) => g.id === id)?.title || id[0].toUpperCase() + id.slice(1); // removed games only have their id
      text = `🎮 Finished <b>${esc(title)}</b> ${info.total ? `(${info.score}/${info.total})` : ''} → +${fmt(e.minutes)}`;
      break;
    }
    case 'lock': text = '🔒 Locked'; break;
    case 'unlock': text = '🔓 Unlocked'; break;
    case 'open': text = '🔓 Opened early for the day'; break;
    case 'settings': text = 'Rules changed'; break;
    case 'paired': text = '📱 Phone paired'; break;
    case 'update': text = `⬆️ Update ${esc(e.detail)}`; break;
    default: text = esc(e.type);
  }
  return `<li><span class="when">${when}</span> ${text}</li>`;
}

// ---------- pairing ----------
async function addPhone() {
  const name = prompt('Name for this phone (for example: Anna\'s phone)');
  if (!name?.trim()) return;
  try {
    const { code, expiresInMinutes } = await api('/admin/pair-code', { method: 'POST', body: { name } });
    const dlg = h(`
      <dialog class="pair">
        <h2>Pair ${esc(name)}</h2>
        <p>In the EarnTime app on the phone, enter this server address and code:</p>
        <p class="server">${esc(location.origin)}</p>
        <p class="code">${code.slice(0, 3)} ${code.slice(3)}</p>
        <p class="hint">Code works for ${expiresInMinutes} minutes.</p>
        <button class="primary">Done</button>
      </dialog>`);
    document.body.append(dlg);
    dlg.querySelector('button').onclick = () => { dlg.close(); dlg.remove(); refresh(); };
    dlg.showModal();
  } catch (err) {
    toast(err.message);
  }
}

// ---------- boot ----------
function start() {
  barActions.hidden = false;
  app.replaceChildren();
  refresh();
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, 5000);
}

document.querySelector('#addBtn').onclick = addPhone;
document.querySelector('#logoutBtn').onclick = logout;
document.addEventListener('visibilitychange', () => { if (!document.hidden && localStorage.getItem(TOKEN_KEY)) refresh(); });
localStorage.getItem(TOKEN_KEY) ? start() : showLogin();
