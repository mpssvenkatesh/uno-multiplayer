"""Chat smoke test in practice mode. Run: python3 tests/ui_chat.py"""
import subprocess, sys, time, os
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8767', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1); errors = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for label, vp in [('desktop', {'width': 1366, 'height': 820}), ('mobile', {'width': 390, 'height': 844})]:
            pg = b.new_page(viewport=vp)
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.add_init_script("localStorage.setItem('lc-bots','5'); localStorage.setItem('lc-mute','1'); Math.random = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();")
            pg.goto('http://localhost:8767/'); time.sleep(0.5)
            assert not pg.is_visible('#chatbtn'), 'chat hidden on home'
            pg.fill('#name', 'Priya'); pg.click('#practice'); time.sleep(2.6)
            pg.click('#chatbtn'); time.sleep(0.5)
            pg.fill('#chatin', 'hello everyone, ready to lose? 😎'); pg.press('#chatin', 'Enter'); time.sleep(0.8)
            pg.click('#quick [data-q="gg 🤝"]'); time.sleep(0.7)
            pg.fill('#chatin', '<b>not bold</b>'); pg.press('#chatin', 'Enter'); time.sleep(3)
            n = len(pg.query_selector_all('#chatlist .msg'))
            bold = pg.query_selector('#chatlist b:text("not bold")')
            pg.screenshot(path=os.path.join(ROOT, 'tests', f'v5-{label}-chat.png'))
            pg.click('#chatclose'); time.sleep(0.6)
            # bot replies while closed should bump unread
            pg.evaluate("() => { for (let i=0;i<4;i++) {} }")
            print(label, 'messages', n, 'html-escaped', bold is None, 'unread visible', pg.is_visible('#unread'))
            # force a bot message while panel closed
            pg.fill('#chatin', 'x') if pg.is_visible('#chatin') else None
            pg.screenshot(path=os.path.join(ROOT, 'tests', f'v5-{label}-closed.png'))
        b.close()
finally:
    srv.terminate()
print('errors', errors)
