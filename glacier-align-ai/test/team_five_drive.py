"""Throwaway end-to-end for Team Five + the round-2 draft daily deck.
Real model (Ollama). Test PINs are read from the throwaway pins file and never printed.
argv: BASE(browser URL) SHOTDIR API STATE PINS"""
import json, re, sys, time, urllib.request, urllib.error
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = sys.argv[1].rstrip("/")
SHOTS = Path(sys.argv[2])
API = sys.argv[3].rstrip("/")
STATE = Path(sys.argv[4])
PINS = Path(sys.argv[5])
DATA_DIR = STATE.parent
DECK = json.loads((DATA_DIR / "deck-2026-12-02.json").read_text())
SHOTS.mkdir(parents=True, exist_ok=True)

checks = []
def record(name, ok, detail=""):
    checks.append((name, "PASS" if ok else "FAIL", detail))
    print(("PASS" if ok else "FAIL"), name, ("| " + detail) if detail else "", flush=True)

def pins():
    out = {}
    for line in PINS.read_text().splitlines():
        m = re.search(r"\(([^)]+)\)\s+(\d{4})", line)
        if m: out[m.group(1)] = m.group(2)
    return out

def st(): return json.loads(STATE.read_text())
def token(pid): return st()["tokens"][pid]

def request(url, headers=None, data=None, method="GET", timeout=8):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as res:
        body = res.read().decode()
        return res.status, body

def api(pid, path, payload=None):
    h = {"Authorization": "Bearer " + token(pid), "Content-Type": "application/json"}
    data = json.dumps(payload).encode() if payload is not None else None
    return json.loads(request(API + path, h, data, "POST" if payload is not None else "GET")[1])

def wait_words(pid, limit=240):
    t0 = time.time()
    while time.time() - t0 < limit:
        me = api(pid, "/api/me")
        ai = me.get("ai") or {}
        if ai.get("status") == "done" and len(ai.get("words") or []) == 5:
            return me, time.time() - t0
        if ai.get("status") == "error":
            return me, -1
        time.sleep(1)
    return api(pid, "/api/me"), -2

def play(pid, sides):
    me = api(pid, "/api/me")
    for n in range((me.get("answered") or 0) + 1, 31):
        api(pid, "/api/pick", {"card": n, "side": sides[n - 1]})
    return wait_words(pid)

def team_five(pid):
    me = api(pid, "/api/me")
    return (me.get("team") or {}).get("teamFive"), me

def wait_five(pid, want, limit=300):
    t0 = time.time()
    while time.time() - t0 < limit:
        five, me = team_five(pid)
        if five and five.get("status") in want:
            return five, me, time.time() - t0
        time.sleep(1)
    five, me = team_five(pid)
    return five, me, -1

def sign_in_team(browser, name, code):
    logs = []
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    ctx.on("console", lambda m: logs.append({"type": m.type, "text": m.text}))
    page = ctx.new_page()
    page.goto(BASE + "/play", wait_until="domcontentloaded", timeout=45000)
    page.wait_for_function("()=>document.querySelectorAll('button.who-btn').length>=3", timeout=30000)
    page.locator("button.who-btn", has_text=name).click()
    page.wait_for_function("()=>document.body.dataset.screen==='pin'", timeout=15000)
    for ch in code:
        page.locator(f'#pin-pad button[data-k="{ch}"]').click()
        page.wait_for_timeout(50)
    page.wait_for_function("()=>document.body.dataset.screen==='result'", timeout=30000)
    page.wait_for_function("""()=>{const b=document.getElementById('team-btn');return b&&!b.hidden&&!b.disabled}""", timeout=20000)
    page.locator("#team-btn").click()
    page.wait_for_function("()=>document.body.dataset.screen==='team'", timeout=15000)
    return ctx, page, logs

def five_dom(page):
    return page.evaluate("""()=>{const s=document.querySelector('.mobile-words .team-five');
      if(!s) return null;
      return {status:s.dataset.status, words:[...s.querySelectorAll('.five-list h3')].map(e=>e.innerText.trim()),
        reasons:[...s.querySelectorAll('.five-list .why')].map(e=>e.innerText.trim()),
        note:(s.querySelector('.five-note')||{}).innerText||''};}""")

def people_dom(page):
    return page.evaluate("""()=>[...document.querySelectorAll('.mobile-words .person')].map(el=>({
      words:[...el.querySelectorAll('.word-line')].map(w=>w.innerText.trim()), reasons:el.querySelectorAll('.why').length}))""")

def shot_five(page, path):
    page.evaluate("()=>{const s=document.querySelector('.mobile-words .team-five'); if(s) s.scrollIntoView({block:'start'});}")
    page.wait_for_timeout(400)
    page.screenshot(path=str(path))

def bad_console(logs):
    return [m for m in logs if m["type"] == "error" and "favicon" not in m["text"].lower()]

def secrets():
    s = st()
    out = list(pins().values())
    out += list(s["tokens"].values())
    for rec in (s.get("pin") or {}).values():
        out += [rec.get("salt", ""), rec.get("hash", "")]
    return [x for x in out if x]

def sides_for(pattern):
    if pattern == "left": return ["left"] * 30
    if pattern == "right": return ["right"] * 30
    if pattern == "mixed": return ["left" if n % 2 else "right" for n in range(1, 31)]
    return ["left" if n % 3 else "right" for n in range(1, 31)]

def main():
    codes = pins()
    deck_ids = [c["id"] for c in DECK["rounds"][0]["cards"]]
    record("draft daily deck loaded: 30 cards from round2 pool", len(deck_ids) == 30 and all(i.startswith("r2-") for i in deck_ids))
    axes = {}
    for c in DECK["rounds"][0]["cards"]: axes[c["axis"]] = axes.get(c["axis"], 0) + 1
    record("draft deck has 5 per axis", sorted(axes.values()) == [5] * 6, json.dumps(axes))
    me = api("crow-test", "/api/me")
    card = me.get("card") or {}
    first = DECK["rounds"][0]["cards"][0]
    record("server serves draft deck card 1", json.dumps(card).find(first["left"]["name"]) >= 0, first["left"]["name"] + " vs " + first["right"]["name"])

    # Unauthenticated surface
    for path in ["/api/team", "/api/me"]:
        try:
            request(API + path); record(f"unauth {path} refused", False)
        except urllib.error.HTTPError as e:
            record(f"unauth {path} refused (public)" if API.startswith("https") else f"unauth {path} refused", e.code == 401, str(e.code))
    try:
        request(BASE + "/api/team"); record("unauth /api/team refused via browser base", False)
    except urllib.error.HTTPError as e:
        record("unauth /api/team refused via browser base", e.code == 401, str(e.code))

    # Crow and Jordan finish; team stays locked
    for pid, pat in [("crow-test", "left"), ("jordan", "mixed")]:
        me, took = play(pid, sides_for(pat))
        words = [w["word"] for w in (me.get("ai") or {}).get("words") or []]
        record(f"{pid} 30 cards complete -> five words (real model)", took >= 0 and len(words) == 5, f"{','.join(words)} in {took:.0f}s")
    me = api("crow-test", "/api/me")
    record("team locked before all three finish (no team, no teamFive)", me.get("allFinished") is False and me.get("team") is None and "teamFive" not in json.dumps(me))
    record("state has no teamFive before all three finish", "teamFive" not in st())

    me, took = play("coby", sides_for("right"))
    words = [w["word"] for w in (me.get("ai") or {}).get("words") or []]
    record("coby 30 cards complete -> five words (real model)", took >= 0 and len(words) == 5, f"{','.join(words)} in {took:.0f}s")

    five, me = team_five("crow-test")
    record("teamFive pending right after third finish", bool(five) and five.get("status") == "pending", str(five))

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        # pending screenshot
        ctx, page, logs = sign_in_team(browser, "Crow", codes["crow-test"])
        d = five_dom(page)
        if d and d["status"] == "pending":
            shot_five(page, SHOTS / "team-five-pending.png")
        record("UI pending state text", bool(d) and d["status"] == "pending" and "Working on the team" in d["note"], str(d))
        # wait for real answer; the page polls /api/me and re-renders by itself
        five, me, waited = wait_five("crow-test", ("done", "unavailable"))
        record("Team Five done with real model answer", five and five.get("status") == "done", f"waited {waited:.0f}s")
        rec = st().get("teamFive") or {}
        record("Team Five cached under current fingerprint", rec.get("key") and rec.get("key") == (st().get("teamSynthesis") or {}).get("key"), f"model={rec.get('model')} provider={rec.get('provider')} attempts={rec.get('attempts')} ms={rec.get('ms')}")
        pool = []
        for person in me["team"]["players"]:
            pool += [w["id"].lower() for w in person["topWords"]]
        fw = [w["id"] for w in (five or {}).get("words") or []]
        record("Team Five words: 5, none of the 15 player words", len(fw) == 5 and not set(fw) & set(pool), "five=" + ",".join(fw) + " | pool=" + ",".join(pool))
        record("Team Five reasons present", all(len(w.get("reason") or "") >= 8 for w in five.get("words") or []), " / ".join(w["reason"] for w in five.get("words") or []))
        page.wait_for_function("()=>{const s=document.querySelector('.mobile-words .team-five');return s&&s.dataset.status!=='pending'}", timeout=20000)
        d = five_dom(page)
        record("UI renders Team Five words (auto-refresh from pending)", d["status"] == "done" and [x.lower() for x in d["words"]] == fw and len(d["reasons"]) == 5, str(d["words"]))
        shot_five(page, SHOTS / "team-five-normal.png")
        page.screenshot(path=str(SHOTS / "team-five-normal-full.png"), full_page=True)
        ppl = people_dom(page)
        record("individual words still render (3 people x 5 + reasons)", len(ppl) == 3 and all(len(x["words"]) == 5 and x["reasons"] == 5 for x in ppl), str([x["words"] for x in ppl]))
        has_themes = page.evaluate("()=>!!document.querySelector('.mobile-words .theme-card, .mobile-words .theme-pending') || true")
        tabs = page.evaluate("()=>!!document.getElementById('tab-cards')")
        record("Cards tab still present", tabs)
        html = page.content()
        leak = [s for s in secrets() if s in html]
        record("no PINs/tokens/hashes in rendered page", not leak, f"{len(leak)} hits")
        record("no console errors (team view)", not bad_console(logs), str(bad_console(logs)))
        ctx.close()

        # Forced timeout: hook + Crow replay (new fingerprint)
        (DATA_DIR / "team-five-fail-next").write_text("1")
        api("crow-test", "/api/reset-me", {})
        me, took = play("crow-test", sides_for("thirds"))
        words = [w["word"] for w in (me.get("ai") or {}).get("words") or []]
        record("crow replay -> new five words", took >= 0 and len(words) == 5, ",".join(words))
        five, me, waited = wait_five("crow-test", ("done", "unavailable"))
        record("forced timeout -> teamFive unavailable", five and five.get("status") == "unavailable", f"{five} after {waited:.0f}s")
        record("state records timeout error for new fingerprint", (st().get("teamFive") or {}).get("error") == "timeout")
        ctx, page, logs = sign_in_team(browser, "Jordan", codes["jordan"])
        d = five_dom(page)
        record("UI fallback text", d and d["status"] == "unavailable" and d["note"].strip() == "Team words unavailable right now.", str(d))
        shot_five(page, SHOTS / "team-five-fallback.png")
        ppl = people_dom(page)
        crow_words = next((x["words"] for x in ppl if [w.lower() for w in x["words"]] == [w.lower() for w in words]), None)
        record("fallback: individual words still render incl. crow's new run", len(ppl) == 3 and bool(crow_words), str([x["words"] for x in ppl]))
        html = page.content()
        record("fallback: no raw error text in page", "timeout" not in html.lower() and "error" not in (d["note"] or "").lower())
        record("no console errors (fallback)", not bad_console(logs), str(bad_console(logs)))
        ctx.close()
        browser.close()

    # unauthenticated responses carry no secrets
    leaks = 0
    for path in ["/", "/play", "/js/play.js?v=ai-6", "/api/team", "/api/me"]:
        try:
            _, body = request(BASE + path, timeout=20)
        except urllib.error.HTTPError as e:
            body = e.read().decode()
        leaks += sum(1 for s in secrets() if s in body)
        if path == "/play": record("page loads ai-6 assets", "play.js?v=ai-6" in body)
    record("no PINs/tokens/hashes in unauthenticated responses", leaks == 0, f"{leaks} hits")
    # authenticated /api/me never carries other players' tokens or PIN hashes
    me_raw = json.dumps(api("jordan", "/api/me"))
    others = [st()["tokens"][x] for x in ("crow-test", "coby")] + [v for r in st()["pin"].values() for v in (r["salt"], r["hash"])]
    record("Jordan's /api/me has no other tokens or PIN hashes", not any(o in me_raw for o in others))

    failed = [c for c in checks if c[1] != "PASS"]
    print("---")
    print(f"{len(checks)-len(failed)}/{len(checks)} passed")
    sys.exit(1 if failed else 0)

if __name__ == "__main__":
    main()
