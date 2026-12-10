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

export function createVoice({ me, transport, iceServers = DEFAULT_ICE, onChange = () => {}, onError = () => {} }) {
  const sid = Math.random().toString(36).slice(2, 10); // this join session
  let stream = null;
  let ctx = null;
  let joined = false;
  let muted = false;
  let members = {};
  let unsubs = [];
  let watchUnsub = null;
  let meterTimer = null;
  const peers = new Map(); // id -> { pc, sid, audio, analyser, pendingIce, state }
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
    try { p.pc.close(); } catch {}
    p.audio?.remove();
    peers.delete(id);
    speaking.delete(id);
  }

  function makePeer(id, theirSid) {
    closePeer(id);
    const pc = new RTCPeerConnection({ iceServers });
    const p = { pc, sid: theirSid, audio: null, analyser: null, pendingIce: [], state: 'connecting' };
    peers.set(id, p);
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.onicecandidate = (e) => { if (e.candidate) transport.send(id, { from: me, fromSid: sid, toSid: theirSid, type: 'ice', data: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      const rs = e.streams[0] || new MediaStream([e.track]);
      if (!p.audio) {
        p.audio = document.createElement('audio');
        p.audio.autoplay = true;
        p.audio.playsInline = true;
        audioBox.append(p.audio);
      }
      p.audio.srcObject = rs;
      p.audio.play?.().catch(() => onError('Tap anywhere to hear voice chat.'));
      p.analyser = analyserFor(rs);
    };
    pc.onconnectionstatechange = () => {
      p.state = pc.connectionState;
      emit();
      if (pc.connectionState === 'failed' && joined && members[id] && me < id) {
        // Try once more from scratch (only the "caller" side redials).
        setTimeout(() => { if (joined && members[id] && peers.get(id) === p) call(id, members[id].sid); }, 1500);
      }
    };
    emit();
    return p;
  }

  async function call(id, theirSid) {
    const p = makePeer(id, theirSid);
    try {
      const offer = await p.pc.createOffer();
      await p.pc.setLocalDescription(offer);
      transport.send(id, { from: me, fromSid: sid, toSid: theirSid, type: 'offer', data: { type: offer.type, sdp: offer.sdp } });
    } catch (e) { onError('Voice connection failed.'); }
  }

  async function onSignal(key, msg) {
    transport.ack(me, key);
    if (!joined || !msg || msg.toSid !== sid) return; // stale or for an old session
    const { from, fromSid, type, data } = msg;
    let p = peers.get(from);
    try {
      if (type === 'offer') {
        if (!p || p.sid !== fromSid || p.pc.signalingState !== 'stable') p = makePeer(from, fromSid);
        await p.pc.setRemoteDescription(data);
        const ans = await p.pc.createAnswer();
        await p.pc.setLocalDescription(ans);
        transport.send(from, { from: me, fromSid: sid, toSid: fromSid, type: 'answer', data: { type: ans.type, sdp: ans.sdp } });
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
      if (joined) return true;
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) { onError("This browser doesn't support voice chat."); return false; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      } catch (e) {
        onError(e && e.name === 'NotAllowedError' ? 'Microphone blocked — allow it in your browser’s site settings.' : 'No microphone found.');
        return false;
      }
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
      for (const [id, p] of peers) conn[id] = p.state;
      return { joined, muted, members: { ...members }, speaking: new Set(speaking), conn };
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
