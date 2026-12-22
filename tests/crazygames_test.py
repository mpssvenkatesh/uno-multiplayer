"""CrazyGames build with a stand-in SDK and Firebase, inside a cross-site iframe like the real portal.
Run: npm run build:crazygames && python3 tests/crazygames_test.py"""
import subprocess, sys, time, os, re
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8773
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '-d', os.path.join(ROOT, 'dist', 'crazygames')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(3)
MOCK = open(os.path.join(ROOT, 'tests', 'fbmock.js'), encoding='utf-8').read()
CONFIG = "export const firebaseConfig = { apiKey: 'test', databaseURL: 'mock' };"
SDK = """window.calls = []; const log = (n) => (a) => { calls.push([n, a]); };
const q = new URLSearchParams(location.search);
window.CrazyGames = { SDK: { init: async () => {},
  game: { settings: { muteAudio: q.has('mute'), disableChat: q.has('nochat') }, isInstantMultiplayer: q.has('instant'),
    inviteParams: q.has('inv') ? { room: q.get('inv') } : null,
    addSettingsChangeListener: (f) => (window.setSettings = f), addJoinRoomListener: (f) => (window.joinRoomEvent = f),
    gameplayStart: log('start'), gameplayStop: log('stop'), updateRoom: log('room'), leftRoom: log('left'),
    inviteLink: (p) => 'https://www.crazygames.com/game/x?room=' + p.room },
  user: { isUserAccountAvailable: true, getUser: async () => (q.has('user') ? { username: q.get('user') } : null), addAuthListener: () => {} } } };"""
fails, errors = [], []

def ok(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails.append(m)

def wait(pred, t=8):
    end = time.time() + t
    while time.time() < end:
        try:
            if pred(): return True
        except Exception: pass
        time.sleep(0.1)
    return False

def route(ctx, pat, body, kind='application/javascript'):
    ctx.route(re.compile(pat), lambda r: r.fulfill(status=200, content_type=kind, body=body))

def wire(ctx, sdk=True):
    route(ctx, r'https://www\.gstatic\.com/firebasejs/.*', MOCK)
    route(ctx, r'.*/firebase-config\.js$', CONFIG)
    if sdk: route(ctx, r'https://sdk\.crazygames\.com/.*', SDK)
    else: ctx.route(re.compile(r'https://sdk\.crazygames\.com/.*'), lambda r: r.abort())
    ctx.route(re.compile(r'https://fonts\..*'), lambda r: r.abort())
    ctx.route(re.compile(r'http://127\.0\.0\.1/.*'), lambda r: r.fulfill(status=200, content_type='text/html',
        body=f'<body style="margin:0"><iframe src="http://localhost:{PORT}/?{r.request.url.split("?")[1]}" style="border:0;width:100vw;height:100vh"></iframe>'))

def opened(ctx, query=''):
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto('http://127.0.0.1/?' + query)
    fr = next(f for f in pg.frames if 'localhost' in f.url)
    fr.wait_for_selector('#app .screen, #app .game')
    return pg, fr

calls = lambda fr: [c[0] for c in fr.evaluate('calls')]
rooms = lambda fr: [c[1] for c in fr.evaluate('calls') if c[0] == 'room']
CLICK = 'e => e.click()'

try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--disable-features=LocalNetworkAccessChecks'])  # lets the test page frame localhost
        ctx = b.new_context(viewport={'width': 907, 'height': 510}); wire(ctx)

        pg, a = opened(ctx, 'user=Card.Shark_2026')
        ok(a.query_selector('#name') is None and 'squadplay' not in a.content().lower(), 'no typed names, no link to the hub')
        time.sleep(1)
        ok(a.evaluate("() => document.querySelector('.logo').getBoundingClientRect().top >= 0 && document.querySelector('#practice').getBoundingClientRect().bottom < innerHeight"), 'logo and bots button visible without scrolling')
        pg.screenshot(path=os.path.join(ROOT, 'tests', 'cg-home.png'))
        a.eval_on_selector('#practice', CLICK)
        ok(wait(lambda: calls(a) == ['start']), 'gameplayStart when a bot game begins')
        for w, h in [(907, 510), (821, 462), (800, 450), (1075, 561), (1077, 606), (1216, 684), (844, 390), (740, 360), (667, 375), (1920, 1080), (390, 844)]:
            pg.set_viewport_size({'width': w, 'height': h}); time.sleep(0.2)
            wait(lambda: a.evaluate("() => [...document.querySelectorAll('.seat, .seat .av')].every((e) => !e.getAnimations().some((x) => x instanceof CSSTransition))"))  # seats slide to their new places
            bad = a.evaluate("""() => ['#deck', '#discard', '#call', '#leave', '#hand'].filter((s) => { const r = document.querySelector(s).getBoundingClientRect(); return r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.top > innerHeight - 20; })""")
            ok(not bad, f'table fits {w}x{h} {bad}')
            ok(a.evaluate("() => ['#themebtn', '#snd', '#leave', '#chatbtn'].every((s) => { const r = document.querySelector(s).getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(s); })"), f'top bar buttons can all be clicked at {w}x{h}')
            hits = a.evaluate("""() => {
              const R = (s) => [...document.querySelectorAll(s)].map((e) => [s, e.getBoundingClientRect()]);
              const hit = ([a, p], [b, q]) => p.left < q.right - 3 && q.left < p.right - 3 && p.top < q.bottom - 3 && q.top < p.bottom - 3 ? [a + ' x ' + b] : [];
              const pairs = [['.topbar', '.seat .av'], ['.topbar', '#deck'], ['#themebtn', '.seat .av'], ['#themebtn', '.seat .nm'], ['#deck', '.seat .nm'], ['#discard', '.seat .nm'], ['#deck', '#status .yt, #status .who'], ['.dock-row', '#status .yt, #status .who'], ['.dock-row', '.seat .nm']];
              return pairs.flatMap(([x, y]) => R(x).flatMap((i) => R(y).flatMap((j) => hit(i, j))));
            }""")
            ok(not hits, f'nothing overlaps at {w}x{h} {sorted(set(hits))}')
            pg.screenshot(path=os.path.join(ROOT, 'tests', f'cg-{w}.png'))
        pg.set_viewport_size({'width': 907, 'height': 510})
        a.eval_on_selector('#leave', CLICK)
        ok(wait(lambda: calls(a) == ['start', 'stop']), 'gameplayStop on leaving')

        # quick play: two strangers, then the bots way out
        a.eval_on_selector('#quick', CLICK)
        ok(wait(lambda: a.query_selector('#bots')), 'quick play lobby offers bots')
        code = rooms(a)[-1]['roomId']
        ok(a.evaluate("() => [...document.querySelectorAll('.screen .btn')].every((e) => e.scrollHeight <= e.clientHeight + 1)"), 'lobby buttons are not squashed')
        ok(rooms(a)[-1] == {'roomId': code, 'isJoinable': True, 'inviteParams': {'room': code}}, 'room reported as joinable')
        db = a.evaluate("JSON.parse(localStorage.getItem('fbmock-db'))")
        ok('crazygames' in db and 'uno-rooms' not in db and 'uno-voice' not in db, 'portal rooms are separate from hub rooms')
        ok(a.evaluate("() => [...document.querySelectorAll('.lgrid .nm')].every((e) => e.scrollWidth <= e.clientWidth) && document.querySelector('.lgrid').innerText.includes('Card.Shark_2026')"), 'CrazyGames username shown in full')
        ok(a.is_hidden('#voicebar') and a.is_hidden('#chatform'), 'no voice, no typed chat')
        _, g = opened(ctx, 'inv=' + code)
        ok(wait(lambda: a.locator('.pchip:not(.empty)').count() == 2), 'invited player joins straight away')
        ok(re.search(r'Guest\d{4}', a.inner_text('.lgrid')) is not None, 'logged-out player is a numbered guest')
        a.evaluate("""(c) => { const d = JSON.parse(localStorage.getItem('fbmock-db')); d.crazygames.rooms[c].chat = { x: { by: 'z', name: 'z', text: 'typed abuse', t: 1 } }; localStorage.setItem('fbmock-db', JSON.stringify(d)); }""", code)
        g.eval_on_selector('#quick [data-q]', CLICK)
        ok(wait(lambda: 'gg' in a.inner_text('#chatlist') or 'gg' in a.text_content('#chatlist')) and 'abuse' not in a.text_content('#chatlist'), 'only ready-made phrases are shown')
        g.eval_on_selector('#bots', CLICK)
        ok(wait(lambda: g.query_selector('.game')) and wait(lambda: a.locator('.pchip:not(.empty)').count() == 1), 'play bots instead leaves the room and starts')
        ok(calls(g)[-2:] in (['left', 'start'], ['start', 'left']), 'leftRoom and gameplayStart reported')

        # friend room from the portal UI, online leave inside the frame, join event
        _, h = opened(ctx, 'instant=1')
        ok(wait(lambda: h.query_selector('#start')), 'instant multiplayer opens a private room')
        hc = rooms(h)[-1]['roomId']
        g.evaluate('(c) => joinRoomEvent({ room: c })', hc)
        ok(wait(lambda: h.locator('.pchip:not(.empty)').count() == 2), 'join event moves a player out of a bot game into the room')
        h.eval_on_selector('#start', CLICK)
        ok(wait(lambda: g.query_selector('.game') and calls(h)[-1] in ('start', 'room') and rooms(h)[-1]['isJoinable'] is False), 'started game is not joinable')
        g.eval_on_selector('#leave', CLICK); time.sleep(0.3)
        ok(g.query_selector('.game') is not None, 'first tap on leave only warns')
        g.eval_on_selector('#leave', CLICK)
        ok(wait(lambda: g.query_selector('.home')), 'second tap leaves (no confirm box)')

        _, m = opened(ctx, 'mute=1&nochat=1')
        m.eval_on_selector('#practice', CLICK)
        ok(wait(lambda: m.text_content('#snd') == '🔇') and m.is_hidden('#chatbtn'), 'portal mute and chat-off respected')
        m.evaluate('setSettings({ muteAudio: false, disableChat: false })')
        ok(wait(lambda: m.text_content('#snd') == '🔊') and m.is_visible('#chatbtn'), 'portal settings can change during play')

        blocked = b.new_context(viewport={'width': 907, 'height': 510}); wire(blocked, sdk=False)
        _, n = opened(blocked, 'x')
        n.eval_on_selector('#practice', CLICK)
        ok(wait(lambda: n.query_selector('.game')), 'still playable when the SDK is blocked')
        b.close()
finally:
    srv.terminate()
print('page errors', errors)
print('FAILED' if fails or errors else 'ALL PASSED', fails)
sys.exit(bool(fails or errors))
