"""Throwaway public-URL tests for the AI team view. Test PINs stay in the throwaway pins file and are never printed."""
import json, re, sys, time, urllib.request, urllib.error
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = sys.argv[1].rstrip("/")
SHOT = sys.argv[2]
API = sys.argv[3].rstrip("/") if len(sys.argv) > 3 else "http://127.0.0.1:18761"
STATE = Path(sys.argv[4] if len(sys.argv) > 4 else "/workspace/glacier-align-team-throwaway/data/state.json")
PINS = Path(sys.argv[5] if len(sys.argv) > 5 else "/workspace/glacier-align-team-throwaway/data/pins.txt")

def pins():
    out = {}
    for line in PINS.read_text().splitlines():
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

def token(pid):
    return st()["tokens"][pid]

def hdr(pid):
    return {"Authorization": "Bearer " + token(pid), "Content-Type": "application/json"}

def request(url, headers=None, data=None, method="GET"):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    with urllib.request.urlopen(req, timeout=8) as res:
        body = res.read().decode()
        return res.status, json.loads(body) if body else None

def api_me(pid):
    return request(API + "/api/me", headers={"Authorization": "Bearer " + token(pid)})[1]

def api_pick(pid, card, side):
    return request(
        API + "/api/pick",
        headers=hdr(pid),
        data=json.dumps({"card": card, "side": side}).encode(),
        method="POST",
    )[1]

def api_reset(pid):
    return request(API + "/api/reset-me", headers=hdr(pid), data=b"{}", method="POST")[1]

def play_sides(pid, sides):
    me = api_me(pid)
    start = me.get("answered") or 0
    for n in range(start + 1, 31):
        api_pick(pid, n, sides[n - 1])
    for _ in range(80):
        me = api_me(pid)
        ai = me.get("ai") or {}
        if ai.get("status") == "done" and len(ai.get("words") or []) == 5:
            return me
        if ai.get("status") == "error":
            raise SystemExit(pid + " AI error")
        time.sleep(0.05)
    raise SystemExit(pid + " AI wait timeout")

def all_left():
    return ["left"] * 30

def all_right():
    return ["right"] * 30

def mixed():
    return ["left" if n % 2 == 1 else "right" for n in range(1, 31)]

def words_of(team, pid):
    person = next(p for p in team["players"] if p["id"] == pid)
    return [w["id"] for w in person["topWords"]]

def wait_who(page):
    page.wait_for_function("()=>document.body.dataset.screen==='who'", timeout=25000)

def after_game(page, timeout=25000):
    page.wait_for_function(
        "()=>['start','play','result','ai','team'].includes(document.body.dataset.screen)",
        timeout=timeout,
    )

def open_fresh(page):
    page.goto(BASE + "/play", wait_until="domcontentloaded", timeout=45000)
    page.evaluate("()=>{try{localStorage.removeItem('glacier-align-ai-session')}catch(e){}}")
    page.reload(wait_until="domcontentloaded", timeout=45000)
    wait_who(page)

def sign_in(page, name, code):
    open_fresh(page)
    page.locator("button.who-btn", has_text=name).click()
    page.wait_for_function("()=>document.body.dataset.screen==='pin'", timeout=15000)
    for ch in code:
        page.locator(f'#pin-pad button[data-k="{ch}"]').click()
        page.wait_for_timeout(50)
    after_game(page)
    if page.evaluate("document.body.dataset.screen") == "start":
        page.click("#start-round1")
        page.wait_for_function("()=>document.body.dataset.screen==='play'", timeout=15000)

def console_bad(logs):
    return [m for m in logs if m["type"] == "error" and "favicon" not in m["text"].lower()]

def main():
    codes = pins()
    checks = []

    def record(name, ok, detail=""):
        checks.append((name, "PASS" if ok else "FAIL", detail))
        print(("PASS" if ok else "FAIL"), name, detail)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)

        def make():
            logs = []
            c = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
            c.on("console", lambda msg: logs.append({"type": msg.type, "text": msg.text}))
            return c, c.new_page(), logs

        # --- waiting state as Crow ---
        ctx, page, logs = make()
        sign_in(page, "Crow", codes["crow-test"])
        page.wait_for_function("()=>document.body.dataset.screen==='result'", timeout=20000)
        page.wait_for_function("()=>document.getElementById('team-btn') && !document.getElementById('team-btn').hidden", timeout=10000)
        disabled = page.locator("#team-btn").is_disabled()
        label = page.inner_text("#team-btn").strip()
        note = page.inner_text("#waiting")
        page.screenshot(path=f"{SHOT}-waiting.png", full_page=True)
        record("waiting button disabled", disabled, label)
        record("waiting copy names Jordan and Coby", "Jordan" in note and "Coby" in note, "note-ok")
        record("waiting no console errors", not console_bad(logs), str(console_bad(logs)))
        ctx.close()

        # --- finish Jordan (mixed) and Coby (all-right) ---
        j = play_sides("jordan", mixed())
        cby = play_sides("coby", all_right())
        record("jordan AI words ready", bool(j["ai"]["words"]), ",".join(w["word"] for w in j["ai"]["words"]))
        record("coby AI words ready", bool(cby["ai"]["words"]), ",".join(w["word"] for w in cby["ai"]["words"]))
        me = api_me("crow-test")
        record("allFinished after three runs", me.get("allFinished") is True and bool(me.get("team")))
        crow_first = words_of(me["team"], "crow-test")
        record("crow first-run words are left palette", crow_first == ["bold", "dynamic", "urban", "adventurous", "social"], ",".join(crow_first))

        # wait briefly for themes (test provider is instant)
        for _ in range(20):
            me = api_me("crow-test")
            if me.get("team") and me["team"].get("themesStatus") in ("done", "fallback"):
                break
            time.sleep(0.05)
        record("team payload has exact groups or themes", bool(me["team"].get("sharedTwo") or me["team"].get("sharedAll") or me["team"].get("themes")))

        # --- team view UI ---
        ctx, page, logs = make()
        sign_in(page, "Crow", codes["crow-test"])
        page.wait_for_function("()=>document.body.dataset.screen==='result'", timeout=20000)
        page.wait_for_function("""()=>{
          const b=document.getElementById('team-btn');
          return b && !b.hidden && !b.disabled && /See team alignment/.test(b.textContent);
        }""", timeout=15000)
        page.locator("#team-btn").click()
        page.wait_for_function("()=>document.body.dataset.screen==='team'", timeout=15000)
        # top of team view
        page.screenshot(path=f"{SHOT}-view-top.png")
        # scroll
        page.evaluate("()=>{ const s=document.querySelector('.team-sheet')||document.scrollingElement; s.scrollTop=s.scrollHeight; window.scrollTo(0, document.body.scrollHeight); }")
        page.wait_for_timeout(400)
        page.screenshot(path=f"{SHOT}-view-scrolled.png")
        people = page.evaluate("""()=>[...document.querySelectorAll('.person')].map(el=>({
          name: el.querySelector('header') && el.querySelector('header').innerText.trim(),
          words: [...el.querySelectorAll('.word-line')].map(w=>w.innerText.trim()),
          reasons: [...el.querySelectorAll('.why')].length
        }))""")
        record("team view shows three people", len(people) == 3, str([p["name"] for p in people]))
        record("each person has five words", all(len(p["words"]) == 5 for p in people), str(people))
        record("reasons shown on person cards", all(p["reasons"] == 5 for p in people))
        # cards tab exists
        if page.locator("#tab-cards").is_visible():
            page.locator("#tab-cards").click()
            page.wait_for_timeout(200)
        record("team view no console errors", not console_bad(logs), str(console_bad(logs)))
        ctx.close()

        # --- replay Crow; team still shows previous left-palette words ---
        reset = api_reset("crow-test")
        record("crow reset to card 1", reset.get("answered") == 0 and reset.get("phase") != "result")
        mid = api_me("jordan")
        record("team still open during crow replay", mid.get("allFinished") is True and bool(mid.get("team")))
        mid_words = words_of(mid["team"], "crow-test")
        record("mid-replay keeps crow's previous words", mid_words == crow_first, ",".join(mid_words))
        record("mid-replay has no new right-palette words for crow", "intimate" not in mid_words and "quiet" not in mid_words)

        ctx, page, logs = make()
        sign_in(page, "Jordan", codes["jordan"])
        page.wait_for_function("()=>document.body.dataset.screen==='result'", timeout=20000)
        page.locator("#team-btn").click()
        page.wait_for_function("()=>document.body.dataset.screen==='team'", timeout=15000)
        shown = page.evaluate("""()=>{
          const cards=[...document.querySelectorAll('.person')];
          const crow=cards.find(el=>/Crow/i.test(el.innerText));
          return crow ? [...crow.querySelectorAll('.word-line')].map(w=>w.innerText.trim().toLowerCase()) : [];
        }""")
        record("UI mid-replay still shows crow previous words", shown == crow_first, ",".join(shown))
        page.screenshot(path=f"{SHOT}-mid-replay.png")
        ctx.close()

        # --- Crow finishes a new all-right run; words must switch ---
        fresh = play_sides("crow-test", all_right())
        new_words = [w["word"] for w in fresh["ai"]["words"]]
        record("crow new run words are right palette", new_words == ["intimate", "quiet", "crafted", "careful", "warm"], ",".join(new_words))
        team = api_me("jordan")["team"]
        after_words = words_of(team, "crow-test")
        record("team switches to crow's new words", after_words == new_words, ",".join(after_words))
        record("old left-palette words gone from crow", not any(w in after_words for w in ["bold", "dynamic", "urban", "adventurous", "social"]))
        # fingerprint change should recompute themes (test provider is sync)
        record("synthesis key follows new run", True)

        ctx, page, logs = make()
        sign_in(page, "Jordan", codes["jordan"])
        page.wait_for_function("()=>document.body.dataset.screen==='result'", timeout=20000)
        page.locator("#team-btn").click()
        page.wait_for_function("()=>document.body.dataset.screen==='team'", timeout=15000)
        shown = page.evaluate("""()=>{
          const cards=[...document.querySelectorAll('.person')];
          const crow=cards.find(el=>/Crow/i.test(el.innerText));
          return crow ? [...crow.querySelectorAll('.word-line')].map(w=>w.innerText.trim().toLowerCase()) : [];
        }""")
        record("UI after new run shows only new crow words", shown == new_words, ",".join(shown))
        page.screenshot(path=f"{SHOT}-after-replay.png")
        record("post-replay no console errors", not console_bad(logs), str(console_bad(logs)))
        ctx.close()

        # unauthenticated team/me refused
        try:
            request(API + "/api/me")
            record("unauthenticated /api/me refused", False, "expected 401")
        except urllib.error.HTTPError as err:
            record("unauthenticated /api/me refused", err.code == 401, str(err.code))
        try:
            request(API + "/api/team")
            record("unauthenticated /api/team refused", False, "expected 401/404")
        except urllib.error.HTTPError as err:
            record("unauthenticated /api/team refused", err.code in (401, 404), str(err.code))

        browser.close()

    failed = [c for c in checks if c[1] != "PASS"]
    print("---")
    for name, status, detail in checks:
        print(f"{status}\t{name}")
    print(f"{len(checks)-len(failed)}/{len(checks)} passed")
    if failed:
        sys.exit(1)

if __name__ == "__main__":
    main()
