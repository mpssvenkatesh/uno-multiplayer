"""Real WebRTC audio between 3 browser tabs (fake mic). Run: python3 tests/voice_test.py"""
import subprocess, sys, time, os, json
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8768', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1); errors = []
def ok(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: errors.append(m)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        ctx = b.new_context()
        ctx.grant_permissions(['microphone'])
        pages = {}
        for pid in ['pA', 'pB', 'pC']:
            pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.goto(f'http://localhost:8768/tests/voice-test.html?id={pid}'); time.sleep(0.4)
            pages[pid] = pg
        for pid in ['pA', 'pB', 'pC']:
            pages[pid].evaluate('voice.join()'); time.sleep(0.6)
        deadline = time.time() + 15
        while time.time() < deadline:
            s = {k: v.evaluate('snap()') for k, v in pages.items()}
            if all(len([c for c in (x['conn'] or {}).values() if c == 'connected']) == 2 for x in s.values()): break
            time.sleep(0.5)
        for k, x in s.items(): print(k, json.dumps(x))
        ok(all(x['members'] == ['pA', 'pB', 'pC'] for x in s.values()), 'everyone sees 3 voice members')
        ok(all(len([c for c in x['conn'].values() if c == 'connected']) == 2 for x in s.values()), 'full mesh: each tab connected to the other 2')
        time.sleep(4)
        heard = set()
        for _ in range(30):
            for k, v in pages.items():
                heard |= {(k, x) for x in v.evaluate('snap()')['speaking'] if x != k}
            time.sleep(0.2)
        ok(len({h for _, h in heard}) == 3, f'remote audio detected for all 3 speakers ({sorted(heard)[:6]}...)')
        bw = pages['pA'].evaluate('kbps(4000)')
        print('   bandwidth:', bw)
        ok(bw['dtx'] and bw['streams'] == 2 and 0 < bw['kbpsPerStream'] <= 36, f"each voice stream is light ({bw['kbpsPerStream']} kbps, was ~40-50 by default)")
        pages['pB'].evaluate('voice.setMuted(true)'); time.sleep(1.5)
        ok(pages['pA'].evaluate('snap()')['conn'].get('pB') == 'connected', 'mute keeps connection')
        heardB = False
        for _ in range(20):
            heardB |= 'pB' in pages['pA'].evaluate('snap()')['speaking']; time.sleep(0.2)
        ok(not heardB, 'muted player is silent')
        pages['pC'].evaluate('voice.leave()'); time.sleep(1.5)
        sa = pages['pA'].evaluate('snap()')
        ok(sa['members'] == ['pA', 'pB'] and 'pC' not in sa['conn'], 'leaving removes the peer')
        pages['pC'].evaluate('voice.join()')
        deadline = time.time() + 10
        while time.time() < deadline:
            if pages['pA'].evaluate('snap()')['conn'].get('pC') == 'connected': break
            time.sleep(0.5)
        ok(pages['pA'].evaluate('snap()')['conn'].get('pC') == 'connected', 'rejoining reconnects')
        # unreachable player: every ICE candidate between pD and pE is lost
        ctx2 = b.new_context(); ctx2.grant_permissions(['microphone'])
        d = ctx2.new_page(); d.goto('http://localhost:8768/tests/voice-test.html?id=pD&dropIceTo=pE'); time.sleep(0.3)
        e = ctx2.new_page(); e.goto('http://localhost:8768/tests/voice-test.html?id=pE&dropIceTo=pD'); time.sleep(0.3)
        d.evaluate('voice.join()'); time.sleep(0.5); e.evaluate('voice.join()')
        t0 = time.time()
        while time.time() - t0 < 130 and 'pE' not in d.evaluate('peerFails'): time.sleep(1)
        ok(d.evaluate('snap()')['conn'].get('pE') == 'failed' and 'pE' in d.evaluate('peerFails'), f'unreachable player marked failed after retries ({time.time()-t0:.0f}s)')
        b.close()
finally:
    srv.terminate()
print('errors', errors)
