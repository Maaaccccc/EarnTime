// EarnTime games SDK.
// A game page includes art.js + this file and calls EarnTime.play({ round }). Rewards only count when
// the page was opened from the EarnTime app, which passes the device token in the URL (#token=...).
// Without it, games run in practice mode. Tools for rounds: link, mover, choose, shape, art.
(() => {
  const TOKEN_KEY = 'earntime.token';
  const hashToken = new URLSearchParams(location.hash.slice(1)).get('token');
  if (hashToken) {
    localStorage.setItem(TOKEN_KEY, hashToken);
    history.replaceState(null, '', location.pathname + location.search);
  }
  const token = () => localStorage.getItem(TOKEN_KEY);
  const gameId = location.pathname.split('/').filter(Boolean)[1] || null;

  async function api(path, body) {
    const res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(token() ? { authorization: `Bearer ${token()}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
    return data;
  }

  // ---------- sound + speech ----------
  let audio;
  function tone(freqs, dur = 0.12, volume = 0.15) {
    try {
      audio ||= new AudioContext();
      freqs.forEach((f, i) => {
        const o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = f;
        o.connect(g); g.connect(audio.destination);
        const t = audio.currentTime + i * dur;
        g.gain.setValueAtTime(volume, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + dur);
        o.start(t); o.stop(t + dur);
      });
    } catch { /* no audio, no problem */ }
  }
  const sounds = {
    right: () => tone([660, 880]),
    again: () => tone([392], 0.15, 0.06), // soft on purpose: a wrong try is not a failure
    win: () => tone([523, 659, 784, 1047], 0.15),
  };
  function say(text) {
    if (!text) return;
    if (window.EarnTimeAndroid) return window.EarnTimeAndroid.speak(text); // inside the app
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.85;
    speechSynthesis.speak(u);
  }

  // ---------- small helpers ----------
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const svg = (inner, label = '', size = 120) =>
    `<svg viewBox="0 0 ${size} ${size}" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${inner}</svg>`;
  const art = (name) => svg(ART[name].svg, ART[name].label);

  const COLORS = { blue: '#2f6fde', yellow: '#f7c325', red: '#d8392b', green: '#2e8b57', purple: '#8557c7' };
  const SHAPES = {
    circle: 'M60 8 A52 52 0 1 1 59.9 8 Z', square: 'M14 14 H106 V106 H14 Z', triangle: 'M60 12 L112 104 H8 Z',
    star: 'M60 8 L74.7 41.8 L111.4 45.3 L83.8 69.7 L91.7 105.7 L60 87 L28.3 105.7 L36.2 69.7 L8.6 45.3 L45.3 41.8 Z',
    heart: 'M60 106 Q8 68 13 38 Q22 12 44 17 Q56 21 60 36 Q64 21 76 17 Q98 12 107 38 Q112 68 60 106 Z',
    diamond: 'M60 6 L108 60 L60 114 L12 60 Z',
  };
  const shape = (kind, color) =>
    svg(`<path d="${SHAPES[kind]}" fill="${COLORS[color] || color}" stroke="${COLORS[color] || color}" stroke-width="6" stroke-linejoin="round"/>`, `${COLORS[color] ? `${color} ` : ''}${kind}`);

  function shake(...els) {
    for (const e of els) { e.classList.remove('shake'); void e.offsetWidth; e.classList.add('shake'); }
  }
  let onMiss = () => {}, missText = 'Try again';
  function miss(...els) {
    onMiss();
    sounds.again();
    say(missText);
    shake(...els);
  }

  // ---------- drawing lines between two columns ----------
  // left/right: [{ id, html, label, cls }]. Cards with the same id belong together.
  // The kid can draw a line from either side, or tap one card and then the other.
  function link(stage, left, right) {
    return new Promise((resolve) => {
      const board = el('<div class="link"><div class="col"></div><div class="col"></div><svg class="wires" aria-hidden="true"></svg></div>');
      const wires = board.querySelector('svg');
      const done = [], misses = {};
      let chosen = null;
      const cards = [left, right].flatMap((list, side) => list.map((c) => {
        const b = el(`<button type="button" class="pic ${c.cls || ''}">${c.html}</button>`);
        board.querySelectorAll('.col')[side].append(b);
        return { ...c, side, b };
      }));
      stage.append(board);

      const dot = (c) => {
        const r = c.b.getBoundingClientRect(), o = board.getBoundingClientRect();
        return [(c.side ? r.left : r.right) - o.left, r.top + r.height / 2 - o.top];
      };
      const line = ([x1, y1], [x2, y2], color) => `<path d="M${x1} ${y1} L${x2} ${y2}" stroke="${color}" stroke-width="10" stroke-linecap="round" fill="none"/>`;
      function draw(live) {
        let s = done.map(([a, b, color]) => line(dot(a), dot(b), color)).join('');
        if (live) s += line(dot(live.from), live.to, COLORS.blue);
        for (const c of cards) {
          const [x, y] = dot(c), d = done.find((p) => p.includes(c));
          s += `<circle cx="${x}" cy="${y}" r="13" fill="#fff"/><circle cx="${x}" cy="${y}" r="8" fill="${d ? d[2] : c === chosen ? COLORS.blue : '#7d8494'}"/>`;
        }
        wires.innerHTML = s;
      }
      function choose(c) {
        chosen?.b.classList.remove('on');
        chosen = c;
        c?.b.classList.add('on');
        draw();
      }
      function join(a, b) {
        choose(null);
        if (a.id !== b.id) {
          miss(a.b, b.b);
          misses[a.id] = (misses[a.id] || 0) + 1;
          if (misses[a.id] >= 2) cards.find((c) => c.id === a.id && c.side !== a.side).b.classList.add('hint');
          return;
        }
        const color = [COLORS.green, COLORS.purple, '#c2571a', COLORS.blue][done.length % 4];
        done.push([a, b, color]);
        for (const c of [a, b]) { c.done = true; c.b.classList.remove('hint'); c.b.style.borderColor = color; }
        draw();
        sounds.right();
        say(a.label);
        if (done.length === left.length) { removeEventListener('resize', redraw); resolve(); }
      }
      function tap(c) {
        if (c.done) return;
        if (chosen && chosen.side !== c.side) join(chosen, c);
        else choose(chosen === c ? null : c);
      }
      const redraw = () => draw();
      addEventListener('resize', redraw);
      for (const c of cards) {
        let from = null, moved = false;
        c.b.onpointerdown = (e) => { if (!c.done) { from = [e.clientX, e.clientY]; moved = false; c.b.setPointerCapture(e.pointerId); } };
        c.b.onpointermove = (e) => {
          if (!from) return;
          if (!moved && Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 10) return;
          if (!moved) { moved = true; choose(c); }
          const o = board.getBoundingClientRect();
          draw({ from: c, to: [e.clientX - o.left, e.clientY - o.top] });
        };
        c.b.onpointerup = (e) => {
          if (!from) return;
          from = null;
          if (!moved) return tap(c);
          const other = cards.find((t) => t.side !== c.side && !t.done && inside(t.b, e, 18));
          if (other) join(c, other); else choose(null);
        };
        c.b.onpointercancel = () => { from = null; choose(null); };
        c.b.onclick = (e) => { if (e.detail === 0) tap(c); }; // keyboard
      }
      draw();
    });
  }
  function inside(node, e, margin) {
    const r = node.getBoundingClientRect();
    return e.clientX > r.left - margin && e.clientX < r.right + margin && e.clientY > r.top - margin && e.clientY < r.bottom + margin;
  }

  // ---------- moving things to where they belong ----------
  // Drag an item onto a target, or tap the item and then the target.
  // fits(item, target) says if it belongs there; place(item, target) shows it there.
  function mover({ total, fits, place }) {
    const targets = [], items = new Set();
    let chosen = null, left = total, finish;
    const done = new Promise((r) => { finish = r; });
    function choose(item) {
      chosen?.classList.remove('on');
      chosen = item;
      item?.classList.add('on');
    }
    function drop(item, target) {
      choose(null);
      if (!fits(item, target)) {
        miss(item);
        item.misses = (item.misses || 0) + 1;
        if (item.misses >= 2) targets.filter((t) => fits(item, t)).forEach((t) => t.classList.add('hint'));
        return;
      }
      targets.forEach((t) => t.classList.remove('hint'));
      items.delete(item);
      item.onpointerdown = item.onclick = null;
      sounds.right();
      place(item, target);
      if (--left === 0) finish();
    }
    return {
      done,
      target(node) {
        targets.push(node);
        node.addEventListener('click', () => { if (chosen) drop(chosen, node); });
      },
      item(node) {
        items.add(node);
        node.classList.add('drag');
        let from = null, moved = false;
        const back = () => { from = null; node.classList.remove('moving'); node.style.removeProperty('--x'); node.style.removeProperty('--y'); };
        node.onpointerdown = (e) => { from = [e.clientX, e.clientY]; moved = false; node.setPointerCapture(e.pointerId); };
        node.onpointermove = (e) => {
          if (!from) return;
          const dx = e.clientX - from[0], dy = e.clientY - from[1];
          if (!moved && Math.hypot(dx, dy) < 10) return;
          if (!moved) { moved = true; choose(null); node.classList.add('moving'); }
          node.style.setProperty('--x', `${dx}px`);
          node.style.setProperty('--y', `${dy}px`);
        };
        node.onpointerup = (e) => {
          if (!from) return;
          if (!moved) { back(); return choose(chosen === node ? null : node); }
          // Use the closest target near the finger, so the kid doesn't have to be exact
          const mid = (t) => { const r = t.getBoundingClientRect(); return Math.hypot(r.left + r.width / 2 - e.clientX, r.top + r.height / 2 - e.clientY); };
          const hit = targets.filter((t) => !t.full && inside(t, e, 24)).sort((a, b) => mid(a) - mid(b))[0];
          back();
          if (hit) drop(node, hit);
        };
        node.onpointercancel = back;
        node.onclick = (e) => { if (e.detail === 0) choose(chosen === node ? null : node); }; // keyboard
      },
    };
  }

  // ---------- tapping one answer ----------
  function choose(buttons, isRight) {
    return new Promise((resolve) => {
      let misses = 0;
      buttons.forEach((b) => {
        b.onclick = () => {
          if (isRight(b)) {
            buttons.forEach((x) => { x.disabled = true; x.classList.remove('hint'); });
            b.classList.add('right');
            sounds.right();
            return resolve(b);
          }
          b.disabled = true;
          b.classList.add('no');
          miss(b);
          if (++misses >= 2) buttons.find(isRight).classList.add('hint');
        };
      });
    });
  }

  // ---------- playing a game ----------
  const icon = {
    back: '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M15 5 L8 12 L15 19" fill="none" stroke="#1f2430" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    ear: '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M4 9 H8 L13 5 V19 L8 15 H4 Z" fill="currentColor"/><path d="M16.5 9 Q18.5 12 16.5 15 M19 6 Q23 12 19 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  };
  const root = () => document.querySelector('#game');

  async function begin() {
    if (token()) {
      try { return await api('/api/games/start', { gameId }); } catch (e) {
        if (e.status === 429) return { usedUp: true };
        if (e.status !== 401) throw e;
      }
    }
    const game = (await api('/api/games')).find((g) => g.id === gameId);
    return { playId: null, rounds: game?.rounds || 3 };
  }

  // round(ctx) plays one round and resolves when it is finished.
  // ctx: { stage, level (0 easy, 1, 2 harder), i (counts sheets), ask(text, spoken?) }
  async function play({ round }) {
    const box = root();
    let session;
    while (!session) {
      try { session = await begin(); } catch {
        box.replaceChildren(el('<div class="result" style="color:var(--ink)"><h1>No connection</h1><p>Check the internet, then try again.</p><button class="big-btn">Try again</button><a class="big-btn" href="/games/">All games</a></div>'));
        await new Promise((r) => { box.querySelector('button').onclick = r; });
      }
    }
    if (session.usedUp) {
      box.replaceChildren(el(`<div class="result" style="color:var(--ink)"><div class="cheer">${svg(ART.queen.svg)}</div><h1>All done for today!</h1><p>Pick another game, or play this one tomorrow.</p><a class="big-btn" href="/games/">All games</a></div>`));
      return say('All done for today! Pick another game.');
    }
    const { rounds, playId, newSheetOnWrong } = session;
    if (newSheetOnWrong) missText = "Not that one. Let's try a new one";
    let score = 0, sheet = 0;
    for (let i = 0; i < rounds; i++) {
      let missed = false, spoken = '';
      const wrong = new Promise((r) => { onMiss = () => { missed = true; r(); }; });
      const dots = rounds <= 6
        ? Array.from({ length: rounds }, (_, k) => `<span class="dot ${k < i ? 'done' : k === i ? 'now' : ''}"></span>`).join('')
        : `${i + 1} / ${rounds}`;
      box.replaceChildren(
        el(`<div class="top"><a href="/games/" aria-label="Back to all games">${icon.back}</a><div class="name">${document.title}</div><div class="progress" role="img" aria-label="Round ${i + 1} of ${rounds}">${dots}</div></div>`),
        el('<h1 class="ask" aria-live="polite"></h1>'),
        el('<div class="stage"></div>'),
        el(`<button type="button" class="big-btn hear">${icon.ear}Hear it again</button>`),
      );
      const stage = box.querySelector('.stage');
      box.querySelector('.hear').onclick = () => say(spoken);
      const ask = (text, speak = text) => { box.querySelector('.ask').textContent = text; spoken = speak; setTimeout(() => say(speak), 250); };
      const played = round({ stage, i: sheet++, ask, level: Math.min(2, Math.floor((i * 3) / rounds)) });
      await (newSheetOnWrong ? Promise.race([played, wrong]) : played);
      if (newSheetOnWrong && missed) { // this round doesn't count: same round again with a new sheet
        stage.inert = true;
        stage.append(el('<div class="praise"><span style="background:var(--primary)">New one!</span></div>'));
        await wait(2000);
        i--;
        continue;
      }
      if (!missed) score++;
      await wait(700);
      const word = pick(['Great!', 'Yes!', 'You did it!', 'Nice!']);
      stage.append(el(`<div class="praise"><span>${word}</span></div>`));
      say(word);
      await wait(1100);
    }
    await finish(box, { playId, score, total: rounds });
  }

  async function finish(box, { playId, score, total }) {
    let result;
    while (!result) {
      try { result = playId ? await api('/api/games/complete', { playId, gameId, score, total }) : { practice: true }; } catch (e) {
        if (e.status) { result = { error: e.message }; break; }
        // Offline: keep the finished game and let the kid try again
        box.replaceChildren(el('<div class="result" style="color:var(--ink)"><h1>You finished!</h1><p>No internet yet. Tap to get your time.</p><button class="big-btn">Get my time</button></div>'));
        await new Promise((r) => { box.querySelector('button').onclick = r; });
      }
    }
    let reward;
    if (result.practice) reward = 'Practice game. Open games from the EarnTime app to earn time.';
    else if (result.error) reward = 'Your time could not be saved. Please ask for help.';
    else if (result.awarded > 0) reward = `You earned<b>+${result.awarded} minutes</b>`;
    else if (result.passed === false) reward = 'Almost! Play again to earn time.';
    else reward = 'You earned all your game time for today!';
    document.body.style.background = '#2e7d55';
    box.replaceChildren(el(`
      <div class="result">
        <div class="cheer">${svg(ART.queen.svg)}</div>
        <h1>Great job!</h1>
        <div class="reward">${reward}</div>
        ${result.playsLeft === 0 ? '' : '<button class="big-btn" style="background:#f7cb2d;color:var(--ink)">Play again</button>'}
        <a class="big-btn" style="background:none;border:4px solid #fff" href="/games/">All games</a>
      </div>`));
    const again = box.querySelector('button');
    if (again) again.onclick = () => location.reload();
    sounds.win();
    say(result.awarded > 0 ? `Great job! You earned ${result.awarded} minutes!` : 'Great job!');
  }

  window.EarnTime = { api, play, link, mover, choose, miss, say, sounds, pick, shuffle, wait, el, svg, art, shape, COLORS, SHAPES, hasToken: () => !!token() };
})();
