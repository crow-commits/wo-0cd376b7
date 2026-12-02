"""Drive the AI test instance like a phone user. usage: ai_drive.py <base-url> <shot-prefix>"""
import json, re, statistics, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path("/workspace/glacier-align-ai")
BASE = sys.argv[1].rstrip("/")
SHOT = sys.argv[2]
TOKEN = re.search(r"/p/([A-Za-z0-9_-]+)", (ROOT / "data/links.txt").read_text()).group(1)
STATE = ROOT / "data/state.json"
def st(): return json.loads(STATE.read_text())
waits = []

def swipe(page, side):
    box = page.locator("#card").bounding_box()
    y = box["y"] + box["height"] / 2; cx = box["x"] + box["width"] / 2
    dx = -120 if side == "left" else 120
    page.mouse.move(cx, y); page.mouse.down()
    for i in range(1, 7): page.mouse.move(cx + dx * i / 6, y)
    page.mouse.up()

def play30(page, side):
    for n in range(1, 31):
        page.wait_for_function("(n)=>document.body.dataset.screen==='play' && document.body.dataset.card===String(n)", arg=n, timeout=15000)
        page.wait_for_timeout(350)
        swipe(page, side)
        page.wait_for_function("(n)=>document.body.dataset.card!==String(n) || document.body.dataset.screen!=='play'", arg=n, timeout=15000)
    return time.time()

def words_on_page(page):
    return page.evaluate("""()=>[...document.querySelectorAll('#ai-words .ai-row')].map(r=>({word:r.querySelector('.bar-word').textContent.toLowerCase(), reason:r.querySelector('.ai-reason').textContent}))""")

def wait_done(page, t0, label, expect="done"):
    page.wait_for_function("()=>document.body.dataset.screen==='result'", timeout=15000)
    page.wait_for_function("(s)=>document.body.dataset.ai===s", arg=expect, timeout=240000)
    if expect == "done":
        page.wait_for_function("()=>document.getElementById('def-body').dataset.reveal==='done'", timeout=15000)
    secs = time.time() - t0
    print(f"[{label}] ai={expect} after {secs:.1f}s; banner: {page.evaluate('document.getElementById(\"def\").textContent').strip()}")
    return secs

def start_if_needed(page):
    page.wait_for_function("()=>['start','play'].includes(document.body.dataset.screen)", timeout=15000)
    if page.evaluate("document.body.dataset.screen") == "start": page.click("#start-round1")

def play_again(page):
    page.click("#play-again")
    page.wait_for_function("()=>!document.getElementById('replay-sheet').hidden", timeout=5000)
    page.wait_for_timeout(300)
    page.click("#replay-yes")
    page.wait_for_function("()=>document.body.dataset.screen==='start'", timeout=15000)

def run(page, i, side, shot_loading=False):
    start_if_needed(page)
    t0 = play30(page, side)
    if shot_loading:
        page.wait_for_function("()=>document.body.dataset.ai==='pending'", timeout=15000)
        page.wait_for_timeout(4000)
        page.screenshot(path=f"{SHOT}-{i}-{side}-loading.png", full_page=True)
    return t0

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.on("response", lambda r: errs.append(f"{r.status} {r.request.method} {r.url.split('/api/')[-1]}") if "/api/" in r.url and r.status >= 400 else None)
    page.goto(f"{BASE}/p/{TOKEN}", wait_until="networkidle")
    out = {}
    # 1. all-left
    t0 = run(page, 1, "left", shot_loading=True)
    waits.append(wait_done(page, t0, "run1-left"))
    out["left"] = words_on_page(page); page.screenshot(path=f"{SHOT}-1-left.png", full_page=True)
    # 2. reload persistence
    page.reload(wait_until="networkidle"); wait_done(page, time.time(), "reload")
    again = words_on_page(page); page.screenshot(path=f"{SHOT}-2-left-reloaded.png", full_page=True)
    print("[reload] same result:", again == out["left"])
    # 3. Play again -> all-right, fresh result; old result backed up in history
    play_again(page)
    t0 = run(page, 3, "right")
    waits.append(wait_done(page, t0, "run3-right"))
    out["right"] = words_on_page(page); page.screenshot(path=f"{SHOT}-3-right.png", full_page=True)
    hist = st()["pickHistory"]["crow-test"]
    print("[play again] history entries:", len(hist), "last entry has ai:", bool(hist[-1].get("ai")),
          "backed-up words == run1:", [w["word"] for w in hist[-1]["ai"]["words"]] == [w["word"] for w in out["left"]])
    print("[compare] left vs right overlap:", sorted(set(w["word"] for w in out["left"]) & set(w["word"] for w in out["right"])))
    # 4. retry path: force the next AI job to fail (test hook), then tap Try again
    play_again(page)
    (ROOT / "data/ai-fail-next").write_text("1")
    t0 = run(page, 4, "left")
    wait_done(page, t0, "run4-left-forced-fail", expect="error")
    page.screenshot(path=f"{SHOT}-4-error.png", full_page=True)
    t1 = time.time(); page.click("#ai-retry")
    page.wait_for_function("()=>document.body.dataset.ai==='pending'", timeout=10000)
    waits.append(wait_done(page, t1, "run4-retry"))
    out["retry"] = words_on_page(page); page.screenshot(path=f"{SHOT}-5-retry-done.png", full_page=True)
    # 5. one more all-right run for timing
    play_again(page)
    t0 = run(page, 6, "right")
    waits.append(wait_done(page, t0, "run6-right"))
    out["right2"] = words_on_page(page); page.screenshot(path=f"{SHOT}-6-right.png", full_page=True)
    print("WAITS", [round(w, 1) for w in waits], "p50", round(statistics.median(waits), 1), "max", round(max(waits), 1))
    print("RESULTS", json.dumps(out, indent=1))
    print("errors/4xx:", errs)
    b.close()
