// Vercel serverless function: a thin, locked-down proxy to the Cloudflare
// Realtime SFU API. The App Secret lives only in Vercel environment variables
// (CF_SFU_APP_ID, CF_SFU_APP_SECRET) and never reaches the browser.
//
// POST /api/sfu  { op: 'config' | 'session' | 'tracks' | 'renegotiate' | 'close', ... }

const API = 'https://rtc.live.cloudflare.com/v1';
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const NAME_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

function bad(res, code, msg) {
  res.status(code).json({ errorCode: 'bad_request', errorDescription: msg });
}

function okDesc(d) {
  return d && (d.type === 'offer' || d.type === 'answer') && typeof d.sdp === 'string' && d.sdp.length < 100000;
}

function cleanTracks(tracks, { needMid = false, needRemote = false } = {}) {
  if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > 20) return null;
  const out = [];
  for (const t of tracks) {
    if (!t || typeof t !== 'object') return null;
    const o = {};
    if (t.location !== undefined) { if (t.location !== 'local' && t.location !== 'remote') return null; o.location = t.location; }
    if (t.mid !== undefined) { if (typeof t.mid !== 'string' || t.mid.length > 32) return null; o.mid = t.mid; }
    if (t.trackName !== undefined) { if (!NAME_RE.test(t.trackName)) return null; o.trackName = t.trackName; }
    if (t.sessionId !== undefined) { if (!ID_RE.test(t.sessionId)) return null; o.sessionId = t.sessionId; }
    if (needMid && !o.mid) return null;
    if (needRemote && o.location === 'remote' && !(o.sessionId && o.trackName)) return null;
    out.push(o);
  }
  return out;
}

async function cf(path, method, body, secret) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await r.json(); } catch { data = {}; }
  return { status: r.status, data };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return bad(res, 405, 'POST only');

  // Only accept calls from pages served by this same site (or local dev).
  const origin = req.headers.origin || '';
  const host = req.headers.host || '';
  if (origin && !(origin === `https://${host}` || /^http:\/\/localhost(:\d+)?$/.test(origin))) return bad(res, 403, 'origin not allowed');

  const appId = process.env.CF_SFU_APP_ID;
  const secret = process.env.CF_SFU_APP_SECRET;
  const enabled = !!(appId && secret);

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { return bad(res, 400, 'bad json'); } }
  b = b || {};

  try {
    if (b.op === 'config') {
      let iceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
      // Optional TURN relay for networks that block UDP to the SFU.
      if (process.env.CF_TURN_KEY_ID && process.env.CF_TURN_KEY_TOKEN) {
        const t = await cf(`/turn/keys/${process.env.CF_TURN_KEY_ID}/credentials/generate-ice-servers`, 'POST', { ttl: 6 * 3600 }, process.env.CF_TURN_KEY_TOKEN);
        if (t.status < 300 && Array.isArray(t.data.iceServers)) iceServers = t.data.iceServers;
      }
      return res.status(200).json({ enabled, iceServers });
    }
    if (!enabled) return bad(res, 503, 'voice server not configured');
    const base = `/apps/${appId}/sessions`;

    if (b.op === 'session') {
      const r = await cf(`${base}/new`, 'POST', undefined, secret);
      return res.status(r.status).json(r.data);
    }
    if (!ID_RE.test(b.sessionId || '')) return bad(res, 400, 'bad sessionId');

    if (b.op === 'tracks') {
      const tracks = cleanTracks(b.tracks, { needRemote: true });
      if (!tracks) return bad(res, 400, 'bad tracks');
      const all = tracks.every((t) => t.location === 'local') || tracks.every((t) => t.location === 'remote');
      if (!all) return bad(res, 400, 'tracks must be all local or all remote');
      const body = { tracks };
      if (b.sessionDescription !== undefined) { if (!okDesc(b.sessionDescription)) return bad(res, 400, 'bad sdp'); body.sessionDescription = b.sessionDescription; }
      const r = await cf(`${base}/${b.sessionId}/tracks/new`, 'POST', body, secret);
      return res.status(r.status).json(r.data);
    }
    if (b.op === 'renegotiate') {
      if (!okDesc(b.sessionDescription)) return bad(res, 400, 'bad sdp');
      const r = await cf(`${base}/${b.sessionId}/renegotiate`, 'PUT', { sessionDescription: b.sessionDescription }, secret);
      return res.status(r.status).json(r.data);
    }
    if (b.op === 'close') {
      const tracks = cleanTracks(b.tracks, { needMid: true });
      if (!tracks) return bad(res, 400, 'bad tracks');
      const body = { tracks: tracks.map((t) => ({ mid: t.mid })), force: b.force !== false };
      if (b.sessionDescription !== undefined) { if (!okDesc(b.sessionDescription)) return bad(res, 400, 'bad sdp'); body.sessionDescription = b.sessionDescription; }
      const r = await cf(`${base}/${b.sessionId}/tracks/close`, 'PUT', body, secret);
      return res.status(r.status).json(r.data);
    }
    return bad(res, 400, 'unknown op');
  } catch (e) {
    return res.status(502).json({ errorCode: 'upstream', errorDescription: 'Could not reach the voice server' });
  }
}
