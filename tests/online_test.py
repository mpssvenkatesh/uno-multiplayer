"""Full online flow with a stand-in Firebase: rooms, chat, game sync, voice between two
players (fake mics), voice help screens. Run: python3 tests/online_test.py"""
import subprocess, sys, time, os, re
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8769
URL = f'http://localhost:{PORT}/'
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
MOCK = open(os.path.join(ROOT, 'tests', 'fbmock.js')).read()
CONFIG = "export const firebaseConfig = { apiKey: 'test', databaseURL: 'mock' };"
fails, errors = [], []

def ok(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails.append(m)

def wire(ctx):
    ctx.route(re.compile(r'https://www\.gstatic\.com/firebasejs/.*'), lambda r: r.fulfill(status=200, content_type='application/javascript', body=MOCK))
    ctx.route(re.compile(r'.*/firebase-config\.js$'), lambda r: r.fulfill(status=200, content_type='application/javascript', body=CONFIG))
    ctx.route(re.compile(r'https://fonts\.(googleapis|gstatic)\.com/.*'), lambda r: r.abort())

def page(ctx, name):
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(f'{name}: {e}'))
    pg.add_init_script("localStorage.setItem('lc-mute','1')")
    pg.goto(URL)
    pg.wait_for_selector('#name')
    pg.fill('#name', name)
    return pg

def wait(pred, t=12):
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
        ctx = b.new_context(viewport={'width': 1280, 'height': 800})
        ctx.grant_permissions(['microphone'])
        wire(ctx)
        host = page(ctx, 'Host')
        host.click('#create')
        href = lambda pg: pg.evaluate('location.href')
        ok(wait(lambda: re.search(r'room=([A-Z]{4})', href(host))), 'host created a room')
        code = re.search(r'room=([A-Z]{4})', href(host)).group(1)
        guest = page(ctx, 'Guest')
        guest.fill('#code', code); guest.click('#join')
        ok(wait(lambda: len(host.query_selector_all('.pchip:not(.empty)')) == 2), 'guest appears in host lobby')
        ok(guest.is_visible('#vjoin') and host.is_visible('#vjoin'), 'voice button shown in online lobby')

        # chat
        guest.click('#chatbtn'); guest.fill('#chatin', 'hello host'); guest.press('#chatin', 'Enter')
        ok(wait(lambda: host.is_visible('#unread')), 'host gets unread chat badge')

        # walkie-talkie in the lobby (works without joining live voice)
        def hold(pg, sel, secs):
            box = pg.query_selector(sel).bounding_box()
            pg.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
            pg.mouse.down(); time.sleep(secs); pg.mouse.up()
        ok(host.is_visible('#pttfab') and guest.is_visible('#pttfab'), 'hold-to-talk button in lobby')
        hold(host, '#pttfab', 1.5)
        ok(wait(lambda: '🎤 Host' in (guest.text_content('#toast') or ''), 8), 'guest receives host walkie-talkie clip in lobby')
        hold(guest, '#pttfab', 0.15)
        ok(wait(lambda: 'Hold the' in (guest.text_content('#toast') or ''), 3), 'too-short press explains how to use it')
        n_clips = host.evaluate(f"() => Object.keys((JSON.parse(localStorage.getItem('fbmock-db'))['uno-voice']['{code}'] || {{}}).clips || {{}}).length")
        ok(n_clips == 1, f'one clip stored ({n_clips})')

        # voice in lobby
        host.eval_on_selector('#vjoin', JS)
        ok(wait(lambda: host.is_visible('#vmute')), 'host joined voice')
        guest.eval_on_selector('#vjoin', JS)
        ok(wait(lambda: guest.is_visible('#vmute')), 'guest joined voice')
        guest.eval_on_selector('#vmute', JS)  # accidental second tap right after joining
        time.sleep(0.8)
        ok(not guest.is_visible('#mutedbanner'), 'double-tap right after joining does not mute')
        ok(wait(lambda: host.evaluate("() => [...document.querySelectorAll('.pchip.invoice')].length") == 2), 'both shown as in voice in lobby')
        ok(wait(lambda: host.query_selector('.pchip.invoice.vwait') is None and guest.query_selector('.pchip.invoice.vwait') is None, 20), 'voice connected (no ⏳ left)')
        ok(wait(lambda: host.query_selector('.pchip.speaking') is not None, 15), 'talking indicator lights up (fake mic tone)')

        # start the game, voice should carry over
        host.eval_on_selector('#start', JS)
        ok(wait(lambda: guest.query_selector('.seat') is not None and host.query_selector('.seat') is not None), 'game started on both screens')
        ok(wait(lambda: guest.query_selector('.seat.invoice') is not None), 'voice badge on seat in game')
        ok(wait(lambda: guest.query_selector('.seat.speaking') is not None or host.query_selector('.seat.speaking') is not None, 15), 'talking glow at the table')
        # walkie-talkie at the table: guest talks, host sees guest's seat light up
        guest_id = guest.evaluate("() => sessionStorage.getItem('lc-id')")
        host.eval_on_selector('#vleave', JS); time.sleep(1)  # host leaves live voice so only the clip can light the seat
        ok(guest.is_visible('#pttgame'), 'hold-to-talk button at the table')
        hold(guest, '#pttgame', 1.4)
        ok(wait(lambda: host.query_selector(f'.seat[data-vid="{guest_id}"].speaking') is not None, 8), "guest's seat glows on host screen while the clip plays")
        host.screenshot(path=os.path.join(ROOT, 'tests', 'v8-clip-playing.png'))
        host.eval_on_selector('#vjoin', JS); time.sleep(2)
        host.screenshot(path=os.path.join(ROOT, 'tests', 'v6-online-voice.png'))

        # mute (after the double-tap guard window)
        time.sleep(1.6)
        guest.eval_on_selector('#vmute', JS)
        ok(wait(lambda: host.query_selector('.seat.invoice.vmuted') is not None), 'mute shows 🔇 to others')
        ok(guest.is_visible('#mutedbanner'), '"You\'re muted" banner shown to the muted player')
        guest.screenshot(path=os.path.join(ROOT, 'tests', 'v7-muted.png'))
        guest.eval_on_selector('#mutedbanner', JS)
        ok(wait(lambda: host.query_selector('.seat.invoice.vmuted') is None) and not guest.is_visible('#mutedbanner'), 'tapping the banner unmutes')
        guest.eval_on_selector('#vmute', JS)
        ok(wait(lambda: host.query_selector('.seat.invoice.vmuted') is not None), 'mute again for the next checks')

        # a move syncs
        def play_any():
            for pg in (host, guest):
                c = pg.query_selector('.hand .card.playable')
                if c: c.evaluate(JS); return pg
                if pg.query_selector('#deck.can'): pg.eval_on_selector('#deck', JS); return pg
        before = host.evaluate("() => document.querySelectorAll('#discard .card').length")
        mover = play_any(); time.sleep(1.5)
        if mover and mover.is_visible('#picker'): mover.click('.wq.r'); time.sleep(1)
        ok(mover is not None, 'someone could move')

        # leave voice
        guest.eval_on_selector('#vleave', JS)
        ok(wait(lambda: host.query_selector('.seat.invoice') is None), 'leaving voice clears badge for others')

        # voice health report saved
        diag = host.evaluate(f"() => JSON.parse(localStorage.getItem('fbmock-db'))['uno-voice']['{code}']['diag']")
        routes = [pr.get('route') for d in diag.values() for pr in (d.get('peers') or {}).values()]
        ok(len(diag) == 2 and any(routes), f'voice reports saved for both players (routes {routes})')

        # in-app browser WITH a working mic: must join normally (regression check)
        UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36 WhatsApp/2.24'
        cw = b.new_context(user_agent=UA, viewport={'width': 390, 'height': 844}); cw.grant_permissions(['microphone']); wire(cw)
        w = page(cw, 'WA')
        w.click('#create'); wait(lambda: w.is_visible('#vjoin'))
        w.eval_on_selector('#vjoin', JS)
        ok(wait(lambda: w.is_visible('#vmute')) and w.query_selector('.voicehelp') is None, 'in-app browser with working mic joins voice (no help screen)')
        cw.close()
        # in-app browser WITHOUT mic access: explain how to open in Chrome/Safari
        cw = b.new_context(user_agent=UA, viewport={'width': 390, 'height': 844}); wire(cw)
        cw.add_init_script("navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('x', 'NotAllowedError'))")
        w = page(cw, 'WA2')
        w.click('#create'); wait(lambda: w.is_visible('#vjoin'))
        w.eval_on_selector('#vjoin', JS)
        ok(wait(lambda: w.query_selector('.voicehelp h3') is not None and 'Chrome or Safari' in w.inner_text('.voicehelp h3')), 'in-app browser without mic gets "open in Chrome/Safari" help')
        cw.close()

        # help screens: mic blocked / busy (simulate the errors real browsers give)
        for err, expect in [('NotAllowedError', 'blocked'), ('NotReadableError', 'busy')]:
            cx = b.new_context(viewport={'width': 390, 'height': 844})
            wire(cx)
            cx.add_init_script(f"navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('x', '{err}'))")
            x = page(cx, 'NoMic')
            x.click('#create'); wait(lambda: x.is_visible('#vjoin'))
            x.eval_on_selector('#vjoin', JS)
            ok(wait(lambda: x.query_selector('.voicehelp h3') is not None and expect in x.inner_text('.voicehelp h3').lower()), f'{err} shows the "{expect}" help screen')
            x.screenshot(path=os.path.join(ROOT, 'tests', f'v6-help-{expect}.png'))
            cx.close()
        b.close()
finally:
    srv.terminate()
print('page errors', errors)
print('FAILED' if fails or errors else 'ALL PASSED', fails)
