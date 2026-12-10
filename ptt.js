// Walkie-talkie (push-to-talk) voice clips.
// Records the mic, downsamples to 8 kHz and encodes as 8-bit mu-law (~8 KB/s), so a
// clip is tiny, travels through Firebase like a chat message, and plays on every
// browser (we decode it ourselves — no codec support needed).

export const PTT_RATE = 8000;
export const PTT_MAX_MS = 8000;
export const PTT_MIN_MS = 400;

/* ---------- mu-law ---------- */
function linToMu(x) {
  let s = Math.max(-1, Math.min(1, x)) * 32635;
  const sign = s < 0 ? 0x80 : 0;
  if (sign) s = -s;
  s += 132;
  let exp = 7;
  for (let m = 0x4000; (s & m) === 0 && exp > 0; m >>= 1) exp--;
  const mant = (s >> (exp + 3)) & 0x0f;
  return ~(sign | (exp << 4) | mant) & 0xff;
}
function muToLin(u) {
  u = ~u & 0xff;
  const sign = u & 0x80, exp = (u >> 4) & 7, mant = u & 0x0f;
  const s = (((mant << 3) + 132) << exp) - 132;
  return (sign ? -s : s) / 32768;
}
function toB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function fromB64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function encodeClip(float32, inRate) {
  const ratio = inRate / PTT_RATE;
  const n = Math.floor(float32.length / ratio);
  const out = new Uint8Array(n);
  // light auto-gain so quiet phones are still audible
  let peak = 0;
  for (let i = 0; i < float32.length; i++) peak = Math.max(peak, Math.abs(float32[i]));
  const gain = peak > 0.01 ? Math.min(4, 0.9 / peak) : 1;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio), b = Math.min(float32.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = a; j < b; j++) sum += float32[j];
    out[i] = linToMu((sum / Math.max(1, b - a)) * gain);
  }
  return toB64(out);
}
export function decodeClip(b64) {
  const bytes = fromB64(b64);
  const pcm = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) pcm[i] = muToLin(bytes[i]);
  return pcm;
}

/* ---------- recorder + player ---------- */
export function createPTT({ onError = () => {} } = {}) {
  let ctx = null, stream = null, src = null, proc = null, chunks = [], startAt = 0, rec = false, releaseTimer = null;
  let level = 0;
  const queue = [];
  let playing = false;

  const audioCtx = () => {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  async function getMic() {
    clearTimeout(releaseTimer);
    if (stream && stream.getAudioTracks().some((t) => t.readyState === 'live')) return stream;
    if (!navigator.mediaDevices?.getUserMedia) { onError("This browser can't record audio.", 'unsupported'); return null; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      return stream;
    } catch (e) {
      const n = e && e.name;
      if (n === 'NotAllowedError' || n === 'SecurityError') onError('Microphone is blocked.', 'blocked');
      else if (n === 'NotReadableError' || n === 'AbortError') onError('Microphone is busy.', 'busy');
      else if (n === 'NotFoundError') onError('No microphone found.', 'nomic');
      else onError(`Couldn't start the microphone (${n || 'error'}).`, 'unsupported');
      return null;
    }
  }
  function releaseMicSoon() {
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => { stream?.getTracks().forEach((t) => t.stop()); stream = null; }, 30000);
  }

  const api = {
    get recording() { return rec; },
    get level() { return level; },
    // Start recording. Returns false if the mic isn't available.
    async start() {
      if (rec) return true;
      const c = audioCtx();
      const s = await getMic();
      if (!s) return false;
      chunks = [];
      src = c.createMediaStreamSource(s);
      proc = c.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = (e) => {
        if (!rec) return;
        const d = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(d));
        let sum = 0;
        for (let i = 0; i < d.length; i += 8) sum += d[i] * d[i];
        level = Math.sqrt(sum / (d.length / 8));
      };
      const mute = c.createGain();
      mute.gain.value = 0;
      src.connect(proc);
      proc.connect(mute);
      mute.connect(c.destination);
      rec = true;
      startAt = performance.now();
      return true;
    },
    // Stop. Returns { b64, ms } or null if too short / cancelled.
    stop(send = true) {
      if (!rec) return null;
      rec = false;
      level = 0;
      const ms = performance.now() - startAt;
      try { src.disconnect(); proc.disconnect(); } catch {}
      releaseMicSoon();
      if (!send || ms < PTT_MIN_MS || !chunks.length) return { tooShort: send && ms < PTT_MIN_MS };
      const len = chunks.reduce((n, c) => n + c.length, 0);
      const all = new Float32Array(Math.min(len, Math.ceil((ctx.sampleRate * PTT_MAX_MS) / 1000)));
      let o = 0;
      for (const c of chunks) { if (o >= all.length) break; all.set(c.subarray(0, all.length - o), o); o += c.length; }
      return { b64: encodeClip(all, ctx.sampleRate), ms: Math.round(Math.min(ms, PTT_MAX_MS)) };
    },
    // Queue a clip for playback. onStart/onEnd let the UI light up the speaker.
    play(b64, { onStart = () => {}, onEnd = () => {} } = {}) {
      queue.push({ b64, onStart, onEnd });
      if (!playing) next();
    },
    unlock() { try { audioCtx(); } catch {} },
  };

  function next() {
    const item = queue.shift();
    if (!item) { playing = false; return; }
    playing = true;
    try {
      const c = audioCtx();
      const pcm = decodeClip(item.b64);
      // Upsample x3 to 24 kHz: some browsers refuse 8 kHz buffers.
      const up = new Float32Array(pcm.length * 3);
      for (let i = 0; i < pcm.length; i++) {
        const a = pcm[i], b = pcm[i + 1] ?? a;
        up[i * 3] = a; up[i * 3 + 1] = a + (b - a) / 3; up[i * 3 + 2] = a + (2 * (b - a)) / 3;
      }
      const buf = c.createBuffer(1, up.length, PTT_RATE * 3);
      buf.copyToChannel ? buf.copyToChannel(up, 0) : buf.getChannelData(0).set(up);
      const s = c.createBufferSource();
      s.buffer = buf;
      const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 180;
      const g = c.createGain(); g.gain.value = 1.4;
      s.connect(hp).connect(g).connect(c.destination);
      beep(c, 1240, 0);
      s.start(c.currentTime + 0.09);
      item.onStart();
      s.onended = () => { beep(c, 880, 0); item.onEnd(); setTimeout(next, 150); };
    } catch (e) {
      item.onEnd();
      setTimeout(next, 0);
    }
  }
  function beep(c, f, when) {
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'sine'; o.frequency.value = f;
    const t = c.currentTime + when;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.06, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.08);
  }
  return api;
}
