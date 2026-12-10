"""Browser playthrough focused on doubles + stacking. Run: python3 tests/ui3.py"""
import subprocess, sys, time, os
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tests')
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8766', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
errors, seen = [], {'select': 0, 'multi': 0, 'stack_me': 0, 'stacked_by_me': 0, 'took': 0, 'rounds': 0}
JS_CLICK = 'e => e.click()'

def shot(pg, name):
    pg.screenshot(path=os.path.join(OUT, f'v4-{name}.png'))

try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for label, vp in [('desktop', {'width': 1366, 'height': 820}), ('mobile', {'width': 390, 'height': 844})]:
            pg = b.new_page(viewport=vp)
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.add_init_script("localStorage.setItem('lc-bots','5'); localStorage.setItem('lc-mute','1'); localStorage.removeItem('lc-rules')")
            pg.goto('http://localhost:8766/')
            time.sleep(0.6)
            if label == 'desktop':
                shot(pg, 'home-rules')
            pg.fill('#name', 'Priya')
            pg.click('#practice')
            time.sleep(2.5)
            t0 = time.time(); shots = set()
            while time.time() - t0 < 220 and (len(shots) < 3 or seen['rounds'] < 2):
                if pg.query_selector('#again'):
                    seen['rounds'] += 1
                    if seen['rounds'] >= 4: break
                    pg.eval_on_selector('#again', JS_CLICK); time.sleep(2.5); continue
                if pg.is_visible('#picker'):
                    pg.click('.wq.g'); continue
                if pg.query_selector('#call:not([disabled])'):
                    pg.eval_on_selector('#call', JS_CLICK); time.sleep(0.2); continue
                badge = pg.query_selector('#stackbadge:not([hidden])')
                my_turn = pg.query_selector('.status .yt') is not None
                if badge and my_turn:
                    seen['stack_me'] += 1
                    if f'{label}-stack' not in shots:
                        time.sleep(0.9); shot(pg, f'{label}-stack'); shots.add(f'{label}-stack')
                    c = pg.query_selector('.hand .card.playable')
                    if c:
                        seen['stacked_by_me'] += 1; c.evaluate(JS_CLICK); time.sleep(0.4); continue
                    pg.eval_on_selector('#deck', JS_CLICK); seen['took'] += 1; time.sleep(0.6); continue
                c = pg.query_selector('.hand .card.playable')
                if c:
                    c.evaluate(JS_CLICK); time.sleep(0.25)
                    if pg.is_visible('#selbar'):
                        seen['select'] += 1
                        for a in pg.query_selector_all('.hand .card.addable'):
                            a.evaluate(JS_CLICK); time.sleep(0.15)
                        if f'{label}-select' not in shots:
                            time.sleep(0.5); shot(pg, f'{label}-select'); shots.add(f'{label}-select')
                        pg.eval_on_selector('#selplay', JS_CLICK); seen['multi'] += 1
                        if f'{label}-combo' not in shots:
                            time.sleep(0.55); shot(pg, f'{label}-combo'); shots.add(f'{label}-combo')
                    time.sleep(0.3); continue
                if pg.is_visible('#pass'):
                    pg.eval_on_selector('#pass', JS_CLICK); continue
                if pg.query_selector('#deck.can'):
                    pg.eval_on_selector('#deck', JS_CLICK); time.sleep(0.3); continue
                time.sleep(0.2)
            print(label, 'shots', sorted(shots))
        b.close()
finally:
    srv.terminate()
print(seen)
print('errors', errors)
