"""Game voice through a fake Cloudflare SFU (same API) with fake mics: 3 players.
Run: python3 tests/sfu_test.py"""
import subprocess, sys, time, os, re, json
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8780; URL = f'http://localhost:{PORT}/'
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
MOCK = open(os.path.join(ROOT, 'tests', 'fbmock.js')).read()
fails, errors, api_calls = [], [], []
def ok(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails.append(m)
def wait(pred, t=15):
    end = time.time() + t
    while time.time() < end:
        try:
            if pred(): return True
        except Exception: pass
        time.sleep(0.3)
    return False
JS = 'e => e.click()'
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = b.new_context(viewport={'width': 1280, 'height': 800}); ctx.grant_permissions(['microphone'])
        sfu = ctx.new_page(); sfu.goto(URL + 'tests/fake-sfu.html' + ('?tone=1' if os.environ.get('TONE') else ''))
        def api(route):
            body = route.request.post_data_json
            api_calls.append(body.get('op'))
            r = sfu.evaluate('(b) => sfu(b)', body)
            route.fulfill(status=r['status'], content_type='application/json', body=json.dumps(r['data']))
        ctx.route(re.compile(r'.*/api/sfu$'), api)
        ctx.route(re.compile(r'https://www\.gstatic\.com/firebasejs/.*'), lambda r: r.fulfill(status=200, content_type='application/javascript', body=MOCK))
        ctx.route(re.compile(r'https://fonts\.(googleapis|gstatic)\.com/.*'), lambda r: r.abort())
        pages = []
        for name in ['Host', 'Ana', 'Raj']:
            pg = ctx.new_page(); pg.on('pageerror', lambda e, n=name: errors.append(f'{n}: {e}'))
            pg.add_init_script("localStorage.setItem('lc-mute','1')")
            pg.goto(URL); pg.wait_for_selector('#name'); pg.fill('#name', name); pages.append(pg)
        host = pages[0]
        host.click('#create')
        ok(wait(lambda: re.search(r'room=([A-Z]{4})', host.evaluate('location.href'))), 'room created')
        code = re.search(r'room=([A-Z]{4})', host.evaluate('location.href')).group(1)
        for pg in pages[1:]: pg.fill('#code', code); pg.click('#join')
        ok(wait(lambda: len(host.query_selector_all('.pchip:not(.empty)')) == 3), '3 players in lobby')
        for pg in pages: pg.eval_on_selector('#vjoin', JS); time.sleep(0.5)
        ok(wait(lambda: all(pg.is_visible('#vmute') for pg in pages)), 'all 3 joined voice through the SFU')
        ok(wait(lambda: {'session', 'tracks', 'renegotiate'} <= set(sfu.evaluate('ops'))), f"used the SFU API ({sfu.evaluate('ops')})")
        ok(wait(lambda: all(pg.evaluate("() => document.querySelectorAll('.pchip.invoice').length") == 3 for pg in pages)), 'everyone sees 3 people in voice')
        ok(wait(lambda: all(pg.query_selector('.pchip.vwait, .pchip.vfail') is None for pg in pages), 25), 'all audio connected (no ⏳/⚠️)')
        dbg = pages[0].evaluate('''async () => {
          const auds = [...document.querySelectorAll('audio')];
          return auds.map(a => ({ has: !!a.srcObject, tracks: a.srcObject ? a.srcObject.getTracks().map(t => t.readyState + ':' + t.muted) : [], paused: a.paused }));
        }''')
        print('   host audio elements:', dbg)
        print('   fake sfu:', sfu.evaluate('''() => ({ sessions: [...sessions.entries()].map(([k, s]) => k + ':' + s.pc.connectionState + ':' + s.pc.getTransceivers().map(t => t.direction + '/' + t.currentDirection).join(',')), published: [...published.entries()].map(([k, t]) => k + ':' + t.readyState + ':' + (t.muted ? 'muted' : 'flowing')) })'''))
        heard = set()
        for _ in range(40):
            for i, pg in enumerate(pages):
                for el in pg.query_selector_all('.pchip.speaking'):
                    vid = el.get_attribute('data-vid')
                    if vid != pg.evaluate("() => sessionStorage.getItem('lc-id')"): heard.add((i, vid))
            time.sleep(0.25)
        ok(len({i for i, _ in heard}) == 3, f'each player hears the others through the SFU ({len(heard)} listener/speaker pairs)')
        diag = host.evaluate(f"() => JSON.parse(localStorage.getItem('fbmock-db'))['uno-voice']['{code}']['diag']")
        ok(all(d.get('mode') == 'sfu' for d in diag.values()), 'voice reports say mode=sfu')
        # leave + rejoin
        pages[2].eval_on_selector('#vleave', JS)
        ok(wait(lambda: host.evaluate("() => document.querySelectorAll('.pchip.invoice').length") == 2), 'leaving updates everyone')
        pages[2].eval_on_selector('#vjoin', JS)
        ok(wait(lambda: host.evaluate("() => document.querySelectorAll('.pchip.invoice').length") == 3 and host.query_selector('.pchip.vwait, .pchip.vfail') is None, 20), 'rejoining reconnects through the SFU')
        # start game: voice carries over
        host.eval_on_selector('#start', JS)
        ok(wait(lambda: pages[1].query_selector('.seat.invoice') is not None), 'voice badges at the table')
        host.screenshot(path=os.path.join(ROOT, 'tests', 'v9-sfu-table.png'))
        b.close()
finally:
    srv.terminate()
print('page errors', errors)
print('FAILED' if fails or errors else 'ALL PASSED', fails)
