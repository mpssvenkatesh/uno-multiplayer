"""Makes the CrazyGames covers and preview videos in dist/crazygames-submission.
Needs: pip install playwright imageio-ffmpeg. Run: python3 scripts/crazygames-media.py covers landscape portrait"""
import base64, os, shutil, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'dist', 'crazygames-submission')
PORT = 8791
SECONDS = 18
COVERS = {'cover-landscape': (1920, 1080), 'cover-portrait': (800, 1200), 'cover-square': (800, 800)}
VIDEOS = {'landscape': (1920, 1080), 'portrait': (1080, 1620)}

# The real cards and logo tiles, laid out as a fan. Picks: order of the home screen's background cards.
COVER_JS = """async ([w, h]) => {
  await document.fonts.ready;
  const cards = [...document.querySelectorAll('#bgcards .card')];
  const by = (c) => cards.find((e) => e.dataset.card === c).cloneNode(true);
  const logo = document.querySelector('.logo').cloneNode(true);
  const wide = w > h, u = Math.min(w, h * 0.75) / 100;
  document.body.innerHTML = '<div id="cv"></div>';
  document.head.insertAdjacentHTML('beforeend', `<style>
    *, *::after, *::before { animation: none !important; transition: none !important; }
    #cv { position: fixed; inset: 0; overflow: hidden; background: radial-gradient(circle at 50% 62%, #ffcf4a 0%, #ff7a3d 20%, #c22f8a 46%, #4a1f9e 72%, #1c1050 100%); }
    #cv .rays { position: absolute; left: 50%; top: 62%; width: 300vmax; height: 300vmax; transform: translate(-50%, -50%); background: repeating-conic-gradient(rgba(255,255,255,.13) 0 7.5deg, transparent 7.5deg 15deg); }
    #cv .card { position: absolute; left: 50%; filter: drop-shadow(0 ${u}px ${u * 1.4}px rgba(20,5,50,.55)); opacity: 1; }
    #cv .logo { position: absolute; left: 0; right: 0; margin: 0; gap: ${u * 0.9}px; flex-wrap: nowrap; z-index: 20; justify-content: center; }
    #cv .logo.two { flex-direction: column; align-items: center; } #cv .logo .rw { display: flex; gap: ${u * 1.1}px; }
    #cv .logo .lt { flex: none; opacity: 1; transform: rotate(var(--tilt)); box-shadow: 0 ${u * 1.1}px 0 rgba(20,5,50,.45), 0 ${u * 2}px ${u * 3}px rgba(20,5,50,.5); }
  </style>`);
  const cv = document.querySelector('#cv');
  cv.innerHTML = '<div class="rays"></div>';
  const fan = ['r7', 'g5', 'W', 'b9', 'y0']; // the middle one shows its back: our own logo card
  const cw = wide ? u * 36 : w > h * 0.9 ? u * 29 : u * 34;
  fan.forEach((c, i) => {
    const el = by(c), o = i - 2;
    el.classList.toggle('down', !o);
    el.style.cssText = `--cw:${cw}px; top:${h * (wide ? 0.39 : w > h * 0.9 ? 0.55 : 0.43)}px; z-index:${10 - Math.abs(o)}; transform: translateX(-50%) translate(${o * cw * 0.62}px, ${o * o * cw * 0.09 + (o ? 0 : -cw * 0.06)}px) rotate(${o * 11}deg) scale(${o ? 1 : 1.12});`;
    cv.append(el);
  });
  const ts = [...logo.querySelectorAll('.lt')];
  const size = wide ? w * 0.082 : w * 0.185;
  ts.forEach((t) => { t.style.width = size + 'px'; t.style.height = size * 1.22 + 'px'; t.style.fontSize = size * 0.92 + 'px'; t.style.borderRadius = size * 0.2 + 'px'; });
  if (!wide) {
    logo.replaceChildren(); logo.classList.add('two');
    [ts.slice(0, 4), ts.slice(4)].forEach((r) => { const d = document.createElement('div'); d.className = 'rw'; d.append(...r); logo.append(d); });
    logo.style.gap = u * 1.6 + 'px';
  }
  logo.style.top = h * (wide ? 0.09 : w > h * 0.9 ? 0.04 : 0.07) + 'px';
  cv.append(logo);
}"""

# Plays for the person at the bottom, at a human pace.
PLAY_JS = """() => { const $ = (s) => document.querySelector(s); let next = 0;
  setInterval(() => { const now = Date.now(); if (now < next) return;
    const go = (el, ms) => { if (!el) return false; el.click(); next = now + ms; return true; };
    if (!$('#picker').hidden) return go($('.wq.' + 'rbyg'[Math.floor(Math.random() * 4)]), 700);
    if ($('#call:not([disabled])') && go($('#call'), 500)) return;
    if ($('.seat.unsafe .catchbtn') && go($('.seat.unsafe .catchbtn'), 500)) return;
    if (!$('#selbar').hidden) { const m = $('.hand .card.addable'); return go(m || $('#selplay'), 550); }
    const p = [...document.querySelectorAll('.hand .card.playable')];
    if (p.length) return go(p.find((e) => /[DSR4]$/.test(e.dataset.card) && !/^[rgby]4/.test(e.dataset.card)) || p[0], 700);
    if (!$('#pass').hidden) return go($('#pass'), 600);
    go($('#deck.can'), 700);
  }, 80); }"""


def cover(b, name):
    w, h = COVERS[name] if name in COVERS else VIDEOS[name]
    pg = b.new_page(viewport={'width': w, 'height': h})
    pg.goto(f'http://localhost:{PORT}/'); pg.wait_for_selector('.logo')
    pg.evaluate(COVER_JS, [w, h]); time.sleep(0.4)
    path = os.path.join(OUT, name + '.png') if name in COVERS else os.path.join(tempfile.gettempdir(), f'lc-first-{name}.jpg')
    pg.screenshot(path=path, **({} if name in COVERS else {'type': 'jpeg', 'quality': 95})); pg.close()
    return path


def video(b, name):
    import imageio_ffmpeg
    w, h = VIDEOS[name]
    first = cover(b, name)
    ctx = b.new_context(viewport={'width': w * 2 // 3, 'height': h * 2 // 3}, device_scale_factor=1.5)
    pg = ctx.new_page()
    pg.add_init_script("localStorage.setItem('lc-name','You');localStorage.setItem('lc-theme','classic');localStorage.setItem('lc-bots','3');localStorage.setItem('lc-mute','1')")
    pg.goto(f'http://localhost:{PORT}/'); pg.wait_for_selector('#practice')
    pg.add_style_tag(content='.topbar, #chatbtn, #voicebar { visibility: hidden !important; }')
    pg.evaluate('() => document.fonts.ready')
    tmp = tempfile.mkdtemp(prefix='lc-video-'); shots = []
    cdp = ctx.new_cdp_session(pg)
    def frame(e):
        f = os.path.join(tmp, f'{len(shots):05d}.jpg')
        with open(f, 'wb') as fh: fh.write(base64.b64decode(e['data']))
        shots.append((f, e['metadata']['timestamp']))
        cdp.send('Page.screencastFrameAck', {'sessionId': e['sessionId']})
    cdp.on('Page.screencastFrame', frame)
    pg.click('#practice')
    pg.evaluate(PLAY_JS)
    cdp.send('Page.startScreencast', {'format': 'jpeg', 'quality': 92, 'maxWidth': w, 'maxHeight': h})
    pg.wait_for_timeout(SECONDS * 1000)
    cdp.send('Page.stopScreencast'); ctx.close()
    times = [t for _, t in shots]
    gaps = [b - a for a, b in zip(times, times[1:])]
    print(f'{name}: {len(shots)} frames, {len(shots) / (times[-1] - times[0]):.0f} fps, longest gap {max(gaps):.2f}s')
    lst = os.path.join(tmp, 'list.txt')
    with open(lst, 'w') as fh:
        for (f, _), d in zip(shots, gaps + [0.03]): fh.write(f"file '{f}'\nduration {d:.4f}\n".replace('\\', '/'))
    dest = os.path.join(OUT, f'video-{name}.mp4')
    fit = f'scale={w}:{h}:flags=lanczos:out_range=tv,fps=30,setsar=1,format=yuv420p,setpts=PTS-STARTPTS'
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), '-y', '-loglevel', 'error', '-loop', '1', '-t', '0.6', '-i', first, '-f', 'concat', '-safe', '0', '-i', lst,
                    '-filter_complex', f'[0:v]{fit}[a];[1:v]{fit}[b];[a][b]concat=n=2:v=1[v]', '-map', '[v]', '-c:v', 'libx264', '-crf', '23', '-an', '-movflags', '+faststart', dest], check=True)
    shutil.rmtree(tmp)
    print(dest, f'{os.path.getsize(dest) / 1e6:.1f} MB')


os.makedirs(OUT, exist_ok=True)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(3)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium', args=['--enable-gpu', '--ignore-gpu-blocklist'])  # full Chromium with the graphics card: smoother capture
        for job in sys.argv[1:] or ['covers', *VIDEOS]:
            if job == 'covers': [cover(b, n) for n in COVERS]
            else: video(b, job)
        b.close()
finally:
    srv.terminate()
