import * as G from './game.js';
import { QUICK_SIZES, roomCap, openForQuick, startKick, voteKick, settleKick } from './quick.js';
import { CG, initPortal, syncPortal, portalInvite } from './portal.js';
import { firebaseConfig } from './firebase-config.js';
import { createVoice, firebaseVoiceTransport } from './voice.js';

// Portal and hub players use separate rooms.
const ROOT = CG ? 'crazygames/rooms' : 'uno-rooms';
const QUICK_PATH = CG ? 'crazygames/quick' : 'uno-quick'; // uno-quick/<size>: code of the open public room for that table size
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const AV_COLORS = ['#ff3b4f', '#ff8a2a', '#e9b100', '#1fc26b', '#10b5a8', '#2f8cff', '#7c5cff', '#d63fa0', '#a8653c', '#5f9a2a', '#3f5fb5', '#c2456e', '#2e9e6b', '#9b3fe0', '#ff6a48'];
const EMOJIS = ['😂', '🔥', '😡', '😱', '👏', '💀'];
const COLOR_HEX = { r: '#ff3b4f', y: '#ffc928', g: '#1fc26b', b: '#2f8cff' };

// Each browser tab is its own player (sessionStorage survives refresh).
const me = sessionStorage.getItem('lc-id') || (() => { const id = 'p' + Math.random().toString(36).slice(2, 10); sessionStorage.setItem('lc-id', id); return id; })();
// On CrazyGames names are never typed (strangers see them): the account name, or a guest number.
let myName = CG ? `Guest${1000 + (parseInt(me.slice(1), 36) % 9000)}` : localStorage.getItem('lc-name') || '';
let quickSize = QUICK_SIZES.includes(+localStorage.getItem('lc-qsize')) ? +localStorage.getItem('lc-qsize') : 4;
function savedRules() {
  try { return { ...G.DEFAULT_RULES, ...JSON.parse(localStorage.getItem('lc-rules') || '{}') }; } catch { return { ...G.DEFAULT_RULES }; }
}
const RULE_INFO = {
  stack: ['Stack +2 / +4', '+2 on +2, +4 on +2 or +4 — next player stacks or takes it all'],
  multi: ['Play doubles', 'Play all cards with the same number in one go'],
};

let backend = null; // { kind, code, transact(fn), listen(), stop() }
let room = null; // latest room snapshot
let fb = null; // firebase modules once loaded
const online = !!firebaseConfig.apiKey;

/* ================= Sound (tiny synth, no files) ================= */
const Sound = (() => {
  let ctx = null;
  let muted = localStorage.getItem('lc-mute') === '1';
  let forced = false; // the portal's own mute setting wins over ours
  const ac = () => { try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); } catch { ctx = null; } return ctx; };
  function tone(freq, dur, type = 'sine', vol = 0.12, when = 0, slide = 0) {
    const c = !muted && !forced && ac(); if (!c) return;
    const t = c.currentTime + when, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.05);
  }
  function noise(dur, vol = 0.2, freq = 2000, when = 0) {
    const c = !muted && !forced && ac(); if (!c) return;
    const t = c.currentTime + when, len = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = buf; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 0.9; g.gain.value = vol;
    s.connect(f).connect(g).connect(c.destination); s.start(t);
  }
  return {
    get muted() { return muted || forced; },
    force(v) { forced = v; },
    toggle() { muted = !muted; localStorage.setItem('lc-mute', muted ? '1' : '0'); return muted; },
    unlock() { const c = ac(); c && c.state === 'suspended' && c.resume(); },
    play() { noise(0.14, 0.45, 1800); tone(150, 0.09, 'triangle', 0.1); },
    draw(when = 0) { noise(0.09, 0.22, 3800, when); },
    turn() { tone(660, 0.18, 'sine', 0.13); tone(990, 0.3, 'sine', 0.13, 0.12); },
    action() { tone(260, 0.35, 'sawtooth', 0.05, 0, 90); tone(520, 0.25, 'square', 0.04, 0.04, 1040); },
    call() { tone(880, 0.1, 'square', 0.05); tone(1320, 0.2, 'square', 0.05, 0.1); },
    wild() { [523, 659, 784, 988].forEach((f, i) => tone(f, 0.16, 'triangle', 0.08, i * 0.05)); },
    win() { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.4, 'triangle', 0.12, i * 0.11)); },
    error() { tone(140, 0.16, 'square', 0.05); },
    chat() { tone(1046, 0.07, 'sine', 0.07); tone(1568, 0.12, 'sine', 0.06, 0.06); },
  };
})();
// iOS only unlocks audio on click, not pointerdown.
for (const t of ['pointerdown', 'click']) document.addEventListener(t, () => { Sound.unlock(); voice?.resume(); }, { passive: true });

/* ================= Helpers ================= */
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 2400);
}
function normalizeRoom(r) {
  if (!r) return r;
  r.players = r.players || {};
  r.presence = r.presence || {};
  r.reactions = r.reactions || {};
  r.chat = r.chat || {};
  if (r.game) G.normalize(r.game);
  return r;
}
const playerList = (r) => Object.entries(r.players || {}).map(([id, p]) => ({ id, ...p })).sort((a, b) => a.joined - b.joined);
const nameOf = (id) => room?.players[id]?.name || room?.game?.names?.[id] || 'Someone';
function avColor(id) {
  const i = playerList(room).findIndex((p) => p.id === id);
  return AV_COLORS[(i < 0 ? 0 : i) % AV_COLORS.length];
}
const avaHTML = (id, cls = '') => `<span class="ava ${cls}" style="--ac:${avColor(id)};background:${avColor(id)}">${esc((nameOf(id) || '?')[0].toUpperCase())}</span>`;
const isOnline = (id) => backend?.kind !== 'online' || !!room?.presence?.[id];

/* ================= Online backend (Firebase Realtime Database) ================= */
async function loadFirebase() {
  if (fb) return fb;
  const v = '10.12.2';
  const [appMod, dbMod] = await Promise.all([
    import(`https://www.gstatic.com/firebasejs/${v}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${v}/firebase-database.js`),
  ]);
  const fbApp = appMod.initializeApp(firebaseConfig);
  fb = { ...dbMod, db: dbMod.getDatabase(fbApp) };
  return fb;
}

async function connectOnline(code) {
  const f = await loadFirebase();
  const roomRef = f.ref(f.db, `${ROOT}/${code}`);
  let unsub = null;
  const b = {
    kind: 'online',
    code,
    async transact(fn) {
      let err = null;
      try {
        await f.runTransaction(roomRef, (r) => {
          if (!r) return r; // retried with the server value
          normalizeRoom(r);
          err = fn(r);
          if (err) return undefined; // abort
          return r.__delete ? null : r;
        });
      } catch (e) {
        err = e.message || 'Connection problem';
      }
      if (err) { toast(err); Sound.error(); }
      return err;
    },
    listen() {
      unsub = f.onValue(roomRef, (snap) => {
        room = normalizeRoom(snap.val());
        if (!room || !room.players[me]) { if (backend === b) goHome(room ? 'You were removed from the room.' : 'Room closed.'); return; }
        render();
      });
      const presRef = f.ref(f.db, `${ROOT}/${code}/presence/${me}`);
      f.onValue(f.ref(f.db, '.info/connected'), (s) => {
        if (s.val() === true && backend === b) {
          f.onDisconnect(presRef).remove();
          f.set(presRef, true).catch(() => {});
        }
      });
    },
    stop() { unsub && unsub(); },
  };
  return b;
}

function newCode() {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 4 }, () => L[Math.floor(Math.random() * L.length)]).join('');
}

async function makeRoom(size) {
  const f = await loadFirebase();
  for (let tries = 0; tries < 5; tries++) {
    const code = newCode();
    const res = await f.runTransaction(f.ref(f.db, `${ROOT}/${code}`), (r) => {
      if (r) return; // taken
      return { host: me, status: 'lobby', created: Date.now(), settings: savedRules(), ...(size ? { public: true, size } : {}), players: { [me]: { name: myName, joined: Date.now(), wins: 0 } } };
    });
    if (res.committed) return code;
  }
  toast('Could not create a room, try again.');
  return null;
}

async function createRoom() {
  if (!saveName()) return;
  const code = await makeRoom(0);
  if (code) enterRoom(code);
}

// Quick play: one shared pointer to the open public room, so nobody has to list rooms.
async function quickPlay(size) {
  if (!saveName()) return;
  const f = await loadFirebase();
  const qRef = f.ref(f.db, `${QUICK_PATH}/${size}`);
  for (let tries = 0; tries < 3; tries++) {
    const seen = (await f.get(qRef)).val() ?? null;
    if (seen && openForQuick((await f.get(f.ref(f.db, `${ROOT}/${seen}`))).val(), G.MAX_PLAYERS)) return joinRoom(seen);
    const code = await makeRoom(size);
    if (!code) return;
    // Claim the pointer only if nobody moved it since we looked; null first = Firebase's empty cache, retried with the server value.
    const res = await f.runTransaction(qRef, (cur) => (cur === seen ? code : cur === null ? null : undefined));
    if (res.committed && res.snapshot.val() === code) return enterRoom(code);
    await f.remove(f.ref(f.db, `${ROOT}/${code}`)); // someone else opened a room first: join theirs instead
  }
  toast('Could not find a room, try again.');
}

async function joinRoom(code) {
  if (!saveName()) return;
  code = code.trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) return toast('Room codes are 4 letters.');
  const b = await connectOnline(code);
  const err = await b.transact((r) => {
    if (r.players[me]) { r.players[me].name = myName; return null; }
    if (r.status !== 'lobby') return 'That game already started — wait for the next round.';
    if (Object.keys(r.players).length >= roomCap(r, G.MAX_PLAYERS)) return `Room is full (${roomCap(r, G.MAX_PLAYERS)} players).`;
    r.players[me] = { name: myName, joined: Date.now(), wins: 0 };
    return null;
  });
  if (err) return;
  const snap = await fb.get(fb.ref(fb.db, `${ROOT}/${code}/players/${me}`));
  if (!snap.exists()) return toast('No room with that code.');
  enterRoom(code, b);
}

async function enterRoom(code, b) {
  backend = b || (await connectOnline(code));
  history.replaceState(null, '', `?room=${code}`);
  startVoice(code);
  backend.listen();
}

/* ================= Practice backend (local, with bots) ================= */
const BOT_NAMES = ['Ada', 'Bo', 'Cleo', 'Dex', 'Eli', 'Fay', 'Gus', 'Hana', 'Ivo', 'Juno', 'Kai', 'Lux', 'Milo', 'Nia'];
let botTimer = null, catchTimer = null;
function startPractice(bots) {
  if (!saveName()) return;
  const players = { [me]: { name: myName, joined: 0, wins: 0 } };
  for (let i = 0; i < bots; i++) players['bot' + i] = { name: BOT_NAMES[i], joined: i + 1, wins: 0, bot: true };
  room = { host: me, status: 'lobby', players, presence: {}, settings: savedRules() };
  backend = {
    kind: 'local',
    code: 'PRACTICE',
    async transact(fn) {
      const draft = normalizeRoom(structuredClone(room));
      const err = fn(draft);
      if (err) { toast(err); Sound.error(); return err; }
      room = draft;
      render();
      scheduleBots();
      return null;
    },
    listen() {},
    stop() { clearTimeout(botTimer); clearTimeout(catchTimer); catchTimer = null; },
  };
  actions.start();
}
function scheduleBots() {
  if (backend?.kind !== 'local') return;
  clearTimeout(botTimer);
  const g = room.game;
  if (!g || g.winner || room.status !== 'playing') return;
  const id = G.current(g);
  if (g.unsafe[me] && !catchTimer) {
    catchTimer = setTimeout(() => {
      catchTimer = null;
      const bot = room.game?.order.find((x) => x !== me);
      if (bot && room.game?.unsafe[me]) backend.transact((r) => { G.catchPlayer(r.game, bot, me); return null; });
    }, rand(2200, 3800));
  }
  if (!room.players[id]?.bot) return;
  const firstMove = g.fx?.seq === 1;
  botTimer = setTimeout(() => {
    backend.transact((r) => {
      const gg = r.game;
      if (G.current(gg) !== id || gg.winner) return null;
      const m = G.botMove(gg, id);
      if (m.type === 'play') {
        if (m.callFirst && !gg.called[id]) return G.callLast(gg, id); // call now, play next tick
        const e = G.playCards(gg, id, m.indices, m.color);
        if (!e) creditWin(r);
        return e;
      }
      if (m.type === 'draw') return G.drawOne(gg, id);
      return G.pass(gg, id);
    });
  }, firstMove ? 2200 : rand(750, 1150));
}

/* ================= Actions (shared by both backends) ================= */
function creditWin(r) {
  const w = r.game?.winner;
  if (w && !r.game.credited) { r.game.credited = true; if (r.players[w]) r.players[w].wins = (r.players[w].wins || 0) + 1; }
}
const onlineIds = (r) => new Set(Object.keys(r.presence || {}));
// Removes the vote's target once everyone online agreed.
function applyKick(r) {
  const out = settleKick(r, onlineIds(r));
  return out ? removeFromRoom(r, out, false) : null;
}
function removeFromRoom(r, id, kicking) {
  if (kicking && (r.host !== me || r.public)) return r.public ? 'Start a vote to remove someone.' : 'Only the host can remove players.';
  delete r.players[id];
  delete r.presence[id];
  delete r.reactions[id];
  if (!Object.keys(r.players).length) { r.__delete = true; return null; }
  if (r.game && r.game.order.includes(id)) { G.removePlayer(r.game, id); creditWin(r); }
  if (r.host === id) r.host = playerList(r)[0]?.id || null;
  return null;
}
const actions = {
  start: () => backend.transact((r) => {
    if (r.host !== me) return 'Only the host can start.';
    const ps = playerList(r);
    if (ps.length < 2) return 'Need at least 2 players.';
    r.game = G.newGame(ps.map((p) => p.id), Object.fromEntries(ps.map((p) => [p.id, p.name])), { ...G.DEFAULT_RULES, ...(r.settings || {}) });
    r.status = 'playing';
    return null;
  }),
  // Quick play rooms deal by themselves once every seat is taken.
  autoStart: () => backend.transact((r) => {
    const ps = playerList(r);
    if (!r.public || r.status !== 'lobby' || ps.length < roomCap(r, G.MAX_PLAYERS)) return null;
    r.game = G.newGame(ps.map((p) => p.id), Object.fromEntries(ps.map((p) => [p.id, p.name])), { ...G.DEFAULT_RULES, ...(r.settings || {}) });
    r.status = 'playing';
    return null;
  }),
  startKick: (t) => backend.transact((r) => startKick(r, me, t, onlineIds(r)) || applyKick(r)),
  voteKick: (yes) => backend.transact((r) => voteKick(r, me, yes) || applyKick(r)),
  settleKick: () => backend.transact((r) => applyKick(r)),
  toLobby: () => backend.transact((r) => { if (r.host !== me) return 'Only the host can do that.'; r.status = 'lobby'; r.game = null; return null; }),
  setRule: (key, val) => {
    localStorage.setItem('lc-rules', JSON.stringify({ ...savedRules(), [key]: val }));
    return backend.transact((r) => {
      if (r.host !== me) return 'Only the host can change rules.';
      r.settings = { ...G.DEFAULT_RULES, ...(r.settings || {}), [key]: val };
      return null;
    });
  },
  play: (cards, idxs, color) => backend.transact((r) => {
    // Re-find the cards in case the hand shifted since the tap.
    const h = r.game.hands[me] || [];
    const used = new Set();
    const fixed = cards.map((c, k) => {
      let i = idxs[k];
      if (h[i] !== c || used.has(i)) i = r.game.pending === me && cards.length === 1 ? h.length - 1 : h.findIndex((x, j) => x === c && !used.has(j));
      used.add(i);
      return i;
    });
    const e = G.playCards(r.game, me, fixed, color);
    if (!e) creditWin(r);
    return e;
  }),
  draw: () => backend.transact((r) => G.drawOne(r.game, me)),
  pass: () => backend.transact((r) => G.pass(r.game, me)),
  call: () => backend.transact((r) => G.callLast(r.game, me)),
  catch: (t) => backend.transact((r) => G.catchPlayer(r.game, me, t)),
  kick: (id) => backend.transact((r) => removeFromRoom(r, id, true)),
  async leave() {
    if (backend?.kind === 'online') {
      const b = backend;
      backend = null;
      await b.transact((r) => removeFromRoom(r, me, false));
      b.stop();
    }
    goHome();
  },
};

function goHome(msg) {
  stopVoice();
  backend?.stop?.();
  backend = null;
  room = null;
  history.replaceState(null, '', location.pathname);
  render();
  if (msg) toast(msg);
}
function saveName() {
  const v = ($('#name')?.value ?? myName).trim().slice(0, CG ? 20 : 14);
  if (!v) { toast('Enter your name first.'); $('#name')?.focus(); return false; }
  myName = v;
  localStorage.setItem('lc-name', v);
  return true;
}

/* ================= Card elements ================= */
const ICON = {
  S: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M6.6 17.4 17.4 6.6"/></svg>',
  R: '<svg viewBox="0 0 24 24"><path d="M4 8.5h13.5M14 5l3.5 3.5L14 12M20 15.5H6.5M10 12l-3.5 3.5L10 19"/></svg>',
};
const SKIP_ICON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M5.8 18.2 18.2 5.8"/></svg>';
function symOf(v) {
  if (v === 'S' || v === 'R') return ICON[v];
  return { D: '+2', W: '★', W4: '+4' }[v] ?? v;
}
function labelOf(c) {
  if (c === 'W') return 'Wild';
  if (c === 'W4') return 'Wild draw four';
  const v = G.valueOf(c);
  return `${G.COLOR_NAMES[G.colorOf(c)]} ${{ S: 'skip', R: 'reverse', D: 'draw two' }[v] ?? v}`;
}
function faceHTML(c) {
  const wild = G.isWild(c);
  const col = wild ? 'w' : G.colorOf(c);
  const v = G.valueOf(c);
  const s = symOf(v);
  const cls = ['D', 'W4'].includes(v) ? 'txt' : v === '6' || v === '9' ? 'u' : '';
  return `<div class="face front c-${col}"><span class="pip tl">${s}</span><span class="gem"><span class="sym ${cls}">${s}</span></span><span class="pip br">${s}</span></div>`;
}
const BACK_HTML = '<div class="face back"><span class="bgem"></span><span class="blabel">LAST<br>CARD</span></div>';
function makeCard(c, down = false) {
  const el = document.createElement('div');
  el.className = 'card' + (down || !c ? ' down' : '');
  el.dataset.card = c || '';
  if (c) el.setAttribute('aria-label', labelOf(c));
  el.innerHTML = `<div class="inner">${c ? faceHTML(c) : ''}${BACK_HTML}</div>`;
  return el;
}

// Animate an element from a screen rect to where it currently sits.
function flyFrom(el, from, o = {}) {
  const to = el.getBoundingClientRect();
  const base = getComputedStyle(el).transform;
  const fin = base === 'none' ? '' : base;
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const sc = Math.max(0.2, Math.min(2, from.width / (to.width || 1)));
  const opts = { duration: o.dur || 480, delay: o.delay || 0, easing: 'cubic-bezier(.2,.8,.25,1)', fill: 'backwards' };
  el.animate([{ transform: `translate(${dx}px,${dy}px) ${fin} rotate(${o.spin || 0}deg) scale(${sc})` }, { transform: fin || 'none' }], opts);
  if (o.flip) el.querySelector('.inner').animate([{ transform: 'rotateY(180deg)' }, { transform: 'rotateY(180deg)', offset: 0.3 }, { transform: 'rotateY(0deg)' }], opts);
}
// A temporary card that flies between two rects in the effects layer.
function flyTemp(from, to, { delay = 0, dur = 520, card = null, fade = true } = {}) {
  const el = makeCard(card, !card);
  const w = 60, h = w * 1.48;
  Object.assign(el.style, { left: from.left + from.width / 2 - w / 2 + 'px', top: from.top + from.height / 2 - h / 2 + 'px' });
  $('#fxl').append(el);
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const a = el.animate(
    [{ transform: 'translate(0,0) rotate(0) scale(1)', opacity: 1 }, { transform: `translate(${dx}px,${dy}px) rotate(${rand(-200, 200)}deg) scale(.45)`, opacity: fade ? 0.2 : 1 }],
    { duration: dur, delay, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'both' },
  );
  a.onfinish = () => el.remove();
}
function burst(text, color, at) {
  const r = at || $('#center')?.getBoundingClientRect() || { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const b = document.createElement('div');
  b.className = 'burst' + (color ? ' colored' : '');
  b.style.cssText = `left:${x}px;top:${y}px;--bc:${color || '#fff'}`;
  b.textContent = text;
  const w = document.createElement('div');
  w.className = 'shockwave';
  w.style.cssText = `left:${x}px;top:${y}px;--bc:${color || '#fff'}`;
  $('#fxl').append(w, b);
  setTimeout(() => { b.remove(); w.remove(); }, 1200);
}

/* ================= Confetti ================= */
function confetti() {
  const cv = $('#confetti'), ctx = cv.getContext('2d'), dpr = devicePixelRatio || 1;
  cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; ctx.scale(dpr, dpr);
  const cols = Object.values(COLOR_HEX).concat('#ffffff');
  const ps = Array.from({ length: 220 }, () => ({
    x: innerWidth / 2 + rand(-60, 60), y: innerHeight * 0.45, vx: rand(-9, 9), vy: rand(-17, -6),
    w: rand(6, 12), h: rand(8, 16), r: rand(0, 6), vr: rand(-0.3, 0.3), c: cols[Math.floor(Math.random() * cols.length)],
  }));
  const t0 = performance.now();
  (function frame(t) {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of ps) {
      p.vy += 0.35; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2 * Math.abs(Math.cos(p.r * 2)), p.w, p.h * Math.abs(Math.cos(p.r * 2)) + 1); ctx.restore();
    }
    if (t - t0 < 4200) requestAnimationFrame(frame); else ctx.clearRect(0, 0, innerWidth, innerHeight);
  })(t0);
}

/* ================= Background cards ================= */
function decorateBackground() {
  const bg = $('#bgcards');
  if (bg.childElementCount) return;
  const picks = ['r7', 'bR', 'W4', 'g2', 'yS', 'W', 'b9', 'rD', 'g5', 'y0'];
  picks.forEach((c, i) => {
    const el = makeCard(c, i % 4 === 3);
    el.style.left = `${(i * 37 + 5) % 95}%`;
    el.style.top = `${(i * 53 + 8) % 90}%`;
    el.style.setProperty('--rot', `${rand(-30, 30)}deg`);
    el.style.animationDelay = `${-i * 2.3}s`;
    bg.append(el);
  });
}

/* ================= Screens ================= */
let screen = null;
let S = null; // game screen state
const seenInLobby = new Set();

function render() {
  reportToPortal();
  if (!room) { renderHome(); syncChat(); return applyVoiceUI(); }
  if (room.status === 'lobby' || !room.game) renderLobby();
  else renderGame();
  quickChores();
  syncChat();
  applyVoiceUI();
}

// Quick play rooms: one online player (the first to join) deals when full and closes decided votes;
// everyone sees the offline / vote bar.
let choreBusy = false;
function quickChores() {
  const bar = $('#kickbar');
  if (!room?.public || backend?.kind !== 'online') { bar.hidden = true; return; }
  const ps = playerList(room);
  const lead = ps.find((p) => isOnline(p.id))?.id;
  if (lead === me && !choreBusy) {
    const full = room.status === 'lobby' && ps.length >= roomCap(room, G.MAX_PLAYERS);
    const copy = room.kick && structuredClone(room);
    const changes = copy && (settleKick(copy, onlineIds(room)) || !copy.kick);
    if (full || changes) { choreBusy = true; (full ? actions.autoStart() : actions.settleKick()).finally(() => (choreBusy = false)); }
  }
  const k = room.kick;
  const nameOf = (id) => esc(room.players[id]?.name || 'Player');
  if (k) {
    const voters = ps.filter((p) => p.id !== k.target && isOnline(p.id));
    const yes = voters.filter((p) => k.yes?.[p.id]).length;
    bar.innerHTML = k.target === me ? `Others are voting on you…`
      : k.yes?.[me] ? `Kick ${nameOf(k.target)}? ${yes} / ${voters.length} said yes<span class="dots"></span>`
      : `Kick ${nameOf(k.target)} (offline)? <button class="kb yes" data-kv="1">Yes</button><button class="kb no" data-kv="0">No</button>`;
  } else {
    const away = ps.find((p) => p.id !== me && !isOnline(p.id));
    bar.innerHTML = away ? `${nameOf(away.id)} is offline <button class="kb" data-kick-vote="${away.id}">Vote to kick</button>` : '';
  }
  bar.hidden = !bar.innerHTML;
  bar.querySelectorAll('[data-kv]').forEach((b) => (b.onclick = () => actions.voteKick(b.dataset.kv === '1')));
  bar.querySelectorAll('[data-kick-vote]').forEach((b) => (b.onclick = () => actions.startKick(b.dataset.kickVote)));
}

function reportToPortal() {
  const inGame = !!room?.game && room.status === 'playing' && !room.game.winner;
  const open = room?.status === 'lobby' && Object.keys(room.players).length < roomCap(room, G.MAX_PLAYERS);
  syncPortal(inGame, backend?.kind === 'online' && room ? backend.code : null, open);
}

function setScreen(name) {
  screen = name;
  document.body.classList.toggle('in-game', name === 'game');
  if (name !== 'game') { S = null; closeWinner(); }
}

function renderHome() {
  setScreen('home');
  decorateBackground();
  const tiles = 'LAST CARD'.split('');
  const cols = ['r', 'y', 'g', 'b'];
  let k = 0;
  let botN = +(localStorage.getItem('lc-bots') || 5);
  const practice = `    <div class="glass stack">
      <div class="label" style="margin:0">Practice vs bots</div>
      <div class="botpick">
        <div class="stepper"><button id="minus" aria-label="Fewer bots">−</button><span id="botn"></span><button id="plus" aria-label="More bots">+</button></div>
        <button class="btn ${CG ? '' : 'ghost'}" id="practice" style="flex:1">Play</button>
      </div>
      <div class="rules compact">${Object.entries(RULE_INFO).map(([k, [t]]) => `<label class="rule"><span class="rt"><b>${t}</b></span><input type="checkbox" data-prule="${k}" ${savedRules()[k] ? 'checked' : ''} /><span class="sw"></span></label>`).join('')}</div>
    </div>
`;
  app.innerHTML = `
  <div class="screen home">
    <div>
      <h1 class="logo" aria-label="Last Card">${tiles.map((ch, i) => (ch === ' ' ? '<span class="gap"></span>' : `<span class="lt" style="--i:${i};--tilt:${[-6, 4, -3, 5][k % 4]}deg;background:var(--${cols[k++ % 4]})">${ch}</span>`)).join('')}</h1>
      <p class="tagline">Match colors. Dump your hand. 2–${G.MAX_PLAYERS} players.</p>
    </div>
${CG ? practice : `    <div class="glass stack">
      <div><div class="label">Your name</div><input id="name" class="field" maxlength="14" placeholder="e.g. Priya" value="${esc(myName)}" autocomplete="off" /></div>
    </div>
`}    <div class="glass stack">
      <div class="label" style="margin:0">Play with anyone</div>
      <div class="sizes" role="group" aria-label="Table size">${QUICK_SIZES.map((n) => `<button class="szbtn ${n === quickSize ? 'on' : ''}" data-size="${n}" aria-pressed="${n === quickSize}">${n}<small>players</small></button>`).join('')}</div>
      <button class="btn big blue" id="quick" ${online ? '' : 'disabled'}>⚡ Quick play</button>
    </div>
    <div class="glass stack">
      <div class="label" style="margin:0">Play with friends</div>
      <button class="btn big" id="create" ${online ? '' : 'disabled'}>Create a room</button>
      <div class="or">— OR JOIN —</div>
      <div class="row">
        <input id="code" class="field code-in" maxlength="4" placeholder="CODE" value="${esc(new URLSearchParams(location.search).get('room') || '')}" autocomplete="off" />
        <button class="btn blue" id="join" ${online ? '' : 'disabled'}>Join</button>
      </div>
      ${online ? '' : '<p class="note">Online play turns on once you add your Firebase config in <b>firebase-config.js</b>. Practice works right now.</p>'}
    </div>
${CG ? '' : practice}${CG ? '' : `    <p class="tagline"><a href="https://squadplay.in" style="color:inherit;text-decoration:underline">🎮 More games on SquadPlay</a></p>
`}  </div>`;
  app.querySelectorAll('[data-prule]').forEach((cb) => (cb.onchange = () => localStorage.setItem('lc-rules', JSON.stringify({ ...savedRules(), [cb.dataset.prule]: cb.checked }))));
  const showN = () => ($('#botn').textContent = `${botN} bot${botN > 1 ? 's' : ''}`);
  showN();
  $('#minus').onclick = () => { botN = Math.max(1, botN - 1); showN(); };
  $('#plus').onclick = () => { botN = Math.min(G.MAX_PLAYERS - 1, botN + 1); showN(); };
  $('#create').onclick = createRoom;
  $('#quick').onclick = () => quickPlay(quickSize);
  app.querySelectorAll('[data-size]').forEach((b) => (b.onclick = () => { quickSize = +b.dataset.size; localStorage.setItem('lc-qsize', quickSize); renderHome(); }));
  $('#join').onclick = () => joinRoom($('#code').value);
  $('#code').onkeydown = (e) => e.key === 'Enter' && joinRoom($('#code').value);
  $('#practice').onclick = () => { localStorage.setItem('lc-bots', botN); startPractice(botN); };
}

function renderLobby() {
  const first = screen !== 'lobby';
  setScreen('lobby');
  decorateBackground();
  const ps = playerList(room);
  const isHost = room.host === me;
  const cols = ['r', 'y', 'g', 'b'];
  const chips = ps.map((p) => {
    const isNew = !seenInLobby.has(p.id);
    seenInLobby.add(p.id);
    return `<div class="pchip ${isNew ? 'pop' : ''}" data-vid="${p.id}"><span class="avwrap">${avaHTML(p.id)}<span class="vicon"></span></span><span class="nm">${esc(p.name)}${p.id === room.host ? ' 👑' : ''}${p.id === me ? ' <small style="color:var(--muted)">(you)</small>' : ''}</span>${p.wins ? `<small>🏆${p.wins}</small>` : ''}${isHost && !room.public && p.id !== me ? `<button class="x" data-kick="${p.id}" title="Remove">✕</button>` : ''}</div>`;
  }).join('');
  const empties = Math.max(0, Math.min(3, roomCap(room, G.MAX_PLAYERS) - ps.length));
  app.innerHTML = `
  <div class="screen lobby">
    <div class="glass" style="text-align:center">
      <div class="label">Room code</div>
      <div class="codecards">${backend.code.split('').map((ch, i) => `<div class="cc" style="background:var(--${cols[i % 4]});${first ? `animation-delay:${i * 0.12}s` : 'animation:none'}">${ch}</div>`).join('')}</div>
      <div class="row" style="justify-content:center;margin-top:16px"><button class="btn ghost" id="copy">🔗 Copy invite link</button></div>
    </div>
    <div class="glass">
      <div class="label">Players · ${ps.length}/${roomCap(room, G.MAX_PLAYERS)}</div>
      <div class="lgrid">${chips}${'<div class="pchip empty">waiting…</div>'.repeat(empties)}</div>
    </div>
    <div class="glass">
      <div class="label">House rules${isHost ? '' : ' · set by host'}</div>
      <div class="rules">${Object.entries(RULE_INFO).map(([k, [t, d]]) => `<label class="rule ${isHost ? '' : 'ro'}"><span class="rt"><b>${t}</b><small>${d}</small></span><input type="checkbox" data-rule="${k}" ${room.settings?.[k] !== false ? 'checked' : ''} ${isHost ? '' : 'disabled'} /><span class="sw"></span></label>`).join('')}</div>
    </div>
    ${room.public
      ? `<p class="waiting">Waiting for players: ${ps.length} / ${roomCap(room, G.MAX_PLAYERS)}<span class="dots"></span></p><p class="note">🌍 Quick play table · cards are dealt automatically when all seats are taken.</p>${CG ? '<button class="btn big" id="bots">🤖 Play bots instead</button>' : ''}`
      : isHost
      ? `<button class="btn big" id="start" ${ps.length < 2 ? 'disabled' : ''}>${ps.length < 2 ? 'Need 2+ players' : `▶ Deal cards (${ps.length} players)`}</button>`
      : '<p class="waiting">Waiting for the host to deal<span class="dots"></span></p>'}
    <button class="btn ghost" id="leave">Leave room</button>
  </div>`;
  $('#copy').onclick = async () => {
    const link = CG ? await portalInvite(backend.code) : `${location.origin}${location.pathname}?room=${backend.code}`;
    navigator.clipboard?.writeText(link).then(() => toast('Invite link copied!'), () => toast(link));
  };
  $('#bots') && ($('#bots').onclick = async () => { const n = roomCap(room, G.MAX_PLAYERS) - 1; await actions.leave(); startPractice(n); });
  $('#start') && ($('#start').onclick = actions.start);
  $('#leave').onclick = actions.leave;
  app.querySelectorAll('[data-kick]').forEach((b) => (b.onclick = () => actions.kick(b.dataset.kick)));
  app.querySelectorAll('[data-rule]').forEach((cb) => (cb.onchange = () => actions.setRule(cb.dataset.rule, cb.checked)));
}

/* ================= Festival themes ================= */
const THEMES = {
  classic: { name: 'Classic', fx: [] },
  christmas: { name: 'Christmas', fx: ['❄️', '❄️', '🎄', '⭐', '🎁'] },
  newyear: { name: 'New Year', fx: ['🎆', '✨', '🥂', '🎉'] },
  diwali: { name: 'Diwali', fx: ['🪔', '✨', '🎆', '🌼'] },
  holi: { name: 'Holi', fx: ['🎨', '💦', '🌸', '💛', '💜'] },
  halloween: { name: 'Halloween', fx: ['🎃', '👻', '🦇', '🕸️'] },
  sankranti: { name: 'Sankranti', fx: ['🪁', '🌾', '☀️', '🪁'] },
  independence: { name: 'Independence Day', fx: ['🇮🇳', '🪁', '✨'] },
};
// shortcut: lunar-calendar festival dates listed through 2028; add later years when they run out.
const MOVING = { diwali: ['2026-11-08', '2027-10-29', '2028-10-17'], holi: ['2026-03-04', '2027-03-22', '2028-03-11'] };
function festivalFor(d = new Date()) {
  for (const [id, days] of Object.entries(MOVING)) for (const s of days) { const diff = (d - new Date(s + 'T00:00')) / 864e5; if (diff > -4 && diff < 3) return id; }
  const md = (d.getMonth() + 1) * 100 + d.getDate();
  if (md >= 1213 && md <= 1226) return 'christmas';
  if (md >= 1229 || md <= 102) return 'newyear';
  if (md >= 113 && md <= 116) return 'sankranti';
  if (md >= 1025 && md <= 1031) return 'halloween';
  if (md >= 813 && md <= 815) return 'independence';
  return 'classic';
}
console.assert(festivalFor(new Date(2026, 11, 20)) === 'christmas' && festivalFor(new Date(2027, 0, 1)) === 'newyear' && festivalFor(new Date(2026, 10, 9)) === 'diwali' && festivalFor(new Date(2026, 5, 1)) === 'classic', 'festivalFor');
const themePref = () => localStorage.getItem('lc-theme') || 'auto';
function applyTheme() {
  const id = themePref() === 'auto' ? festivalFor() : themePref();
  document.body.dataset.theme = THEMES[id] ? id : 'classic';
  const box = $('#festive');
  if (!box) return;
  const fx = THEMES[document.body.dataset.theme].fx;
  const rnd = (a, b) => a + Math.random() * (b - a);
  box.innerHTML = fx.length ? Array.from({ length: 14 }, (_, i) => `<span style="left:${rnd(0, 100)}%;--fs:${rnd(14, 26)}px;--fd:${rnd(9, 16)}s;--fdl:${-rnd(0, 16)}s;--fx:${rnd(-60, 60)}px;--fr:${rnd(-200, 200)}deg">${fx[i % fx.length]}</span>`).join('') : '';
}

/* ================= Game screen ================= */
function buildGame() {
  setScreen('game');
  app.innerHTML = `
  <div class="game" id="game">
    <header class="topbar">
      <span class="chip">${backend.kind === 'online' ? '<span class="live"></span>' : ''}Room <b>${esc(backend.code)}</b></span>
      <span class="chip hide-sm" id="pcount"></span>
      <span class="chip hide-sm" id="ruleschip"></span>
      <span class="spacer"></span>
      <button class="iconbtn" id="themebtn" title="Table theme" aria-label="Change table theme">🎨</button>
      <button class="iconbtn" id="snd" title="Sound"></button>
      <button class="iconbtn" id="leave" title="Leave">⏻</button>
    </header>
    <div class="arena" id="arena">
      <div class="felt" id="felt"></div>
      <div class="festive" id="festive" aria-hidden="true"></div>
      <div class="center" id="center">
        <div class="needle hidden" id="needle"><i></i></div>
        <svg class="dirring" id="dirring" viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="46" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="3 5" opacity=".7"/>
          <path d="M50 4 l-5 -3.2 v6.4z" fill="currentColor" transform="rotate(90 50 50) translate(0 0)"/>
          <path d="M50 4 l-5 -3.2 v6.4z" fill="currentColor" transform="rotate(270 50 50)"/>
          <path d="M50 4 l-5 -3.2 v6.4z" fill="currentColor" transform="rotate(0 50 50)"/>
          <path d="M50 4 l-5 -3.2 v6.4z" fill="currentColor" transform="rotate(180 50 50)"/>
        </svg>
        <div class="deck" id="deck" role="button" aria-label="Draw a card">
          ${('<div class="card down"><div class="inner">' + BACK_HTML + '</div></div>').repeat(3)}
          <span class="tip" id="decktip">Draw</span><span class="cnt" id="deckcnt"></span>
        </div>
        <div class="discard" id="discard"><span class="colorname" id="colorname"></span></div>
        <div class="stackbadge" id="stackbadge" hidden></div>
      </div>
      <div class="status" id="status"></div>
      <div id="seats"></div>
    </div>
    <div class="dock">
      <div class="dock-row">
        <div class="me" id="me"></div>
        <div class="acts">
          <div style="position:relative">
            <button class="reactbtn" id="reactbtn" aria-label="Send a reaction">😄</button>
            <div class="tray" id="tray">${EMOJIS.map((e) => `<button data-e="${e}">${e}</button>`).join('')}</div>
          </div>
          <div class="selbar" id="selbar" hidden><button class="selplay" id="selplay">Play 1 card</button><button class="passbtn" id="selcancel" aria-label="Cancel selection">✕</button></div>
          <button class="passbtn" id="pass" hidden>Pass ➜</button>
          <button class="callbtn" id="call">LAST CARD!</button>
        </div>
      </div>
      <div class="hand" id="hand"></div>
    </div>
  </div>`;
  S = { seq: undefined, seats: new Map(), hand: new Map(), handOrder: [], pile: [], N: 0, wasMyTurn: false, winTimer: null, react: {}, reactInit: false, needle: undefined, tiltEl: null, sel: null, stackShown: 0 };
  $('#selplay').onclick = playSelection;
  $('#selcancel').onclick = clearSel;
  const tray = $('#tray');
  $('#reactbtn').onclick = (e) => { e.stopPropagation(); tray.classList.toggle('open'); };
  tray.querySelectorAll('[data-e]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); sendReaction(b.dataset.e); tray.classList.remove('open'); }));
  bindTilt($('#hand'));
  const snd = $('#snd');
  const showSnd = () => (snd.textContent = Sound.muted ? '🔇' : '🔊');
  showSnd();
  snd.onclick = () => { Sound.toggle(); showSnd(); };
  applyTheme();
  $('#themebtn').onclick = () => {
    const opts = ['auto', ...Object.keys(THEMES)];
    const next = opts[(opts.indexOf(themePref()) + 1) % opts.length];
    localStorage.setItem('lc-theme', next);
    applyTheme();
    toast(next === 'auto' ? `Theme: Auto (${THEMES[document.body.dataset.theme].name})` : `Theme: ${THEMES[next].name}`);
  };
  let leaveTap = 0;
  $('#leave').onclick = () => {
    if (backend.kind === 'local') return actions.leave();
    // Browsers block confirm() inside another site's frame, so the portal build asks for a second tap.
    if (CG && Date.now() - leaveTap > 2400) { leaveTap = Date.now(); return toast('Tap again to leave this game.'); }
    if (CG || confirm('Leave this game? Your cards go back in the deck.')) actions.leave();
  };
  $('#deck').onclick = () => { if ($('#deck').classList.contains('can')) actions.draw(); };
  $('#call').onclick = actions.call;
  $('#pass').onclick = actions.pass;
}

function renderGame() {
  const g = room.game;
  const seq = g.fx?.seq || 0;
  if (screen !== 'game' || !S || (S.seq !== undefined && seq < S.seq)) buildGame();
  let ev = [];
  if (S.seq === undefined) ev = seq === 1 ? g.fx.ev : []; // fresh game → deal animation
  else if (seq !== S.seq) ev = g.fx?.ev || [];
  S.seq = seq;
  updateGame(g, ev);
}

const deckRect = () => $('#deck .card:last-of-type')?.getBoundingClientRect() || $('#deck').getBoundingClientRect();
const seatRect = (id) => (id === me ? $('#me .ava') : S.seats.get(id)?.querySelector('.av'))?.getBoundingClientRect() || deckRect();

function updateGame(g, ev) {
  const myTurn = G.current(g) === me && !g.winner;
  const gameEl = $('#game');
  gameEl.style.setProperty('--cur', `var(--${g.color})`);
  $('#pcount').textContent = `${g.order.length} players`;

  updateSeats(g, ev);
  layoutTable();
  const srcRects = updateHand(g, ev, myTurn);
  updatePile(g, ev, srcRects);
  $('#ruleschip').textContent = [g.rules.stack && '⚡ Stacking', g.rules.multi && '🃏 Doubles'].filter(Boolean).join(' · ') || 'Classic rules';
  $('#decktip').textContent = g.stack > 0 && myTurn ? `Take +${g.stack}` : 'Draw';
  $('#deck').classList.toggle('danger', g.stack > 0 && myTurn);
  const badge = $('#stackbadge');
  if (g.stack > 0) {
    badge.hidden = false;
    if (S.stackShown !== g.stack) { badge.textContent = `+${g.stack}`; badge.classList.remove('bump'); void badge.offsetWidth; badge.classList.add('bump'); }
  } else badge.hidden = true;
  S.stackShown = g.stack;

  // center
  const deck = $('#deck');
  deck.classList.toggle('can', myTurn && g.pending !== me);
  $('#deckcnt').textContent = `${g.draw.length} left`;
  $('#colorname').textContent = G.COLOR_NAMES[g.color];
  const ring = $('#dirring');
  // playbackRate reverses from the current angle; flipping animation-direction made the ring jump.
  const spin = ring.getAnimations().find((a) => a.animationName === 'spin');
  if (spin) spin.playbackRate = g.dir === 1 ? 1 : -1;

  // status
  const st = $('#status');
  const cur = G.current(g);
  if (g.winner) st.innerHTML = `🎉 ${esc(nameOf(g.winner))} wins!`;
  else if (myTurn && g.stack > 0) st.innerHTML = `<span class="yt hotyt">+${g.stack} INCOMING!</span><span class="sub">Stack a ${G.valueOf(G.top(g)) === 'D' ? '+2 or +4' : '+4'} — or tap the deck to take ${g.stack}</span>`;
  else if (myTurn) st.innerHTML = `<span class="yt">YOUR TURN</span><span class="sub">${g.pending === me ? 'Play the card you drew — or pass' : S.sel ? 'Tap matching numbers to add them · last one lands on top' : 'Play a glowing card, or tap the deck'}</span>`;
  else st.innerHTML = `<span class="who">${avaHTML(cur)}${esc(nameOf(cur))}'s turn</span><span class="sub">${g.stack > 0 ? `${esc(nameOf(cur))} must stack or take +${g.stack}` : g.order.includes(me) ? turnsAway(g) : 'Spectating'}</span>`;

  // me + actions
  const hand = g.hands[me] || [];
  const meEl = $('#me');
  meEl.className = 'me' + (myTurn ? ' turn' : '');
  meEl.dataset.vid = me;
  meEl.innerHTML = g.order.includes(me) ? `<span class="avwrap">${avaHTML(me)}<span class="vicon"></span></span><div><div class="nm">${esc(myName)}</div><div class="c">${hand.length} card${hand.length === 1 ? '' : 's'}${room.players[me]?.wins ? ` · 🏆${room.players[me].wins}` : ''}</div></div>` : '<div class="c">Spectating</div>';
  const call = $('#call');
  const canCall = hand.length > 0 && hand.length <= 2 && !g.called[me] && !g.winner && g.order.includes(me);
  call.disabled = !canCall;
  call.classList.toggle('hot', canCall);
  $('#pass').hidden = g.pending !== me;

  updateNeedle(g);
  handleReactions();

  // effects
  playEffects(g, ev);
  if (myTurn && !S.wasMyTurn && !ev.some((e) => e.t === 'start')) Sound.turn();
  S.wasMyTurn = myTurn;

  if (g.winner) showWinner(ev.some((e) => e.t === 'win') ? 900 : 0);
  else closeWinner();
}

function turnsAway(g) {
  const n = g.order.length, myIdx = g.order.indexOf(me);
  const k = ((((myIdx - g.turn) * g.dir) % n) + n) % n;
  return k === 1 ? "You're next!" : `You're up in ${k} turns`;
}

/* ---- seats ---- */
function updateSeats(g) {
  const order = g.order, N = order.length, myIdx = order.indexOf(me);
  const spectator = myIdx < 0;
  const others = [];
  for (let k = spectator ? 0 : 1; k < N; k++) others.push({ id: order[((spectator ? 0 : myIdx) + k) % N], slot: k });
  S.N = N;
  const keep = new Set(others.map((o) => o.id));
  for (const [id, el] of S.seats) if (!keep.has(id)) { el.classList.add('gone'); setTimeout(() => el.remove(), 400); S.seats.delete(id); }
  const cur = G.current(g);
  for (const { id, slot } of others) {
    let el = S.seats.get(id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'seat pop';
      el.dataset.vid = id;
      el.innerHTML = `<div class="av"><span class="ava-wrap"></span><span class="cntb"></span><span class="vicon"></span></div><div class="nm"></div><div class="fan"></div><span class="bubble"></span><span class="skipmark">${SKIP_ICON}</span><button class="catchbtn">CATCH!</button><button class="kick" title="Remove offline player">✕</button>`;
      el.querySelector('.catchbtn').onclick = () => actions.catch(id);
      el.querySelector('.kick').onclick = () => actions.kick(id);
      $('#seats').append(el);
      S.seats.set(id, el);
      el.querySelector('.ava-wrap').outerHTML = avaHTML(id);
    }
    el.dataset.slot = slot;
    const n = g.hands[id].length;
    const cntb = el.querySelector('.cntb');
    if (cntb.textContent !== String(n)) {
      if (cntb.textContent) { cntb.classList.remove('bump'); void cntb.offsetWidth; cntb.classList.add('bump'); }
      cntb.textContent = n;
      const m = Math.min(n, 8);
      el.querySelector('.fan').innerHTML = Array.from({ length: m }, (_, i) => `<i style="--fr:${(i - (m - 1) / 2) * 11}deg"></i>`).join('');
    }
    const p = room.players[id];
    el.querySelector('.nm').innerHTML = `${id === room.host ? '👑 ' : ''}${esc(nameOf(id))}${p?.bot ? ' 🤖' : ''}${p?.wins ? ` <span class="wins">🏆${p.wins}</span>` : ''}`;
    el.classList.toggle('turn', id === cur && !g.winner);
    el.classList.toggle('one', n === 1);
    el.classList.toggle('unsafe', !!g.unsafe[id] && g.order.includes(me) && !g.winner);
    el.classList.toggle('offline', !isOnline(id));
    el.querySelector('.kick').classList.toggle('on', room.host === me);
  }
}

function layoutTable() {
  const arena = $('#arena');
  if (!arena) return;
  const w = arena.clientWidth, h = arena.clientHeight;
  const small = w < 640;
  const padX = small ? 40 : 64, padY = small ? 44 : h < 300 ? 34 : 56;
  const rx = Math.max(80, w / 2 - padX), ry = Math.max(h < 240 ? 50 : 80, h / 2 - padY);
  const cx = w / 2, cy = h / 2;
  Object.assign($('#felt').style, { left: cx - rx + 'px', top: cy - ry + 'px', width: rx * 2 + 'px', height: ry * 2 + 'px' });
  const tiny = h < 200; // small phone held sideways: move the cards clear of the top player's name
  $('#center').style.top = (tiny ? cy + 7 : cy - ry * 0.08) + 'px';
  $('#status').style.top = cy + ry * (tiny ? 0.68 : 0.5) + 'px';
  const N = S.N || 1;
  for (const el of S.seats.values()) {
    const k = +el.dataset.slot;
    const th = ((90 + (k * 360) / N) * Math.PI) / 180;
    el.style.left = cx + rx * Math.cos(th) + 'px';
    el.style.top = cy + ry * Math.sin(th) + 'px';
  }
}

/* ---- hand ---- */
const ORDER_COL = { r: 0, y: 1, g: 2, b: 3 };
const ORDER_VAL = (v) => (/^\d$/.test(v) ? +v : { S: 10, R: 11, D: 12, W: 13, W4: 14 }[v]);
function handItems(hand) {
  const items = hand.map((c, i) => ({ c, i }));
  items.sort((a, b) => {
    const ca = G.isWild(a.c) ? 9 : ORDER_COL[G.colorOf(a.c)], cb = G.isWild(b.c) ? 9 : ORDER_COL[G.colorOf(b.c)];
    return ca - cb || ORDER_VAL(G.valueOf(a.c)) - ORDER_VAL(G.valueOf(b.c));
  });
  const occ = {};
  for (const it of items) { const n = (occ[it.c] = (occ[it.c] ?? -1) + 1); it.key = `${it.c}#${n}`; }
  return items;
}

function updateHand(g, ev, myTurn) {
  const hand = g.hands[me] || [];
  const items = handItems(hand);
  const keys = new Set(items.map((x) => x.key));
  const playEv = ev.find((e) => e.t === 'play' && e.by === me);
  const srcs = [];
  for (const [k, el] of S.hand) {
    if (keys.has(k)) continue;
    if (playEv) srcs.push({ card: el.dataset.card, rect: el.getBoundingClientRect() });
    el.remove();
    S.hand.delete(k);
  }
  const handEl = $('#hand');
  const added = [];
  for (const it of items) {
    let el = S.hand.get(it.key);
    if (!el) {
      el = makeCard(it.c);
      el.onclick = () => onCardClick(el);
      handEl.append(el);
      S.hand.set(it.key, el);
      added.push(el);
    }
    el.dataset.i = it.i;
    el.dataset.key = it.key;
  }
  S.handOrder = items.map((x) => x.key);
  handEl.classList.toggle('myturn', myTurn);
  const playable = (it) => myTurn && G.canPlay(g, it.c) && (g.pending !== me || it.i === hand.length - 1);
  for (const it of items) S.hand.get(it.key).classList.toggle('playable', playable(it));
  if (S.sel && (!myTurn || g.pending === me || S.sel.some((k) => !S.hand.has(k)))) S.sel = null;
  refreshSel();
  layoutHand();

  const isStart = ev.some((e) => e.t === 'start');
  const drew = ev.some((e) => e.t === 'draw' && e.to === me);
  if (isStart || drew) {
    const from = deckRect();
    added.forEach((el, j) => {
      const delay = isStart ? 250 + j * 140 : j * 130;
      flyFrom(el, from, { flip: true, delay, dur: 520, spin: rand(-40, 40) });
      setTimeout(() => Sound.draw(), delay);
    });
  }
  return srcs;
}

function layoutHand() {
  const box = $('#hand');
  if (!box) return;
  const W = box.clientWidth;
  const cw = parseFloat(getComputedStyle(box).getPropertyValue('--cw')) || 80;
  const n = S.handOrder.length;
  const mid = (n - 1) / 2;
  const gap = n > 1 ? Math.min(cw * 0.72, (W - cw - 12) / (n - 1)) : 0;
  const ang = n > 1 ? Math.min(5, 44 / n) : 0;
  const R = ang ? gap / Math.sin((ang * Math.PI) / 180) : 0;
  S.handOrder.forEach((key, i) => {
    const el = S.hand.get(key);
    const off = i - mid;
    const th = (off * ang * Math.PI) / 180;
    el.style.setProperty('--hx', `${W / 2 - cw / 2 + off * gap}px`);
    el.style.setProperty('--hy', `${R * (1 - Math.cos(th))}px`);
    el.style.setProperty('--hr', `${off * ang}deg`);
    el.style.zIndex = i + 1;
  });
}

function onCardClick(el) {
  const g = room?.game;
  if (!g) return;
  const key = el.dataset.key;
  if (S.sel) {
    const firstCard = S.hand.get(S.sel[0])?.dataset.card;
    if (key === S.sel[0]) return playSelection(); // tap the first card again to play
    if (S.sel.includes(key)) { S.sel = S.sel.filter((k) => k !== key); refreshSel(); return; }
    if (G.canCombine(g, firstCard, el.dataset.card)) { S.sel.push(key); refreshSel(); Sound.draw(); return; }
    clearSel(); // tapped something else: start over with that card
  }
  if (!el.classList.contains('playable')) {
    el.classList.remove('nope'); void el.offsetWidth; el.classList.add('nope');
    if (G.current(g) === me) {
      Sound.error();
      toast(g.stack > 0 ? `Stack a +2/+4 — or tap the deck to take ${g.stack}.` : g.pending === me ? 'You can only play the card you drew.' : "That card doesn't match.");
    }
    return;
  }
  const mates = [...S.hand.entries()].some(([k, e]) => k !== key && G.canCombine(g, el.dataset.card, e.dataset.card));
  if (mates && g.pending !== me) { S.sel = [key]; refreshSel(); updateStatusHint(); Sound.draw(); return; }
  playNow([el]);
}
function playNow(els) {
  const cards = els.map((e) => e.dataset.card);
  const idxs = els.map((e) => +e.dataset.i);
  els.forEach((e) => e.classList.add('picked'));
  const unpick = () => els.forEach((e) => e.classList.remove('picked'));
  if (G.isWild(cards[cards.length - 1])) pickColor().then((c) => (c ? actions.play(cards, idxs, c).then(unpick) : unpick()));
  else actions.play(cards, idxs).then(unpick);
}
function playSelection() {
  if (!S?.sel) return;
  const els = S.sel.map((k) => S.hand.get(k)).filter(Boolean);
  S.sel = null;
  refreshSel();
  playNow(els);
}
function clearSel() {
  if (!S) return;
  S.sel = null;
  refreshSel();
  updateStatusHint();
}
function updateStatusHint() {
  const sub = $('#status .sub');
  const g = room?.game;
  if (sub && g && G.current(g) === me && !g.stack && g.pending !== me) sub.textContent = S.sel ? 'Tap matching numbers to add them · last one lands on top' : 'Play a glowing card, or tap the deck';
}
function refreshSel() {
  const g = room?.game;
  if (!S || !g) return;
  const firstCard = S.sel ? S.hand.get(S.sel[0])?.dataset.card : null;
  for (const [k, e] of S.hand) {
    const idx = S.sel ? S.sel.indexOf(k) : -1;
    e.classList.toggle('selected', idx >= 0);
    if (idx >= 0) e.dataset.order = idx + 1; else delete e.dataset.order;
    e.classList.toggle('addable', !!S.sel && idx < 0 && G.canCombine(g, firstCard, e.dataset.card));
  }
  $('#hand').classList.toggle('selecting', !!S.sel);
  $('#selbar').hidden = !S.sel;
  if (S.sel) $('#selplay').textContent = S.sel.length > 1 ? `Play ${S.sel.length} cards` : 'Play 1 card';
}

/* ---- discard pile ---- */
function updatePile(g, ev, srcs = []) {
  const pileEl = $('#discard');
  const top = G.top(g);
  const playEv = ev.find((e) => e.t === 'play');
  const isStart = ev.some((e) => e.t === 'start');
  if (isStart) { S.pile.forEach((el) => el.remove()); S.pile = []; }
  const last = S.pile[S.pile.length - 1];
  if (!last || isStart) addPileCard(top, g, isStart ? { from: deckRect(), flip: true, delay: 250 + 7 * 140 } : null);
  else if (playEv) {
    const cards = playEv.cards || [playEv.card];
    cards.forEach((c, k) => {
      const j = srcs.findIndex((x) => x.card === c);
      const src = j >= 0 ? srcs.splice(j, 1)[0].rect : null;
      addPileCard(c, g, { from: src || seatRect(playEv.by), flip: !src, delay: k * 150 });
    });
  } else if (last.dataset.card !== top) addPileCard(top, g, null);
  // color highlight for wilds
  const t = S.pile[S.pile.length - 1];
  if (t && G.isWild(t.dataset.card)) { t.classList.add('wildset'); t.style.setProperty('--wc', COLOR_HEX[g.color]); }
  pileEl.append($('#colorname'));
}
function addPileCard(c, g, o) {
  const el = makeCard(c);
  const rot = rand(-22, 22);
  el.style.transform = `translate(-50%, -50%) translate(${rand(-7, 7)}px, ${rand(-7, 7)}px) rotate(${rot}deg)`;
  $('#discard').append(el);
  S.pile.push(el);
  while (S.pile.length > 7) S.pile.shift().remove();
  if (o) {
    flyFrom(el, o.from, { flip: o.flip, delay: o.delay || 0, dur: 520, spin: rand(-160, 160) });
    setTimeout(() => landed(g), (o.delay || 0) + 470);
  }
}
function landed(g) {
  const d = $('#discard');
  if (!d) return;
  const r = d.getBoundingClientRect();
  const rp = document.createElement('div');
  rp.className = 'ripple';
  rp.style.cssText = `left:${r.left + r.width / 2}px;top:${r.top + r.height / 2}px;width:${r.width}px;height:${r.height}px;--bc:${COLOR_HEX[room?.game?.color || g.color]}`;
  $('#fxl').append(rp);
  setTimeout(() => rp.remove(), 700);
  const f = $('#felt');
  f.classList.remove('flash'); void f.offsetWidth; f.classList.add('flash');
}
function shake() {
  const gm = $('#game');
  if (!gm) return;
  gm.classList.remove('shake'); void gm.offsetWidth; gm.classList.add('shake');
}

/* ---- effects ---- */
function playEffects(g, ev) {
  if (!ev.length) return;
  const isStart = ev.some((e) => e.t === 'start');
  if (isStart) {
    // deal card backs to every seat
    const from = deckRect();
    let j = 0;
    for (let round = 0; round < 3; round++) for (const id of S.seats.keys()) flyTemp(from, seatRect(id), { delay: 120 + j++ * 45, dur: 500 });
    setTimeout(() => burst('DEAL!', null), 100);
    return;
  }
  for (const e of ev) {
    if (e.t === 'play') {
      Sound.play();
      if (G.isWild(e.card) && e.card === 'W') { burst(G.COLOR_NAMES[e.color].toUpperCase() + '!', COLOR_HEX[e.color]); Sound.wild(); }
    } else if (e.t === 'skip') {
      Sound.action();
      burst('SKIP!', COLOR_HEX[g.color]);
      hitSeat(e.victim, 'skipped');
    } else if (e.t === 'reverse') {
      Sound.action();
      burst('REVERSE!', COLOR_HEX[g.color]);
      const ring = $('#dirring');
      ring.animate([{ scale: 1 }, { scale: 1.25, offset: 0.4 }, { scale: 1 }], { duration: 700, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
    } else if (e.t === 'stack') {
      Sound.action();
      if (e.n === 4) Sound.wild();
      burst(e.total > e.n ? `STACK +${e.total}!` : `+${e.total}!`, COLOR_HEX[g.color]);
      hitSeat(e.next, 'hit');
      bubble(e.next, e.next === me ? '' : `+${e.total}?!`);
      if (e.next === me || e.total >= 8) shake();
      botReact(e.next, ['😱', '😡', '🥶']);
    } else if (e.t === 'multi') {
      Sound.wild();
      setTimeout(() => burst({ 2: 'DOUBLE!', 3: 'TRIPLE!', 4: 'QUAD!' }[e.n] || `${e.n}× COMBO!`, COLOR_HEX[g.color]), 250);
    } else if (e.t === 'plus') {
      Sound.action();
      if (e.n === 4) Sound.wild();
      burst(e.took ? `${e.victim === me ? 'YOU TAKE' : 'TAKES'} +${e.n}` : `+${e.n}!`, COLOR_HEX[g.color]);
      hitSeat(e.victim, 'hit');
      if (e.n === 4 || e.victim === me) shake();
      botReact(e.victim, ['😡', '😱', '💀', '🥶']);
    } else if (e.t === 'draw' && e.to !== me) {
      const to = seatRect(e.to), from = deckRect();
      for (let j = 0; j < e.n; j++) { flyTemp(from, to, { delay: 150 + j * 120 }); setTimeout(() => Sound.draw(), 150 + j * 120); }
    } else if (e.t === 'call') {
      Sound.call();
      bubble(e.by, 'LAST CARD!');
      if (e.by === me) burst('LAST CARD!', '#ff3b4f');
    } else if (e.t === 'catch') {
      Sound.action();
      burst('CAUGHT!', '#ff3b4f');
      bubble(e.target, 'Oops! +2');
      hitSeat(e.target, 'hit');
      if (e.target === me) shake();
      botReact(e.by, ['😂', '😎']);
    } else if (e.t === 'leave') {
      toast(`${nameOf(e.id) === 'Someone' ? 'A player' : nameOf(e.id)} left the game`);
    } else if (e.t === 'win') {
      setTimeout(() => { Sound.win(); confetti(); }, 500);
      botReact(e.by, ['😎', '🔥', '👏']);
    }
  }
}
function hitSeat(id, cls) {
  const el = S.seats.get(id);
  if (!el) { if (id === me) $('#hand').animate([{ translate: '0 0' }, { translate: '0 14px' }, { translate: '0 0' }], { duration: 400 }); return; }
  el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), 1300);
}
function bubble(id, text, ms = 1800, chat = false) {
  const el = S?.seats.get(id)?.querySelector('.bubble');
  if (!el || !text) return;
  el.textContent = text;
  el.classList.toggle('chatty', chat);
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), ms);
}

/* ---- voice chat ---- */
let voice = null;
let vstate = null;
const voiceFailToasted = new Set();
let lastVoiceErr = null;
let reportTimer = null;
// Saves a small voice health report to /uno-voice/{code}/diag/{me} so problems
// from real games can be looked at later in the Firebase console.
function reportVoice(now = false) {
  if (!fb || !backend || backend.kind !== 'online') return;
  if (reportTimer && !now) return; // at most one report every 2.5s
  clearTimeout(reportTimer);
  reportTimer = setTimeout(() => {
    reportTimer = null;
    if (!backend || backend.kind !== 'online') return;
    const s = vstate || {};
    const peers = {};
    for (const [id, d] of Object.entries(s.diag || {})) peers[id] = { ...d, name: nameOf(id) };
    fb.set(fb.ref(fb.db, `uno-voice/${backend.code}/diag/${me}`), {
      name: myName, t: Date.now(), joined: !!s.joined, muted: !!s.muted, err: lastVoiceErr, mode: s.mode || 'p2p', pc: s.pc || null,
      inApp: isInAppBrowser(), ua: navigator.userAgent.slice(0, 180), online: navigator.onLine,
      conn: navigator.connection?.effectiveType || null, peers,
    }).catch(() => {});
  }, now ? 0 : 2500);
}
const isInAppBrowser = () => {
  const ua = navigator.userAgent || '';
  return /FBAN|FBAV|FB_IAB|Instagram|Line\/|WhatsApp|Telegram|Snapchat|MicroMessenger|; wv\)/i.test(ua) || (/iPhone|iPad|iPod/.test(ua) && !/Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua));
};
const VOICE_HELP = {
  inapp: ['Open the game in Chrome or Safari', "You opened this link inside an app (like WhatsApp, Instagram or Telegram). Those apps don't let websites use the microphone.", ['Tap the <b>⋮</b> or <b>⋯</b> menu at the top and choose <b>Open in browser</b> / <b>Open in Chrome</b> / <b>Open in Safari</b>.', 'Or tap <b>Copy link</b> below and paste it into Chrome or Safari.', 'The link opens the same room (if the game already started, you\u2019ll join the next round).'], true],
  blocked: ['Microphone is blocked', 'Your browser is set to block the microphone for this game. Allow it, then tap Try again:', ['<b>Android (Chrome):</b> tap the icon left of the web address → <b>Permissions</b> → <b>Microphone</b> → Allow.', '<b>iPhone (Safari):</b> tap <b>aA</b> in the address bar → <b>Website Settings</b> → <b>Microphone</b> → Allow.', '<b>iPhone (Chrome):</b> open iPhone <b>Settings → Chrome</b> → turn on <b>Microphone</b>.', '<b>Laptop:</b> click the icon left of the web address → <b>Microphone</b> → Allow.', 'If it still fails, reload the page and try again.'], false],
  busy: ['Microphone is busy', 'Another app is using your microphone.', ['End any phone, WhatsApp, Zoom or Meet call.', 'Close other tabs or apps that record audio.', 'Then tap Try again.'], false],
  nomic: ['No microphone found', "This device didn't report a microphone.", ['Plug in a headset or check that your mic is turned on.', 'Then tap Try again.'], false],
  unsupported: ["This browser can't do voice chat", 'Voice chat needs an up-to-date browser.', ['Use the latest <b>Chrome</b> (Android, laptop) or <b>Safari</b> (iPhone).', 'If you opened the link inside an app, open it in your browser instead.'], true],
};
function showVoiceHelp(code) {
  const [title, intro, steps, showCopy] = VOICE_HELP[code];
  document.querySelector('.voicehelp')?.remove();
  const m = document.createElement('div');
  m.className = 'modal voicehelp';
  m.innerHTML = `<div class="glass helpbox"><div class="helpicon">🎙️</div><h3>${title}</h3><p>${intro}</p><ol>${steps.map((x) => `<li>${x}</li>`).join('')}</ol>
    <div class="stack">${code === 'inapp' || code === 'unsupported' ? '' : '<button class="btn" data-a="retry">Try again</button>'}${showCopy ? '<button class="btn blue" data-a="copy">🔗 Copy link</button>' : ''}<button class="btn ghost" data-a="close">Close</button></div></div>`;
  m.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (e.target === m || a === 'close') m.remove();
    if (a === 'copy') navigator.clipboard?.writeText(location.href).then(() => toast('Link copied — paste it into Chrome or Safari'), () => toast(location.href));
    if (a === 'retry') { m.remove(); joinVoice(); }
  };
  document.body.append(m);
}
let joinedAt = 0;
async function joinVoice() {
  if (!voice) return;
  // Try the mic first: some in-app browsers (e.g. WhatsApp on Android) do allow it.
  if (await voice.join()) { joinedAt = Date.now(); toast("🎙️ You're live — everyone in voice can hear you"); }
}
function startVoice(code) {
  stopVoice();
  if (!fb || CG) return; // no voice between strangers on the portal
  voice = createVoice({
    me,
    transport: firebaseVoiceTransport(fb, code),
    onChange: (s) => { const was = vstate; vstate = s; applyVoiceUI(); voiceSounds(was, s); reportVoice(); },
    onError: (msg, code) => {
      lastVoiceErr = `${code || ''}: ${msg}`.slice(0, 120);
      reportVoice(true);
      if (isInAppBrowser() && ['blocked', 'unsupported', 'nomic'].includes(code)) return showVoiceHelp('inapp');
      VOICE_HELP[code] ? showVoiceHelp(code) : toast(msg);
    },
    onPeerFail: (id) => {
      if (voiceFailToasted.has(id)) return;
      voiceFailToasted.add(id);
      toast(`🎙️ Voice can't reach ${nameOf(id)} — their network may be blocking it.`);
    },
  });
  voice.watch();
}
function stopVoice() {
  if (voice) { voice.destroy(); voice = null; }
  vstate = null;
  applyVoiceUI();
}
function voiceSounds(was, s) {
  if (!was || !s.joined) return;
  const before = Object.keys(was.members || {}).length, after = Object.keys(s.members || {}).length;
  if (after > before) Sound.chat();
}
function applyVoiceUI() {
  const bar = $('#voicebar');
  const can = !!(voice && room && backend?.kind === 'online');
  bar.hidden = !can;
  const s = vstate || { joined: false, muted: false, members: {}, speaking: new Set() };
  const count = Object.keys(s.members || {}).length;
  $('#vjoin').hidden = s.joined;
  $('#vjoin').classList.toggle('busy', !!s.joining);
  $('#vmute').hidden = !s.joined;
  $('#vleave').hidden = !s.joined;
  $('#vmute').textContent = s.muted ? '🔇' : '🎙️';
  $('#vmute').classList.toggle('off', !!s.muted);
  $('#vmute').classList.toggle('live', !s.muted);
  $('#vmute').classList.toggle('talking', !s.muted && !!s.speaking?.has(me));
  $('#mutedbanner').hidden = !(can && s.joined && s.muted);
  $('#vmute').setAttribute('aria-label', s.muted ? 'Unmute microphone' : 'Mute microphone');
  const vc = $('#vcount');
  vc.hidden = !count;
  vc.textContent = count;
  $('#vjoin').title = count ? `${count} in voice — tap to join` : 'Join voice chat';
  document.querySelectorAll('[data-vid]').forEach((el) => {
    const id = el.dataset.vid, m = s.members?.[id];
    el.classList.toggle('invoice', !!m);
    el.classList.toggle('vmuted', !!m?.muted);
    el.classList.toggle('speaking', !!m && s.speaking?.has(id));
    // Connection health (only meaningful once I'm in voice myself).
    const cs = s.joined && m && id !== me ? (s.conn?.[id] || 'connecting') : null;
    el.classList.toggle('vfail', cs === 'failed');
    el.classList.toggle('vwait', !!cs && cs !== 'connected' && cs !== 'failed');
    el.title = cs === 'failed' ? "Voice couldn't connect to this player" : cs && cs !== 'connected' ? 'Voice connecting…' : '';
  });
}
(function initVoiceButtons() {
  $('#vjoin').onclick = joinVoice;
  $('#vmute').onclick = () => {
    if (!vstate?.muted && Date.now() - joinedAt < 1500) return; // ignore the double-tap right after joining
    voice?.setMuted(!vstate?.muted);
    toast(vstate?.muted ? "🎙️ You're live again" : '🔇 Muted — others can\'t hear you');
  };
  $('#mutedbanner').onclick = () => { voice?.setMuted(false); toast("🎙️ You're live again"); };
  $('#vleave').onclick = () => { voice?.leave(); toast('Left voice chat'); };
})();

/* ---- chat ---- */
const QUICK = ['gg 🤝', 'nice one!', 'noooo 😭', 'hurry up 😴', 'sorry 😅', 'rematch?', 'watch this 😏', 'lol'];
const BOT_LINES = ['haha', 'gg', '😂', 'you wish', 'watch this', 'nooo', 'lol', 'bring it on 😤', 'not today!', 'ok ok 😅'];
const Chat = { off: false, open: false, seen: new Set(), code: null, unread: 0, last: 0 };
// Portal chat between strangers is limited to the ready-made phrases.
const chatMsgs = () => Object.entries(room?.chat || {}).map(([k, m]) => ({ k, ...m })).filter((m) => m && m.text && (!CG || backend?.kind !== 'online' || QUICK.includes(m.text))).sort((a, b) => a.t - b.t || (a.k < b.k ? -1 : 1));

function syncChat() {
  const inRoom = !!(room && backend) && !Chat.off;
  $('#chatbtn').hidden = !inRoom;
  document.body.classList.toggle('chat-open', inRoom && Chat.open);
  if (!inRoom) { Chat.code = null; Chat.open = false; return; }
  const msgs = chatMsgs();
  if (Chat.code !== backend.code) {
    // Entering a room: existing history counts as read.
    Chat.code = backend.code;
    Chat.seen = new Set(msgs.map((m) => m.k));
    Chat.unread = 0;
    renderChatList(msgs);
  } else {
    const fresh = msgs.filter((m) => !Chat.seen.has(m.k));
    if (fresh.length) {
      fresh.forEach((m) => Chat.seen.add(m.k));
      renderChatList(msgs);
      const others = fresh.filter((m) => m.by !== me);
      if (others.length) {
        if (!Chat.open) Chat.unread += others.length;
        Sound.chat();
        others.forEach((m) => bubble(m.by, m.text.length > 38 ? m.text.slice(0, 36) + '…' : m.text, 3600, true));
      }
    }
  }
  const u = $('#unread');
  u.hidden = !Chat.unread;
  u.textContent = Chat.unread > 9 ? '9+' : Chat.unread;
}

function renderChatList(msgs) {
  const list = $('#chatlist');
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  list.innerHTML = msgs.length
    ? msgs.slice(-60).map((m) => {
      const mine = m.by === me;
      const color = room.players[m.by] ? avColor(m.by) : '#777';
      return `<div class="msg ${mine ? 'mine' : ''}">${mine ? '' : `<span class="ava" style="--ac:${color};background:${color}">${esc((m.name || '?')[0].toUpperCase())}</span>`}<div class="mb">${mine ? '' : `<b style="color:${color}">${esc(m.name)}</b>`}<span>${esc(m.text)}</span></div></div>`;
    }).join('')
    : '<p class="chatempty">No messages yet. Say hi 👋</p>';
  if (atBottom || msgs[msgs.length - 1]?.by === me) list.scrollTop = list.scrollHeight;
}

async function sendChat(text) {
  text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!text || !room || !backend) return;
  if (Date.now() - Chat.last < 600) return toast('Slow down a little 🙂');
  Chat.last = Date.now();
  const msg = { by: me, name: myName, text, t: Date.now() };
  if (backend.kind === 'online') {
    try {
      const chatRef = fb.ref(fb.db, `${ROOT}/${backend.code}/chat`);
      await fb.push(chatRef, msg);
      // Keep only the latest ~50 messages in the room.
      const keys = Object.keys(room.chat || {}).sort((a, b) => (room.chat[a].t || 0) - (room.chat[b].t || 0));
      if (keys.length > 60) {
        const upd = {};
        keys.slice(0, keys.length - 50).forEach((k) => (upd[k] = null));
        fb.update(chatRef, upd).catch(() => {});
      }
    } catch { toast('Message not sent — check your connection.'); }
  } else {
    room.chat['m' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)] = msg;
    syncChat();
    botChatReply();
  }
}

function botChatReply() {
  if (backend?.kind !== 'local' || Math.random() > 0.55) return;
  const bots = Object.keys(room.players).filter((id) => room.players[id].bot);
  if (!bots.length) return;
  const id = bots[Math.floor(Math.random() * bots.length)];
  setTimeout(() => {
    if (!room?.players[id]) return;
    room.chat['m' + Date.now().toString(36) + id] = { by: id, name: room.players[id].name, text: BOT_LINES[Math.floor(Math.random() * BOT_LINES.length)], t: Date.now() };
    syncChat();
  }, rand(1100, 2600));
}

function setChatOpen(open) {
  Chat.open = open;
  if (open) { Chat.unread = 0; renderChatList(chatMsgs()); }
  syncChat();
  [60, 450].forEach((ms) => setTimeout(() => dispatchEvent(new Event('resize')), ms)); // re-fit the table
  if (open && matchMedia('(hover: hover)').matches) setTimeout(() => $('#chatin').focus(), 250);
}

(function initChat() {
  $('#quick').innerHTML = QUICK.map((q) => `<button type="button" data-q="${esc(q)}">${esc(q)}</button>`).join('');
  $('#quick').onclick = (e) => { const b = e.target.closest('[data-q]'); if (b) sendChat(b.dataset.q); };
  $('#chatbtn').onclick = () => setChatOpen(!Chat.open);
  $('#chatclose').onclick = () => setChatOpen(false);
  $('#chatform').onsubmit = (e) => { e.preventDefault(); const i = $('#chatin'); sendChat(i.value); i.value = ''; };
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && Chat.open) setChatOpen(false); });
})();

/* ---- turn needle ---- */
function updateNeedle(g) {
  const nd = $('#needle');
  if (!nd) return;
  nd.classList.toggle('hidden', !!g.winner);
  if (g.winner) return;
  const arena = $('#arena');
  const cur = G.current(g);
  const cx = arena.clientWidth / 2, cy = parseFloat($('#center').style.top) || arena.clientHeight / 2;
  let tx, ty;
  if (cur === me || !S.seats.get(cur)) { tx = cx; ty = arena.clientHeight; }
  else { const el = S.seats.get(cur); tx = parseFloat(el.style.left); ty = parseFloat(el.style.top); }
  const a = (Math.atan2(ty - cy, tx - cx) * 180) / Math.PI;
  if (S.needle === undefined) S.needle = a;
  else S.needle += ((((a - S.needle) % 360) + 540) % 360) - 180;
  nd.style.transform = `rotate(${S.needle}deg)`;
  nd.classList.toggle('mine', cur === me);
}

/* ---- 3D tilt for your hand (mouse/trackpad only) ---- */
function bindTilt(handEl) {
  if (!matchMedia('(hover: hover)').matches) return;
  const reset = (c) => { ['--tx', '--ty', '--gx', '--gy'].forEach((v) => c.style.removeProperty(v)); c.classList.remove('tilting'); };
  handEl.addEventListener('pointermove', (e) => {
    const card = e.target.closest('.card');
    if (S.tiltEl && S.tiltEl !== card) reset(S.tiltEl);
    if (!card || !card.classList.contains('playable')) { S.tiltEl = null; return; }
    S.tiltEl = card;
    const r = card.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
    card.style.setProperty('--ty', `${(px - 0.5) * 26}deg`);
    card.style.setProperty('--tx', `${(0.5 - py) * 22}deg`);
    card.style.setProperty('--gx', `${px * 100}%`);
    card.style.setProperty('--gy', `${py * 100}%`);
  });
  handEl.addEventListener('pointerleave', () => { if (S?.tiltEl) reset(S.tiltEl); if (S) S.tiltEl = null; });
}

/* ---- emoji reactions ---- */
let lastReact = 0;
function sendReaction(e) {
  if (!EMOJIS.includes(e) || Date.now() - lastReact < 700) return;
  lastReact = Date.now();
  const val = { e, t: Date.now() };
  if (backend?.kind === 'online') fb.set(fb.ref(fb.db, `${ROOT}/${backend.code}/reactions/${me}`), val).catch(() => toast('Could not send reaction'));
  else if (room) { room.reactions[me] = val; handleReactions(); }
}
function handleReactions() {
  if (!S || !room) return;
  for (const [id, r] of Object.entries(room.reactions || {})) {
    if (!r || S.react[id] === r.t) continue;
    S.react[id] = r.t;
    if (S.reactInit && EMOJIS.includes(r.e)) floatEmoji(id, r.e);
  }
  S.reactInit = true;
}
function floatEmoji(id, e) {
  const r = seatRect(id);
  const el = document.createElement('div');
  el.className = 'floatemo';
  el.textContent = e;
  el.style.cssText = `left:${r.left + r.width / 2}px;top:${r.top + r.height / 2}px;--dx:${rand(-40, 40)}px;--rot:${rand(-25, 25)}deg`;
  $('#fxl').append(el);
  setTimeout(() => el.remove(), 1900);
  Sound.draw();
}
function botReact(id, list) {
  if (backend?.kind !== 'local' || !room?.players[id]?.bot || Math.random() > 0.6) return;
  setTimeout(() => {
    if (!room || !S) return;
    room.reactions[id] = { e: list[Math.floor(Math.random() * list.length)], t: Date.now() };
    handleReactions();
  }, rand(500, 1100));
}

/* ---- winner ---- */
let winEl = null;
function showWinner(delay) {
  if (winEl || S?.winTimer) { if (winEl) fillWinner(); return; }
  S.winTimer = setTimeout(() => {
    S && (S.winTimer = null);
    if (!room?.game?.winner) return;
    winEl = document.createElement('div');
    winEl.className = 'modal';
    document.body.append(winEl);
    fillWinner();
  }, delay);
}
function fillWinner() {
  if (!winEl || !room?.game) return;
  const w = room.game.winner;
  const isHost = room.host === me;
  const ps = playerList(room).sort((a, b) => (b.wins || 0) - (a.wins || 0));
  const top = ps[0]?.wins || 0;
  winEl.innerHTML = `<div class="glass winbox">
    ${avaHTML(w, 'bigava')}
    <span class="crown">👑</span>
    <h2>${w === me ? 'You win!' : `${esc(nameOf(w))} wins!`}</h2>
    <div class="note">${w === me ? 'Absolute legend.' : 'Better luck next round.'}</div>
    <ul class="scores">${ps.map((p, i) => `<li class="${p.wins === top && top ? 'top' : ''}" style="animation-delay:${0.3 + i * 0.05}s">${avaHTML(p.id)}<span>${esc(p.name)}${p.id === me ? ' (you)' : ''}</span><b>🏆 ${p.wins || 0}</b></li>`).join('')}</ul>
    <div class="stack">
      ${isHost ? `<button class="btn big" id="again">↻ Play again</button>${backend.kind === 'online' ? '<button class="btn ghost" id="lobby">Back to lobby</button>' : ''}` : '<p class="waiting">Waiting for the host<span class="dots"></span></p>'}
      ${backend.kind === 'local' ? '<button class="btn ghost" id="home">Quit practice</button>' : ''}
    </div>
  </div>`;
  $('#again', winEl) && ($('#again', winEl).onclick = actions.start);
  $('#lobby', winEl) && ($('#lobby', winEl).onclick = actions.toLobby);
  $('#home', winEl) && ($('#home', winEl).onclick = actions.leave);
}
function closeWinner() {
  if (S?.winTimer) { clearTimeout(S.winTimer); S.winTimer = null; }
  if (winEl) { winEl.remove(); winEl = null; }
}

/* ---- color picker ---- */
function pickColor() {
  return new Promise((res) => {
    const m = $('#picker');
    m.hidden = false;
    const done = (c) => { m.hidden = true; res(c); };
    m.querySelectorAll('.wq').forEach((b) => (b.onclick = () => done(b.dataset.c)));
    $('#pickCancel').onclick = () => done(null);
    m.onclick = (e) => { if (e.target === m) done(null); };
  });
}

/* ================= Boot ================= */
let rT = null;
addEventListener('resize', () => {
  clearTimeout(rT);
  rT = setTimeout(() => { if (screen === 'game' && S) { layoutTable(); layoutHand(); room?.game && updateNeedle(room.game); } }, 60);
});
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#tray, #reactbtn')) $('#tray')?.classList.remove('open'); });
const qCode = new URLSearchParams(location.search).get('room');
renderHome();
if (!CG && online && qCode && myName) joinRoom(qCode).catch(() => {});
initPortal({
  onUser: (name) => { myName = name; },
  onSettings: (s) => {
    Sound.force(!!s.muteAudio);
    if ($('#snd')) $('#snd').textContent = Sound.muted ? '🔇' : '🔊';
    Chat.off = !!s.disableChat;
    syncChat();
  },
  onJoin: async (code) => {
    if (backend?.code === code) return;
    if (backend) await actions.leave();
    joinRoom(code).catch(() => toast('Could not join that room.'));
  },
  onInstant: () => { if (!backend) createRoom(); },
}).then(reportToPortal);
