import { encodeClip, decodeClip, PTT_RATE } from '../ptt.js';
const inRate = 48000, secs = 2;
const x = new Float32Array(inRate * secs);
for (let i = 0; i < x.length; i++) x[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / inRate) + 0.2 * Math.sin((2 * Math.PI * 1000 * i) / inRate);
const b64 = encodeClip(x, inRate);
const y = decodeClip(b64);
// compare with the same signal sampled at 8 kHz (after the encoder's auto-gain)
let num = 0, dx = 0, dy = 0;
for (let i = 0; i < y.length; i++) { const r = x[i * (inRate / PTT_RATE)]; num += r * y[i]; dx += r * r; dy += y[i] * y[i]; }
const corr = num / Math.sqrt(dx * dy);
console.log({ samples: y.length, kb: (b64.length / 1024).toFixed(1), corr: corr.toFixed(3) });
if (y.length !== PTT_RATE * secs || corr < 0.95) { console.error('codec FAIL'); process.exit(1); }
console.log('codec OK');
