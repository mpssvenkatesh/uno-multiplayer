// Voice chat: a WebRTC audio mesh (every player connects to every other player).
// Signaling (offers/answers/ICE) goes through a small "transport" adapter so this
// file doesn't depend on Firebase. See firebaseVoiceTransport() at the bottom.
//
// transport = {
//   setMember(id, data), removeMember(id), onMembers(cb(membersObj)) -> unsub,
//   send(toId, msg), onSignal(myId, cb(key, msg)) -> unsub, ack(myId, key),
//   cleanupOnDisconnect(myId),
// }

const DEFAULT_ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const SPEAK_THRESHOLD = 0.035;
// Big rooms are a full mesh (each phone sends its voice to every other player),
// so keep each stream light: 24 kbps mono Opus, and DTX so silence costs ~nothing.
const VOICE_BITRATE = 24000;
export function tuneOpus(sdp) {
  const m = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp);
  if (!m) return sdp;
  const pt = m[1];
  const want = { usedtx: '1', maxaveragebitrate: String(VOICE_BITRATE), stereo: '0', 'sprop-stereo': '0', useinbandfec: '1' };
  const re = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  const f = re.exec(sdp);
  if (!f) return sdp.replace(new RegExp(`(a=rtpmap:${pt} [^\\r\\n]*\\r?\\n)`), `$1a=fmtp:${pt} ${Object.entries(want).map(([k, v]) => `${k}=${v}`).join(';')}\r\n`);
  const params = new Map(f[1].split(';').filter(Boolean).map((kv) => { const [k, ...v] = kv.split('='); return [k.trim(), v.join('=')]; }));
  for (const [k, v] of Object.entries(want)) params.set(k, v);
  return sdp.replace(f[0], `a=fmtp:${pt} ${[...params].map(([k, v]) => `${k}=${v}`).join(';')}`);
}
async function capBitrate(pc) {
  for (const s of pc.getSenders()) {
    if (s.track?.kind !== 'audio') continue;
    try {
      const p = s.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = VOICE_BITRATE;
      await s.setParameters(p);
    } catch {}
  }
}

// onError(message, code) codes: unsupported | blocked | nomic | busy | play
// onPeerFail(id): couldn't connect to that player after retries.
export function createVoice({ me, transport, iceServers = DEFAULT_ICE, onChange = () => {}, onError = () => {}, onPeerFail = () => {} }) {
  const sid = Math.random().toString(36).slice(2, 10); // this join session
  let stream = null;
  let ctx = null;
  let joined = false;
  let muted = false;
  let members = {};
  let unsubs = [];
  let watchUnsub = null;
  let meterTimer = null;
  const peers = new Map(); // id -> { pc, sid, audio, analyser, pendingIce, state, timer }
  const attempts = new Map(); // id -> redial count
  let joining = false;
  const speaking = new Set();
  const audioBox = document.createElement('div');
  audioBox.style.display = 'none';
  document.body.append(audioBox);
  let localAnalyser = null;

  const emit = () => onChange(api.state());

  function analyserFor(mediaStream) {
    try {
      const src = ctx.createMediaStreamSource(mediaStream);
      const a = ctx.createAnalyser();
      a.fftSize = 512;
      src.connect(a); // not connected to speakers: meter only
      return a;
    } catch { return null; }
  }
  function level(a) {
    if (!a) return 0;
    const buf = new Float32Array(a.fftSize);
    a.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    return Math.sqrt(sum / buf.length);
  }
  function meter() {
    let changed = false;
    const check = (id, a, on) => {
      const talking = on && level(a) > SPEAK_THRESHOLD;
      if (talking !== speaking.has(id)) { talking ? speaking.add(id) : speaking.delete(id); changed = true; }
    };
    check(me, localAnalyser, joined && !muted);
    for (const [id, p] of peers) check(id, p.analyser, !members[id]?.muted);
    if (changed) emit();
  }

  function closePeer(id) {
    const p = peers.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    clearTimeout(p.dcTimer);
    try { p.pc.close(); } catch {}
    p.audio?.remove();
    peers.delete(id);
    speaking.delete(id);
  }

  function makePeer(id, theirSid) {
    closePeer(id);
    const pc = new RTCPeerConnection({ iceServers });
    const p = { pc, sid: theirSid, audio: null, analyser: null, pendingIce: [], state: 'connecting', timer: null, cand: {}, route: null, tries: (attempts.get(id) || 0) };
    peers.set(id, p);
    // Callers retry quickly; the answering side waits longer (the caller may still be retrying).
    p.timer = setTimeout(() => { if (peers.get(id) === p && p.state !== 'connected') retry(id, p); }, me < id ? 25000 : 80000);
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.onicecandidate = (e) => {
      if (e.candidate) { const t = e.candidate.type || (/ typ (\w+)/.exec(e.candidate.candidate) || [])[1] || '?'; p.cand[t] = (p.cand[t] || 0) + 1; }
      if (e.candidate) transport.send(id, { from: me, fromSid: sid, toSid: theirSid, type: 'ice', data: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      const rs = e.streams[0] || new MediaStream([e.track]);
      if (!p.audio) {
        p.audio = document.createElement('audio');
        p.audio.autoplay = true;
        p.audio.playsInline = true;
        audioBox.append(p.audio);
      }
      p.audio.srcObject = rs;
      p.audio.play?.().catch(() => onError('Tap anywhere on the screen to hear voice chat.', 'play'));
      p.analyser = analyserFor(rs);
    };
    pc.onconnectionstatechange = () => {
      if (peers.get(id) !== p) return;
      const st = pc.connectionState;
      p.state = st === 'new' ? 'connecting' : st;
      clearTimeout(p.dcTimer);
      if (st === 'connected') { clearTimeout(p.timer); attempts.delete(id); readRoute(p); capBitrate(pc); }
      else if (st === 'failed') { clearTimeout(p.timer); setTimeout(() => retry(id, p), 1000); }
      // 'disconnected' is usually a short network blip that recovers by itself;
      // the browser moves to 'failed' if it doesn't, and we redial then.
      emit();
    };
    emit();
    return p;
  }

  async function readRoute(p) {
    try {
      const stats = await p.pc.getStats();
      let pairId = null;
      stats.forEach((s) => { if (s.type === 'transport' && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId; });
      let pair = null;
      stats.forEach((s) => { if (s.type === 'candidate-pair' && (s.id === pairId || (!pairId && s.nominated && s.state === 'succeeded'))) pair = s; });
      if (!pair) return;
      const l = stats.get(pair.localCandidateId), r = stats.get(pair.remoteCandidateId);
      p.route = `${l?.candidateType || '?'}>${r?.candidateType || '?'}`;
      emit();
    } catch {}
  }

  function retry(id, p) {
    if (peers.get(id) !== p || !joined || !members[id]) return;
    const n = (attempts.get(id) || 0) + 1;
    attempts.set(id, n);
    if (me < id && n <= 2) return call(id, members[id].sid); // redial from scratch
    p.state = 'failed';
    emit();
    onPeerFail(id);
  }

  async function call(id, theirSid) {
    const p = makePeer(id, theirSid);
    try {
      const o = await p.pc.createOffer();
      const offer = { type: o.type, sdp: tuneOpus(o.sdp) };
      await p.pc.setLocalDescription(offer);
      transport.send(id, { from: me, fromSid: sid, toSid: theirSid, type: 'offer', data: offer });
    } catch (e) { onError('Voice connection failed.'); }
  }

  async function onSignal(key, msg) {
    transport.ack(me, key);
    if (!joined || !msg || msg.toSid !== sid) return; // stale or for an old session
    const { from, fromSid, type, data } = msg;
    let p = peers.get(from);
    try {
      if (type === 'offer') {
        p = makePeer(from, fromSid); // every offer is a fresh call (first try or a redial)
        await p.pc.setRemoteDescription(data);
        const a = await p.pc.createAnswer();
        const ans = { type: a.type, sdp: tuneOpus(a.sdp) };
        await p.pc.setLocalDescription(ans);
        transport.send(from, { from: me, fromSid: sid, toSid: fromSid, type: 'answer', data: ans });
        for (const c of p.pendingIce.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
      } else if (type === 'answer') {
        if (p && p.sid === fromSid && p.pc.signalingState === 'have-local-offer') {
          await p.pc.setRemoteDescription(data);
          for (const c of p.pendingIce.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
        }
      } else if (type === 'ice') {
        if (!p || p.sid !== fromSid) return;
        if (p.pc.remoteDescription) await p.pc.addIceCandidate(data).catch(() => {});
        else p.pendingIce.push(data);
      }
    } catch (e) { /* ignore a bad/stale signal */ }
  }

  function onMembers(m) {
    members = m || {};
    if (!joined) return emit();
    for (const id of [...peers.keys()]) if (!members[id] || members[id].sid !== peers.get(id).sid) closePeer(id);
    for (const [id, info] of Object.entries(members)) {
      if (id === me || !info?.sid) continue;
      // The lower id places the call, so two players never call each other at once.
      if (!peers.has(id) && me < id) call(id, info.sid);
    }
    emit();
  }

  const api = {
    async join() {
      if (joined || joining) return joined;
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) { onError("This browser doesn't support voice chat.", 'unsupported'); return false; }
      joining = true;
      emit();
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
        } catch (e) {
          if (e && (e.name === 'OverconstrainedError' || e.name === 'TypeError')) stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          else throw e;
        }
      } catch (e) {
        joining = false;
        emit();
        const name = e && e.name;
        if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') onError('Microphone is blocked.', 'blocked');
        else if (name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError') onError('Your microphone is being used by another app.', 'busy');
        else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') onError('No microphone found.', 'nomic');
        else onError(`Couldn't start the microphone (${name || 'unknown error'}).`, 'unsupported');
        return false;
      }
      joining = false;
      try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); ctx.resume?.(); } catch {}
      localAnalyser = analyserFor(stream);
      joined = true;
      muted = false;
      unsubs.push(transport.onSignal(me, onSignal));
      api.watch();
      transport.cleanupOnDisconnect(me);
      await transport.setMember(me, { sid, muted: false, t: Date.now() });
      onMembers(members); // dial anyone already in voice
      meterTimer = setInterval(meter, 150);
      emit();
      return true;
    },
    async leave() {
      if (!joined) return;
      joined = false;
      clearInterval(meterTimer);
      unsubs.forEach((u) => { try { u(); } catch {} });
      unsubs = [];
      for (const id of [...peers.keys()]) closePeer(id);
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      speaking.clear();
      try { await transport.removeMember(me); } catch {}
      emit();
    },
    setMuted(m) {
      if (!joined) return;
      muted = !!m;
      stream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
      transport.setMember(me, { sid, muted, t: Date.now() });
      emit();
    },
    // Retry audio playback after a user gesture (mobile autoplay rules).
    resume() { try { ctx?.resume(); } catch {} for (const p of peers.values()) p.audio?.play?.().catch(() => {}); },
    // Subscribe to member list without joining (to show who's in voice).
    watch() { if (!watchUnsub) watchUnsub = transport.onMembers(onMembers); },
    state() {
      const conn = {};
      const diag = {};
      for (const [id, p] of peers) {
        conn[id] = p.state;
        diag[id] = { s: p.state, route: p.route || null, cand: Object.entries(p.cand).map(([k, v]) => `${k}:${v}`).join(' ') || 'none', tries: p.tries, audio: !!p.audio };
      }
      return { joined, joining, muted, members: { ...members }, speaking: new Set(speaking), conn, diag };
    },
    async destroy() { await api.leave(); try { watchUnsub && watchUnsub(); } catch {} watchUnsub = null; audioBox.remove(); },
  };
  return api;
}

// Firebase Realtime Database transport: /uno-voice/{code}/members and /signals/{to}.
export function firebaseVoiceTransport(fb, code, root = 'uno-voice') {
  const base = `${root}/${code}`;
  const r = (p) => fb.ref(fb.db, `${base}/${p}`);
  return {
    setMember: (id, data) => fb.set(r(`members/${id}`), data),
    removeMember: async (id) => { await fb.remove(r(`members/${id}`)); await fb.remove(r(`signals/${id}`)); },
    onMembers: (cb) => fb.onValue(r('members'), (s) => cb(s.val() || {})),
    send: (to, msg) => fb.push(r(`signals/${to}`), msg).catch(() => {}),
    onSignal: (id, cb) => fb.onChildAdded(r(`signals/${id}`), (s) => cb(s.key, s.val())),
    ack: (id, key) => fb.remove(r(`signals/${id}/${key}`)).catch(() => {}),
    cleanupOnDisconnect: (id) => { fb.onDisconnect(r(`members/${id}`)).remove(); fb.onDisconnect(r(`signals/${id}`)).remove(); },
  };
}
