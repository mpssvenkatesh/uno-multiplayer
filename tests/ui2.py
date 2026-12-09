import subprocess, time, sys
from playwright.sync_api import sync_playwright

srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8765', '-d', '.'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
errors = []
bots = sys.argv[1] if len(sys.argv) > 1 else '14'
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for label, vp in [('desktop', {'width': 1366, 'height': 820}), ('mobile', {'width': 390, 'height': 844})]:
            pg = b.new_page(viewport=vp)
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('console', lambda m: m.type == 'error' and 'fonts.g' not in m.text and errors.append(m.text))
            pg.add_init_script(f"localStorage.setItem('lc-bots','{bots}'); localStorage.setItem('lc-mute','1')")
            pg.goto('http://localhost:8765/')
            time.sleep(0.8)
            pg.screenshot(path=f'tests/v3-{label}-home.png')
            pg.fill('#name', 'Priya')
            pg.click('#practice')
            time.sleep(0.6)
            pg.screenshot(path=f'tests/v3-{label}-deal.png')
            time.sleep(2.2)
            pg.screenshot(path=f'tests/v3-{label}-game.png')
            t0 = time.time(); my_moves = 0; shot_picker = False; shot_mid = False
            while time.time() - t0 < 300:
                if pg.query_selector('#again'):
                    break
                if pg.is_visible('#picker'):
                    if not shot_picker:
                        time.sleep(0.5); pg.screenshot(path=f'tests/v3-{label}-picker.png'); shot_picker = True
                    pg.click('.wq.b'); continue
                if pg.query_selector('#call:not([disabled])'):
                    pg.eval_on_selector('#call', 'b => b.click()'); time.sleep(0.3); continue
                c = pg.query_selector('.hand .card.playable')
                if c and label == 'desktop' and not shot_mid:
                    c.hover(); time.sleep(0.3)
                    pg.mouse.move(*(lambda b: (b['x'] + b['width'] * 0.8, b['y'] + b['height'] * 0.25))(c.bounding_box()))
                    time.sleep(0.3); pg.screenshot(path='tests/v3-desktop-tilt.png')
                if c:
                    c.evaluate('e => e.click()'); my_moves += 1; time.sleep(0.15)
                    if my_moves == 2 and not shot_mid:
                        time.sleep(0.2); pg.screenshot(path=f'tests/v3-{label}-mid.png'); shot_mid = True
                    continue
                if pg.is_visible('#pass'):
                    pg.click('#pass'); continue
                d = pg.query_selector('#deck.can')
                if d:
                    d.evaluate('e => e.click()'); my_moves += 1; time.sleep(0.3); continue
                time.sleep(0.2)
            time.sleep(1.5)
            pg.screenshot(path=f'tests/v3-{label}-end.png')
            print(label, 'my moves', my_moves, 'finished', bool(pg.query_selector('#again')))
            if label == 'desktop':
                pg.click('#again'); time.sleep(3)
                print('restart ok', pg.query_selector('#again') is None, len(pg.query_selector_all('.hand .card')))
        b.close()
finally:
    srv.terminate()
print('errors', errors)
