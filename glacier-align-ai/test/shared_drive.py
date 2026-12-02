"""Public shared-link tests. PINs are read from the private data/pins.txt file and never printed.
usage: python3 test/shared_drive.py <base-url> <shot-prefix>
"""
import json, re, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path("/workspace/glacier-align-ai")
BASE = sys.argv[1].rstrip("/")
SHOT = sys.argv[2]
STATE = ROOT / "data/state.json"

def pins():
    out = {}
    for line in (ROOT / "data/pins.txt").read_text().splitlines():
        m = re.search(r"\(([^)]+)\)\s+(\d{4})", line)
        if m:
            out[m.group(1)] = m.group(2)
            continue
        m = re.search(r"^(Jordan|Coby)\s+(\d{4})", line)
        if m:
            out[m.group(1).lower()] = m.group(2)
    return out

def st():
    return json.loads(STATE.read_text())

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

def wait_who(page):
    page.wait_for_function("()=>document.body.dataset.screen==='who'", timeout=15000)

def wait_pin(page):
    page.wait_for_function("()=>document.body.dataset.screen==='pin'", timeout=10000)

def pick_name(page, name):
    page.locator("button.who-btn", has_text=name).click()
    wait_pin(page)

def enter_pin(page, code):
    for ch in code:
        page.locator(f'#pin-pad button[data-k="{ch}"]').click()
        page.wait_for_timeout(80)

def play_cards(page, side, start, end):
    for n in range(start, end + 1):
        page.wait_for_function(
            "(n)=>document.body.dataset.screen==='play' && document.body.dataset.card===String(n)",
            arg=n, timeout=15000,
        )
        page.wait_for_timeout(300)
        swipe(page, side)
        page.wait_for_function(
            "(n)=>document.body.dataset.card!==String(n) || document.body.dataset.screen!=='play'",
            arg=n, timeout=15000,
        )

def after_pin_game(page, timeout=20000):
    page.wait_for_function(
        "()=>['start','play','result','ai'].includes(document.body.dataset.screen)",
        timeout=timeout,
    )

def start_round_if_needed(page):
    after_pin_game(page)
    if page.evaluate("document.body.dataset.screen") == "start":
        page.click("#start-round1")
        page.wait_for_function("()=>document.body.dataset.screen==='play'", timeout=10000)

def switch(page):
    page.locator("#switch-player").click()
    wait_who(page)

CODES = pins()

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))

    # 1. Name picker
    page.goto(BASE + "/", wait_until="networkidle")
    wait_who(page)
    names = page.evaluate("()=>[...document.querySelectorAll('.who-btn')].map(b=>b.textContent)")
    assert names == ["Crow", "Jordan", "Coby"], names
    page.wait_for_timeout(400)
    page.screenshot(path=f"{SHOT}-1-picker.png", full_page=True)
    print("[picker] names", names)

    # 2. Wrong PIN
    pick_name(page, "Jordan")
    enter_pin(page, "0000")
    page.wait_for_function("()=>document.getElementById('pin-msg').textContent.trim()==='Wrong PIN'", timeout=10000)
    print("[wrong pin] message =", page.inner_text("#pin-msg"))
    page.screenshot(path=f"{SHOT}-2-wrong-pin.png", full_page=True)

    # 3. Correct Jordan PIN, a few cards, reload resumes
    enter_pin(page, CODES["jordan"])
    start_round_if_needed(page)
    play_cards(page, "left", 1, 3)
    page.wait_for_function("()=>document.body.dataset.card==='4'", timeout=10000)
    print("[jordan] after 3 cards, card=", page.evaluate("document.body.dataset.card"), "picks", len(st()["picks"]["jordan"]))
    page.reload(wait_until="networkidle")
    page.wait_for_function("()=>document.body.dataset.screen==='play' && document.body.dataset.card==='4'", timeout=15000)
    assert len(st()["picks"]["jordan"]) == 3
    page.wait_for_timeout(400)
    page.screenshot(path=f"{SHOT}-3-jordan-resumed.png", full_page=True)
    print("[reload] resumed as Jordan on card 4")

    # 4. Switch requires PIN again
    switch(page)
    pick_name(page, "Jordan")
    assert page.evaluate("document.body.dataset.screen") == "pin"
    print("[switch] Jordan asks for a PIN again")

    # 5. Coby is fresh at card 1, separate from Jordan
    page.click("#pin-back")
    wait_who(page)
    pick_name(page, "Coby")
    enter_pin(page, CODES["coby"])
    start_round_if_needed(page)
    page.wait_for_function("()=>document.body.dataset.screen==='play' && document.body.dataset.card==='1'", timeout=15000)
    coby_picks = len(st()["picks"]["coby"])
    jordan_picks = len(st()["picks"]["jordan"])
    print("[coby] card 1, coby picks", coby_picks, "jordan still", jordan_picks)
    assert coby_picks == 0 and jordan_picks == 3

    # 6. Crow sees his finished result
    switch(page)
    pick_name(page, "Crow")
    enter_pin(page, CODES["crow-test"])
    after_pin_game(page)
    page.wait_for_function("()=>document.body.dataset.screen==='result' && document.body.dataset.ai==='done'", timeout=20000)
    page.wait_for_function("()=>document.querySelectorAll('#ai-words .ai-row').length===5", timeout=8000)
    words = page.evaluate("()=>[...document.querySelectorAll('#ai-words .bar-word')].map(n=>n.textContent)")
    play_again = page.evaluate("!document.getElementById('play-again').hidden")
    print("[crow] result words", words, "play-again visible", play_again)
    assert play_again is True
    assert len(words) == 5
    page.wait_for_timeout(400)
    page.screenshot(path=f"{SHOT}-4-crow-result.png", full_page=True)

    # 7. Lockout on Coby with non-matching codes, then clear
    switch(page)
    pick_name(page, "Coby")
    for i, code in enumerate(["0000", "1111", "2222", "9999", "8888"], 1):
        enter_pin(page, code)
        if i < 5:
            page.wait_for_function("()=>document.getElementById('pin-msg').textContent.trim()==='Wrong PIN'", timeout=10000)
            print(f"[lockout] try {i} wrong")
        else:
            page.wait_for_function("()=>/Too many tries/.test(document.getElementById('pin-msg').textContent)", timeout=10000)
            print("[lockout] triggered:", page.inner_text("#pin-msg"))
    page.screenshot(path=f"{SHOT}-5-lockout.png", full_page=True)
    # clear lockout in state (server rereads state on each request)
    data = st()
    data["pinLock"] = {}
    STATE.write_text(json.dumps(data, indent=2) + "\n")
    page.click("#pin-back")
    wait_who(page)
    pick_name(page, "Coby")
    enter_pin(page, CODES["coby"])
    start_round_if_needed(page)
    page.wait_for_function("()=>document.body.dataset.screen==='play' && document.body.dataset.card==='1'", timeout=15000)
    print("[lockout] cleared; Coby can enter again at card 1")

    # 8. Finish Jordan's remaining 27 cards and confirm results
    switch(page)
    pick_name(page, "Jordan")
    enter_pin(page, CODES["jordan"])
    after_pin_game(page)
    page.wait_for_function("()=>document.body.dataset.screen==='play' && document.body.dataset.card==='4'", timeout=15000)
    t0 = time.time()
    play_cards(page, "left", 4, 30)
    page.wait_for_function("()=>document.body.dataset.screen==='ai' || document.body.dataset.screen==='result'", timeout=20000)
    page.wait_for_function("()=>document.body.dataset.screen==='result' && document.body.dataset.ai==='done'", timeout=240000)
    page.wait_for_function("()=>document.querySelectorAll('#ai-words .ai-row').length===5", timeout=8000)
    jwords = page.evaluate("()=>[...document.querySelectorAll('#ai-words .bar-word')].map(n=>n.textContent)")
    jagain = page.evaluate("document.getElementById('play-again').hidden")
    print(f"[jordan full] results in {time.time()-t0:.1f}s words={jwords} play-again hidden={jagain}")
    assert jagain is True
    page.wait_for_timeout(800)
    page.screenshot(path=f"{SHOT}-6-jordan-results.png", full_page=True)

    print("pageerrors:", errs)
    assert not errs
    b.close()
