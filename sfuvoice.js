// Voice chat through Cloudflare's Realtime SFU (a media server).
// Each player sends their mic ONCE to Cloudflare and pulls everyone else's
// audio back over the same connection — so it works on networks that block
// phone-to-phone connections, and a 15-player room stays light on phones.
//
// Same interface as createVoice() in voice.js, so the UI doesn't care which is used.
// Firebase (via `members` transport) is only used to share who is in voice and
// their Cloudflare session/track names.

const SPEAK_THRESHOLD = 0.035;

export async function sfuConfig(endpoint = '/api/sfu') {
  try {
    const r = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'config' }) });
    if (!r.ok) return { enabled: false };
    return await r.json();
  } catch { return { enabled: false }; }
}

export function createSfuVoice({ me, transport, iceServers, endpoint = '/api/sfu', onChange = () => {}, onError = () => {}, onPeerFail = () => {} }) {
  const sid = Math.random().toString(36).slice(2, 10);
  const trackName = `a-${me}-${sid}`.slice(0, 60);
  let stream = null, ctx = null, pc = null, sessionId = null, localAnalyser = null;
  let joined = false, joining = false, muted = false, members = {}, watchUnsub = null, meterTimer = null;
  let queue = Promise.resolve(); // SFU negotiations must happen one at a time
  const pulled = new Map(); // id -> { mid, key, state, audio, analyser, tries }
  const midToId = new Map();
  const speaking = new Set();
  const audioBox = document.createElement('div');
  audioBox.style.display = 'none';
  document.body.append(audioBox);

  const emit = () => onChange(api.state());
  const serial = (fn) => (queue = queue.then(fn, fn));

  async function call(op, body = {}) {
    const r = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, sessionId, ...body }) });
    let data = {};
    try { data = await r.json(); } catch {}
    if (!r.ok || data.errorCode) throw new Error(data.errorDescription || data.errorCode || `HTTP ${r.status}`);
    return data;
  }
  async function gathered(timeout = 1500) {
    if (pc.iceGatheringState === 'complete') return;
    await new Promise((res) => {
      const t = setTimeout(res, timeout);
      pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
    });
  }

  function analyserFor(ms) {
    try { const a = ctx.createAnalyser(); a.fftSize = 512; ctx.createMediaStreamSource(ms).connect(a); return a; } catch { return null; }
  }
  function level(a) {
    if (!a) return 0;
    const buf = new Float32Array(a.fftSize);
    a.getFloatTimeDomainData(buf);
    let s = 0;
    for (const v of buf) s += v * v;
    return Math.sqrt(s / buf.length);
  }
  function meter() {
    let changed = false;
    const check = (id, a, on) => {
      const t = on && level(a) > SPEAK_THRESHOLD;
      if (t !== speaking.has(id)) { t ? speaking.add(id) : speaking.delete(id); changed = true; }
    };
    check(me, localAnalyser, joined && !muted);
    for (const [id, p] of pulled) check(id, p.analyser, !members[id]?.muted && p.state === 'connected');
    if (changed) emit();
  }

  function onTrack(e) {
    const mid = e.transceiver?.mid;
    const id = midToId.get(mid);
    const p = id && pulled.get(id);
    if (!p) return;
    const ms = new MediaStream([e.track]);
    if (!p.audio) { p.audio = document.createElement('audio'); p.audio.autoplay = true; p.audio.playsInline = true; audioBox.append(p.audio); }
    p.audio.srcObject = ms;
    p.audio.play?.().catch(() => onError('Tap anywhere on the screen to hear voice chat.', 'play'));
    p.analyser = analyserFor(ms);
    p.state = pc.connectionState === 'connected' ? 'connected' : 'connecting';
    emit();
  }

  // Subscribe to another player's audio.
  function pull(id, m) {
    const key = `${m.s}/${m.tn}`;
    const existing = pulled.get(id);
    if (existing && existing.key === key) return;
    if (existing) drop(id);
    const p = { key, mid: null, state: 'connecting', audio: null, analyser: null, tries: 0 };
    pulled.set(id, p);
    emit();
    const attempt = () => serial(async () => {
      if (!joined || pulled.get(id) !== p) return;
      try {
        const res = await call('tracks', { tracks: [{ location: 'remote', sessionId: m.s, trackName: m.tn }] });
        const t = res.tracks?.[0];
        if (!t || t.errorCode) throw new Error(t?.errorDescription || 'track not available');
        p.mid = t.mid;
        midToId.set(t.mid, id);
        if (res.requiresImmediateRenegotiation && res.sessionDescription) {
          await pc.setRemoteDescription(res.sessionDescription);
          const ans = await pc.createAnswer();
          await pc.setLocalDescription(ans);
          await gathered(800);
          await call('renegotiate', { sessionDescription: { type: 'answer', sdp: pc.localDescription.sdp } });
        }
        if (pc.connectionState === 'connected' && p.audio) p.state = 'connected';
        emit();
      } catch (e) {
        p.tries++;
        if (p.tries < 4 && pulled.get(id) === p) setTimeout(attempt, 1500 * p.tries); // publisher may still be starting
        else { p.state = 'failed'; emit(); onPeerFail(id); }
      }
    });
    attempt();
  }
  function drop(id) {
    const p = pulled.get(id);
    if (!p) return;
    pulled.delete(id);
    speaking.delete(id);
    p.audio?.remove();
    if (p.mid) {
      midToId.delete(p.mid);
      const mid = p.mid;
      serial(() => call('close', { tracks: [{ mid }], force: true }).catch(() => {}));
    }
  }

  function onMembers(m) {
    members = m || {};
    if (joined && sessionId) {
      for (const id of [...pulled.keys()]) if (!members[id]?.s) drop(id);
      for (const [id, info] of Object.entries(members)) if (id !== me && info?.s && info?.tn) pull(id, info);
    }
    emit();
  }

  async function connect() {
    pc = new RTCPeerConnection({ iceServers: iceServers || [{ urls: 'stun:stun.cloudflare.com:3478' }], bundlePolicy: 'max-bundle' });
    pc.ontrack = onTrack;
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') for (const p of pulled.values()) if (p.audio && p.state !== 'failed') p.state = 'connected';
      if (st === 'failed' && joined) { onError('Voice connection lost — reconnecting…', 'reconnect'); reconnect(); }
      emit();
    };
    const tr = pc.addTransceiver(stream.getAudioTracks()[0], { direction: 'sendonly' });
    sessionId = (await call('session')).sessionId;
    await pc.setLocalDescription(await pc.createOffer());
    await gathered();
    const res = await call('tracks', { sessionDescription: { type: 'offer', sdp: pc.localDescription.sdp }, tracks: [{ location: 'local', mid: tr.mid, trackName }] });
    if (res.tracks?.[0]?.errorCode) throw new Error(res.tracks[0].errorDescription || 'publish failed');
    await pc.setRemoteDescription(res.sessionDescription);
  }
  let reconnecting = false;
  async function reconnect() {
    if (reconnecting) return;
    reconnecting = true;
    try {
      for (const id of [...pulled.keys()]) { const p = pulled.get(id); p.audio?.remove(); pulled.delete(id); }
      midToId.clear();
      try { pc.close(); } catch {}
      queue = Promise.resolve();
      await connect();
      await transport.setMember(me, { sid, muted, t: Date.now(), s: sessionId, tn: trackName });
      onMembers(members);
    } catch { onError("Couldn't reconnect to voice — tap 📞 and join again.", 'reconnect'); }
    reconnecting = false;
  }

  const api = {
    async join() {
      if (joined || joining) return joined;
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) { onError("This browser doesn't support voice chat.", 'unsupported'); return false; }
      joining = true; emit();
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
        } catch (e) {
          if (e && (e.name === 'OverconstrainedError' || e.name === 'TypeError')) stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          else throw e;
        }
      } catch (e) {
        joining = false; emit();
        const n = e && e.name;
        if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') onError('Microphone is blocked.', 'blocked');
        else if (n === 'NotReadableError' || n === 'AbortError' || n === 'TrackStartError') onError('Your microphone is being used by another app.', 'busy');
        else if (n === 'NotFoundError' || n === 'DevicesNotFoundError') onError('No microphone found.', 'nomic');
        else onError(`Couldn't start the microphone (${n || 'unknown error'}).`, 'unsupported');
        return false;
      }
      try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); ctx.resume?.(); } catch {}
      localAnalyser = analyserFor(stream);
      try {
        await connect();
      } catch (e) {
        joining = false;
        stream.getTracks().forEach((t) => t.stop()); stream = null;
        try { pc?.close(); } catch {}
        emit();
        onError(`Couldn't connect to the voice server (${e.message || 'error'}). Try again in a moment.`, 'server');
        return false;
      }
      joined = true; joining = false; muted = false;
      api.watch();
      transport.cleanupOnDisconnect(me);
      await transport.setMember(me, { sid, muted: false, t: Date.now(), s: sessionId, tn: trackName });
      onMembers(members);
      meterTimer = setInterval(meter, 150);
      emit();
      return true;
    },
    async leave() {
      if (!joined) return;
      joined = false;
      clearInterval(meterTimer);
      for (const p of pulled.values()) p.audio?.remove();
      pulled.clear(); midToId.clear(); speaking.clear();
      try { pc?.close(); } catch {}
      pc = null; sessionId = null;
      stream?.getTracks().forEach((t) => t.stop()); stream = null;
      try { await transport.removeMember(me); } catch {}
      emit();
    },
    setMuted(m) {
      if (!joined) return;
      muted = !!m;
      stream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
      transport.setMember(me, { sid, muted, t: Date.now(), s: sessionId, tn: trackName });
      emit();
    },
    resume() { try { ctx?.resume(); } catch {} for (const p of pulled.values()) p.audio?.play?.().catch(() => {}); },
    watch() { if (!watchUnsub) watchUnsub = transport.onMembers(onMembers); },
    state() {
      const conn = {}, diag = {};
      for (const [id, p] of pulled) { conn[id] = p.state; diag[id] = { s: p.state, route: 'sfu', tries: p.tries, audio: !!p.audio }; }
      return { joined, joining, muted, members: { ...members }, speaking: new Set(speaking), conn, diag, mode: 'sfu', pc: pc?.connectionState || null };
    },
    async destroy() { await api.leave(); try { watchUnsub && watchUnsub(); } catch {} watchUnsub = null; audioBox.remove(); },
  };
  return api;
}
