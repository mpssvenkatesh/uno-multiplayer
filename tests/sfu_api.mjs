import handler from '../api/sfu.js';
const calls = [];
globalThis.fetch = async (url, init) => {
  calls.push({ url, method: init.method, auth: init.headers.Authorization, body: init.body && JSON.parse(init.body) });
  const ok = (s, d) => ({ status: s, json: async () => d });
  if (url.endsWith('/sessions/new')) return ok(201, { sessionId: 'sess1' });
  if (url.includes('/tracks/new')) return ok(200, { tracks: [{ mid: '0' }], sessionDescription: { type: 'answer', sdp: 'v=0' } });
  if (url.includes('/renegotiate')) return ok(200, {});
  if (url.includes('/tracks/close')) return ok(200, { tracks: [{ mid: '0' }] });
  return ok(404, {});
};
function run(body, { origin = 'https://uno.example.app', host = 'uno.example.app', method = 'POST' } = {}) {
  return new Promise((resolve) => {
    const res = { code: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(d) { resolve({ code: this.code, d }); } };
    handler({ method, headers: { origin, host }, body }, res);
  });
}
const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('PASS', m); };
delete process.env.CF_SFU_APP_ID; delete process.env.CF_SFU_APP_SECRET;
let r = await run({ op: 'config' });
assert(r.code === 200 && r.d.enabled === false, 'config says disabled when env vars missing');
r = await run({ op: 'session' });
assert(r.code === 503, 'refuses session when not configured');
process.env.CF_SFU_APP_ID = 'APP123'; process.env.CF_SFU_APP_SECRET = 'SECRET';
r = await run({ op: 'config' });
assert(r.d.enabled === true && !JSON.stringify(r.d).includes('SECRET'), 'config enabled and never returns the secret');
r = await run({ op: 'session' });
assert(r.code === 201 && r.d.sessionId === 'sess1' && calls.at(-1).url === 'https://rtc.live.cloudflare.com/v1/apps/APP123/sessions/new' && calls.at(-1).auth === 'Bearer SECRET', 'session -> POST sessions/new with bearer secret');
r = await run({ op: 'tracks', sessionId: 'sess1', sessionDescription: { type: 'offer', sdp: 'v=0' }, tracks: [{ location: 'local', mid: '0', trackName: 'a-p1-x' }] });
assert(r.code === 200 && calls.at(-1).url.endsWith('/apps/APP123/sessions/sess1/tracks/new') && calls.at(-1).body.tracks[0].trackName === 'a-p1-x', 'push local track forwarded');
r = await run({ op: 'tracks', sessionId: 'sess1', tracks: [{ location: 'remote', sessionId: 'other', trackName: 'a-p2-y' }] });
assert(r.code === 200 && !('sessionDescription' in calls.at(-1).body), 'pull remote track forwarded without sdp');
r = await run({ op: 'renegotiate', sessionId: 'sess1', sessionDescription: { type: 'answer', sdp: 'v=0' } });
assert(r.code === 200 && calls.at(-1).method === 'PUT' && calls.at(-1).url.endsWith('/renegotiate'), 'renegotiate -> PUT');
r = await run({ op: 'close', sessionId: 'sess1', tracks: [{ mid: '0' }], force: true });
assert(r.code === 200 && calls.at(-1).body.force === true && calls.at(-1).body.tracks[0].mid === '0', 'close -> PUT tracks/close');
const n = calls.length;
r = await run({ op: 'tracks', sessionId: '../../evil', tracks: [{ location: 'local', mid: '0', trackName: 'x' }] });
assert(r.code === 400 && calls.length === n, 'rejects bad sessionId (no upstream call)');
r = await run({ op: 'tracks', sessionId: 'sess1', tracks: [{ location: 'remote', trackName: 'x' }] });
assert(r.code === 400, 'rejects remote track without publisher session');
r = await run({ op: 'session' }, { origin: 'https://evil.example.com' });
assert(r.code === 403 && calls.length === n, 'rejects other websites');
r = await run({ op: 'session' }, { method: 'GET' });
assert(r.code === 405, 'POST only');
console.log('sfu api OK');
