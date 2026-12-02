"""Drive the AI test instance like a phone user. usage: ai_drive.py <base-url> <shot-prefix>"""
import json, re, statistics, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path("/workspace/glacier-align-ai")
BASE = sys.argv[1].rstrip("/")
SHOT = sys.argv[2]
TOKEN = re.search(r"/p/([A-Za-z0-9_-]+)", (ROOT / "data/links.txt").read_text()).group(1)
STATE = ROOT / "data/state.json"

def st():
    return json.loads(STATE.read_text())

waits = []

def swipe(page, side):
    box = page.locator("#card").bounding_box()
    y = box["y"] + box["height"] / 2
    cx = box["x"] + box["width"] / 2
    dx = -120 if side == "left" else 120
    page.mouse.move(cx, y)
    page.mouse.down()
    for i in range(1, 7):
        page.mouse.move(cx + dx * i / 6, y)
    page.mouse.up()

def play30(page, side):
    for n in range(1, 31):
        page.wait_for_function(
            "(n)=>document.body.dataset.screen==='play' && document.body.dataset.card===String(n)",
            arg=n, timeout=15000,
        )
        page.wait_for_timeout(350)
        swipe(page, side)
        page.wait_for_function(
            "(n)=>document.body.dataset.card!==String(n) || document.body.dataset.screen!=='play'",
            arg=n, timeout=15000,
        )
    return time.time()

def words_on_page(page):
    return page.evaluate(
        """()=>[...document.querySelectorAll('#ai-words .ai-row')].map(r=>({
          word: r.querySelector('.bar-word').textContent.toLowerCase(),
          reason: r.querySelector('.ai-reason').textContent
        }))"""
    )

def hold_state(page):
    return page.evaluate(
        """() => {
          const vis = (el) => {
            if (!el || el.hidden) return false;
            const s = getComputedStyle(el);
            if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          const result = document.getElementById('screen-result');
          const words = document.getElementById('ai-words');
          const plaque = document.getElementById('plaque');
          const def = document.getElementById('def-body');
          return {
            screen: document.body.dataset.screen,
            ai: document.body.dataset.ai,
            resultHidden: !result || result.hidden,
            resultVisible: vis(result),
            wordCount: words ? words.querySelectorAll('.ai-row, .bar-word').length : 0,
            plaqueVisible: vis(plaque),
            def: def ? def.textContent.trim() : '',
            holdVisible: vis(document.getElementById('screen-ai')),
            holdLine: (document.getElementById('ai-hold-line') || {}).textContent || '',
            errorVisible: vis(document.getElementById('ai-hold-error')),
            retryVisible: vis(document.getElementById('ai-retry')),
          };
        }"""
    )

def assert_no_results(page, label):
    data = hold_state(page)
    problems = []
    if data["screen"] != "ai":
        problems.append("screen=" + data["screen"])
    if data["resultVisible"] or not data["resultHidden"]:
        problems.append("results page visible")
    if data["wordCount"] != 0:
        problems.append("word rows present: " + str(data["wordCount"]))
    if data["plaqueVisible"]:
        problems.append("plaque visible")
    if data["def"]:
        problems.append("definition present: " + data["def"])
    if not data["holdVisible"] and data["ai"] != "error":
        # error still uses the hold screen
        if not data["holdVisible"]:
            problems.append("hold screen not visible")
    if data["ai"] == "pending" and (data["errorVisible"] or not data["holdLine"]):
        if data["errorVisible"]:
            problems.append("error shown while pending")
    if problems:
        raise AssertionError("[" + label + "] results leaked during wait: " + "; ".join(problems) + " " + json.dumps(data))
    print(f"[{label}] no results during wait; line={data['holdLine']!r} ai={data['ai']}")
    return data

def wait_hold(page, timeout=20000):
    page.wait_for_function("()=>document.body.dataset.screen==='ai'", timeout=timeout)

def wait_done(page, t0, label):
    page.wait_for_function("()=>document.body.dataset.screen==='result' && document.body.dataset.ai==='done'", timeout=240000)
    page.wait_for_function("()=>document.querySelectorAll('#ai-words .ai-row').length===5", timeout=8000)
    page.wait_for_function("()=>document.getElementById('def-body').dataset.reveal==='done'", timeout=8000)
    secs = time.time() - t0
    banner = page.evaluate("document.getElementById('def').textContent").strip()
    # results should now be visible, hold hidden
    data = page.evaluate(
        """() => ({
          screen: document.body.dataset.screen,
          holdHidden: document.getElementById('screen-ai').hidden,
          resultHidden: document.getElementById('screen-result').hidden,
          words: document.querySelectorAll('#ai-words .ai-row').length
        })"""
    )
    if data["holdHidden"] is False or data["resultHidden"] or data["words"] != 5:
        raise AssertionError("[" + label + "] reveal incomplete " + json.dumps(data))
    print(f"[{label}] revealed after {secs:.1f}s; banner: {banner}")
    return secs

def start_if_needed(page):
    page.wait_for_function("()=>['start','play'].includes(document.body.dataset.screen)", timeout=15000)
    if page.evaluate("document.body.dataset.screen") == "start":
        page.click("#start-round1")

def play_again(page):
    page.click("#play-again")
    page.wait_for_function("()=>!document.getElementById('replay-sheet').hidden", timeout=5000)
    page.wait_for_timeout(300)
    page.click("#replay-yes")
    page.wait_for_function("()=>document.body.dataset.screen==='start'", timeout=15000)

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.on(
        "response",
        lambda r: errs.append(f"{r.status} {r.request.method} {r.url.split('/api/')[-1]}")
        if "/api/" in r.url and r.status >= 400
        else None,
    )
    page.goto(f"{BASE}/p/{TOKEN}", wait_until="networkidle")
    out = {}

    # 1. all-left: loader mid-wait (2 frames) + reload during wait + reveal
    start_if_needed(page)
    t0 = play30(page, "left")
    wait_hold(page)
    assert_no_results(page, "run1-left-wait")
    page.wait_for_timeout(3500)
    assert_no_results(page, "run1-left-frame1")
    page.screenshot(path=f"{SHOT}-1-loader-a.png", full_page=True)
    page.wait_for_timeout(3000)
    assert_no_results(page, "run1-left-frame2")
    page.screenshot(path=f"{SHOT}-1-loader-b.png", full_page=True)

    # reload while the job is still pending
    page.reload(wait_until="networkidle")
    wait_hold(page)
    assert_no_results(page, "reload-during-wait")
    page.screenshot(path=f"{SHOT}-2-reload-pending.png", full_page=True)
    waits.append(wait_done(page, t0, "run1-left-reveal"))
    out["left"] = words_on_page(page)
    page.wait_for_timeout(900)
    page.screenshot(path=f"{SHOT}-3-reveal-left.png", full_page=True)

    # reload after done should keep the filled results (not the loader)
    page.reload(wait_until="networkidle")
    wait_done(page, time.time(), "reload-done")
    assert words_on_page(page) == out["left"]
    print("[reload-done] same result: True")

    # 2. Play again -> all-right
    play_again(page)
    start_if_needed(page)
    t0 = play30(page, "right")
    wait_hold(page)
    assert_no_results(page, "run2-right-wait")
    waits.append(wait_done(page, t0, "run2-right-reveal"))
    out["right"] = words_on_page(page)
    page.wait_for_timeout(900)
    page.screenshot(path=f"{SHOT}-4-reveal-right.png", full_page=True)
    hist = st()["pickHistory"]["crow-test"]
    print(
        "[play again] history entries:",
        len(hist),
        "last entry has ai:",
        bool(hist[-1].get("ai")),
        "backed-up words == run1:",
        [w["word"] for w in hist[-1]["ai"]["words"]] == [w["word"] for w in out["left"]],
    )
    print(
        "[compare] left vs right overlap:",
        sorted(set(w["word"] for w in out["left"]) & set(w["word"] for w in out["right"])),
    )

    # 3. forced-failure Try again, on the branded hold screen
    play_again(page)
    (ROOT / "data/ai-fail-next").write_text("1")
    start_if_needed(page)
    t0 = play30(page, "left")
    wait_hold(page)
    page.wait_for_function("()=>document.body.dataset.ai==='error'", timeout=20000)
    err = hold_state(page)
    if err["screen"] != "ai" or err["resultVisible"] or err["wordCount"] or not err["retryVisible"] or not err["errorVisible"]:
        raise AssertionError("error path did not stay on hold screen " + json.dumps(err))
    print("[run3-forced-fail] hold error visible, results hidden; text=", page.inner_text("#ai-hold-error-text"))
    page.screenshot(path=f"{SHOT}-5-error.png", full_page=True)
    t1 = time.time()
    page.click("#ai-retry")
    page.wait_for_function("()=>document.body.dataset.ai==='pending'", timeout=10000)
    wait_hold(page)
    assert_no_results(page, "run3-retry-wait")
    waits.append(wait_done(page, t1, "run3-retry-reveal"))
    out["retry"] = words_on_page(page)
    page.wait_for_timeout(900)
    page.screenshot(path=f"{SHOT}-6-retry-done.png", full_page=True)

    print("WAITS", [round(w, 1) for w in waits], "p50", round(statistics.median(waits), 1), "max", round(max(waits), 1))
    print("RESULTS", json.dumps(out, indent=1))
    print("errors/4xx:", errs)
    b.close()
