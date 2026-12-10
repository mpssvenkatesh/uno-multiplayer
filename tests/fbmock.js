// Tiny in-browser stand-in for the Firebase Realtime Database (tests only).
// All tabs in one browser context share it through localStorage; the 'storage'
// event tells other tabs to re-check their listeners.
const KEY = 'fbmock-db';
const load = () => JSON.parse(localStorage.getItem(KEY) || '{}');
const save = (d) => localStorage.setItem(KEY, JSON.stringify(d));
const parts = (p) => p.split('/').filter(Boolean);
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
function clean(v) {
  if (v === null || v === undefined) return undefined;
  if (Array.isArray(v)) { const a = v.map(clean); return a.length ? a.map((x) => (x === undefined ? null : x)) : undefined; }
  if (typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) { const c = clean(x); if (c !== undefined) o[k] = c; }
    return Object.keys(o).length ? o : undefined;
  }
  return v;
}
function getAt(d, path) { let cur = d; for (const k of parts(path)) { if (cur == null) return null; cur = cur[k]; } return cur ?? null; }
// Writes from different tabs take turns (Web Locks), like real Firebase path updates.
function setAt(path, val) {
  return navigator.locks.request('fbmock', () => setAtNow(path, val));
}
function setAtNow(path, val) {
  const d = load();
  const ks = parts(path);
  if (!ks.length) { save(clean(val) || {}); return notify(); }
  let cur = d;
  for (const k of ks.slice(0, -1)) { if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {}; cur = cur[k]; }
  const c = clean(val);
  if (c === undefined) delete cur[ks[ks.length - 1]]; else cur[ks[ks.length - 1]] = c;
  save(clean(d) || {});
  notify();
}
const listeners = new Set();
function snap(path, v) { return { key: parts(path).pop() || null, val: () => clone(v), exists: () => v !== null && v !== undefined }; }
function check(l) {
  if (l.path === '.info/connected') return;
  const v = getAt(load(), l.path);
  if (l.type === 'value') {
    const j = JSON.stringify(v ?? null);
    if (j !== l.last) { l.last = j; l.cb(snap(l.path, v)); }
  } else {
    for (const k of Object.keys(v || {}).sort()) if (!l.seen.has(k)) { l.seen.add(k); l.cb(snap(`${l.path}/${k}`, v[k])); }
    for (const k of [...l.seen]) if (!v || !(k in v)) l.seen.delete(k);
  }
}
let pending = false;
function notify() { if (pending) return; pending = true; queueMicrotask(() => { pending = false; listeners.forEach(check); }); }
addEventListener('storage', (e) => { if (e.key === KEY) listeners.forEach(check); });
let seq = 0;

export const initializeApp = () => ({});
export const getDatabase = () => ({});
export const ref = (_db, path = '') => ({ path, key: parts(path).pop() || null });
export const get = async (r) => snap(r.path, getAt(load(), r.path));
export const set = (r, v) => setAt(r.path, v);
export const remove = (r) => setAt(r.path, null);
export const update = async (r, obj) => { for (const [k, v] of Object.entries(obj)) await setAt(`${r.path}/${k}`, v); };
export const push = async (r, v) => { const k = Date.now().toString(36).padStart(9, '0') + (seq++).toString(36).padStart(4, '0') + Math.random().toString(36).slice(2, 5); await setAt(`${r.path}/${k}`, v); return ref(null, `${r.path}/${k}`); };
export const serverTimestamp = () => Date.now();
export function onValue(r, cb) {
  if (r.path === '.info/connected') { setTimeout(() => cb(snap(r.path, true)), 0); return () => {}; }
  const l = { path: r.path, cb, type: 'value', last: undefined };
  listeners.add(l); setTimeout(() => check(l), 0);
  return () => listeners.delete(l);
}
export function onChildAdded(r, cb) {
  const l = { path: r.path, cb, type: 'child', seen: new Set() };
  listeners.add(l); setTimeout(() => check(l), 0);
  return () => listeners.delete(l);
}
export function onDisconnect(r) {
  return { remove: () => addEventListener('pagehide', () => setAt(r.path, null)), set: (v) => addEventListener('pagehide', () => setAt(r.path, v)), cancel: () => {} };
}
export function runTransaction(r, fn) {
  return navigator.locks.request('fbmock', () => {
    const cur = getAt(load(), r.path);
    const res = fn(clone(cur));
    if (res === undefined) return { committed: false, snapshot: snap(r.path, cur) };
    setAtNow(r.path, res);
    return { committed: true, snapshot: snap(r.path, res) };
  });
}
