"""Builds pool.json and cards.md for the round-2 draft pool. Re-run after editing CARDS."""
import json, collections, statistics
from pathlib import Path
HERE = Path(__file__).parent
TRAITS = json.load(open(HERE.parent.parent / 'cards.json'))['traits']
AXES = {
  'risk':     'Creative risk vs polish',
  'standout': 'Standing out vs fitting in',
  'pace':     'Speed vs depth',
  'scene':    'Underground vs mainstream',
  'collide':  'Unexpected collisions vs proven formula',
  'voice':    'Candid and warm vs cool and crafted',
}
# (left, left traits, right, right traits, rationale)
CARDS = {
 'risk': [
  ("Wild first draft",["raw","electric"],"Flawless final cut",["elevated","editorial"],"ship the rough bold idea or the perfect one"),
  ("Break the rules",["raw","street"],"Master the rules",["elevated","editorial"],"mischief vs mastery"),
  ("Paint outside the lines",["raw","culture"],"Pixel-perfect grid",["editorial","concrete"],"loose expression vs exact craft"),
  ("Live demo",["electric","raw"],"Rehearsed keynote",["elevated","spectacle"],"thrill of things going wrong vs a safe run"),
  ("Hand-drawn sketch",["artisan","raw"],"Glossy render",["elevated","spectacle"],"visible hand vs finished sheen"),
  ("One big swing",["electric","spectacle"],"Ten safe bets",["mainstream","warm"],"all-in creative bet vs spread risk"),
  ("Mess with the logo",["street","raw"],"Protect the logo",["editorial","elevated"],"playing with the brand vs guarding it"),
  ("Pirate radio",["cult","nocturnal"],"Prime-time slot",["mainstream","spectacle"],"rogue channel vs sanctioned slot"),
  ("Improv set",["electric","intimate"],"Scripted show",["editorial","spectacle"],"in-the-moment vs planned"),
  ("Spray can",["street","raw"],"Fine brush",["artisan","elevated"],"fast loud mark vs careful detail"),
  ("Prototype in the wild",["fresh","raw"],"Lab-tested launch",["concrete","elevated"],"learn in public vs perfect in private"),
  ("Ugly but brilliant",["raw","cult"],"Pretty but safe",["elevated","mainstream"],"idea over finish"),
  ("Stunt",["spectacle","electric"],"Campaign plan",["editorial","concrete"],"one daring moment vs a measured arc"),
  ("Leave the rough edges",["raw","warm"],"Sand it smooth",["elevated","powder"],"character vs finish"),
  ("Dare",["electric","street"],"Checklist",["concrete","editorial"],"nerve vs process"),
  ("Fresh tracks",["powder","fresh"],"Groomed run",["elevated","mainstream"],"untracked line vs the prepared path"),
 ],
 'standout': [
  ("Stand out",["spectacle","electric"],"Blend in",["anonymity","mysterious"],"how loud the brand wants to be"),
  ("Neon sign",["electric","nocturnal"],"Unmarked door",["anonymity","mysterious"],"announce vs let them find you"),
  ("Loud jacket",["spectacle","street"],"Perfect white tee",["fresh","editorial"],"statement vs quiet confidence"),
  ("Front of the line",["spectacle","electric"],"Back of the room",["anonymity","intimate"],"seen vs observing"),
  ("Own color",["electric","culture"],"House palette",["editorial","mainstream"],"signature vs consistent"),
  ("Headline act",["spectacle","mainstream"],"Secret guest",["mysterious","cult"],"top billing vs surprise"),
  ("Name in lights",["spectacle","elevated"],"Name on the wall in chalk",["street","raw"],"fame vs scrappy credit"),
  ("Mascot",["warm","spectacle"],"Monogram",["editorial","elevated"],"playful presence vs restrained mark"),
  ("Turn heads",["electric","spectacle"],"Earn nods",["intimate","warm"],"attention vs respect"),
  ("Custom kicks",["street","artisan"],"Classic loafers",["elevated","editorial"],"personal style vs timeless code"),
  ("Mural",["street","culture"],"Framed print",["editorial","elevated"],"public scale vs curated frame"),
  ("Shout",["electric","raw"],"Whisper",["intimate","mysterious"],"volume vs pull"),
  ("Odd one out",["cult","raw"],"Part of the set",["mainstream","warm"],"misfit vs belonging"),
  ("Flag on the summit",["powder","spectacle"],"Footprints in the snow",["powder","anonymity"],"planting a claim vs leaving a trace"),
  ("Signature move",["athletic","electric"],"Team play",["athletic","warm"],"individual flair vs collective"),
  ("Spotlight",["spectacle","nocturnal"],"Candlelight",["intimate","warm"],"stage vs table"),
 ],
 'pace': [
  ("Ship it tonight",["street","electric"],"Take another month",["artisan","editorial"],"move fast or craft longer"),
  ("Sprint",["athletic","electric"],"Marathon",["athletic","raw"],"burst vs endurance"),
  ("Story in a story",["fresh","electric"],"Long read",["editorial","intimate"],"snackable vs deep"),
  ("Pop-up",["fresh","street"],"Flagship",["elevated","concrete"],"temporary energy vs permanent home"),
  ("Same-day turnaround",["electric","mainstream"],"Slow-cooked",["artisan","warm"],"speed vs care"),
  ("Hot take",["electric","raw"],"Field notes",["editorial","intimate"],"react now vs observe first"),
  ("Flash sale",["mainstream","electric"],"Waiting list",["cult","mysterious"],"instant vs anticipated"),
  ("Voice note",["warm","raw"],"Letter",["artisan","intimate"],"quick candid vs considered"),
  ("Speed run",["athletic","electric"],"Deep dive",["mysterious","editorial"],"pace vs depth"),
  ("Weekend build",["raw","street"],"Five-year plan",["concrete","elevated"],"short burst vs long arc"),
  ("Chairlift",["powder","mainstream"],"Skin track",["powder","raw"],"quick lift vs earned climb"),
  ("Trend jump",["fresh","mainstream"],"Timeless piece",["elevated","artisan"],"now vs always"),
  ("First take",["raw","fresh"],"Final mix",["editorial","elevated"],"spark vs refinement"),
  ("Group chat",["warm","electric"],"Offsite",["intimate","global"],"constant pace vs slow focus"),
  ("Drop it Friday",["street","nocturnal"],"Let it age",["artisan","mysterious"],"momentum vs patience"),
  ("Quick sketch",["fresh","raw"],"Study",["artisan","editorial"],"gesture vs detail"),
 ],
 'scene': [
  ("Basement show",["cult","nocturnal"],"Stadium tour",["mainstream","spectacle"],"small loyal crowd or the biggest stage"),
  ("Local legend",["street","cult"],"World tour",["global","concrete"],"rooted in a scene vs everywhere"),
  ("Zine",["cult","artisan"],"Magazine cover",["mainstream","editorial"],"self-made vs official"),
  ("Hidden bar",["mysterious","nocturnal"],"Rooftop launch",["spectacle","elevated"],"discovered vs announced"),
  ("B-side",["cult","mysterious"],"Radio single",["mainstream","electric"],"deep cut vs hit"),
  ("Skate park",["street","athletic"],"Country club",["elevated","mainstream"],"street scene vs establishment"),
  ("Warehouse rave",["nocturnal","electric"],"Gala",["elevated","spectacle"],"raw venue vs formal"),
  ("Backcountry",["powder","raw"],"Resort",["powder","mainstream"],"off-piste vs on-piste"),
  ("Indie label",["cult","culture"],"Major label",["mainstream","global"],"independent vs big machine"),
  ("Corner store",["street","warm"],"Department store",["mainstream","concrete"],"neighborhood vs mass"),
  ("Cult film",["cult","nocturnal"],"Blockbuster",["mainstream","spectacle"],"devoted few vs everyone"),
  ("Street team",["street","raw"],"Ad buy",["mainstream","concrete"],"grassroots vs paid reach"),
  ("Open mic",["raw","intimate"],"Award show",["spectacle","elevated"],"proving ground vs prestige"),
  ("Thrift find",["cult","culture"],"New season",["fresh","mainstream"],"discovery vs latest"),
  ("Late-night set",["nocturnal","cult"],"Main stage at noon",["mainstream","warm"],"after hours vs daylight crowd"),
  ("Word of mouth",["intimate","cult"],"Billboard",["concrete","mainstream"],"earned vs bought"),
 ],
 'collide': [
  ("Odd-couple collab",["culture","fresh"],"Proven formula",["mainstream","warm"],"unexpected collisions vs the safe repeat"),
  ("Mischief meets luxury",["street","elevated"],"Luxury as usual",["elevated","editorial"],"clash of codes vs one code"),
  ("Snowboard at a gallery",["powder","culture"],"Snowboard at the mountain",["powder","athletic"],"out-of-context vs expected setting"),
  ("Chef plus DJ",["culture","electric"],"Chef plus menu",["artisan","warm"],"crossover vs classic pairing"),
  ("Mashup",["culture","electric"],"Original recipe",["artisan","warm"],"remix vs faithful"),
  ("Streetwear on the runway",["street","elevated"],"Couture on the runway",["elevated","editorial"],"high-low vs high-high"),
  ("Athlete as artist",["athletic","culture"],"Athlete as athlete",["athletic","mainstream"],"unexpected role vs expected"),
  ("Ice and fire",["powder","electric"],"Ice and ice",["powder","fresh"],"contrast vs harmony"),
  ("New city every time",["global","fresh"],"Same city, better",["concrete","warm"],"new terrain vs depth in one place"),
  ("Strangers at one table",["intimate","culture"],"Friends at one table",["intimate","warm"],"new mix vs familiar circle"),
  ("Brand meets band",["culture","spectacle"],"Brand meets brand",["mainstream","concrete"],"culture collab vs co-marketing"),
  ("Swap the venue",["fresh","raw"],"Book the usual",["mainstream","warm"],"surprise setting vs reliable"),
  ("Remix the classic",["fresh","street"],"Restore the classic",["artisan","elevated"],"reinterpret vs preserve"),
  ("Cold plunge after the party",["powder","nocturnal"],"Nightcap after the party",["warm","nocturnal"],"jolt vs comfort"),
  ("Global sound, local crowd",["global","street"],"Local sound, local crowd",["street","warm"],"import vs homegrown"),
  ("Wildcard guest",["mysterious","electric"],"Confirmed lineup",["mainstream","concrete"],"surprise vs certainty"),
 ],
 'voice': [
  ("Say it straight",["warm","raw"],"Say it beautifully",["editorial","elevated"],"candid voice vs crafted voice"),
  ("Inside joke",["cult","intimate"],"Big reveal",["spectacle","global"],"insider tone vs broadcast"),
  ("Handwritten note",["warm","artisan"],"Press release",["concrete","editorial"],"personal touch vs official"),
  ("Limited drop",["fresh","cult"],"Crowd favorite",["mainstream","intimate"],"scarcity vs beloved"),
  ("Text back",["warm","intimate"],"Auto-reply",["concrete","anonymity"],"human vs system"),
  ("Behind the scenes",["raw","intimate"],"Final campaign",["spectacle","editorial"],"process shown vs polish shown"),
  ("Dry humor",["powder","mysterious"],"Big laugh",["warm","spectacle"],"cool deadpan vs open warmth"),
  ("Three words",["fresh","powder"],"Three paragraphs",["editorial","intimate"],"concise vs explained"),
  ("First names",["warm","intimate"],"Job titles",["concrete","elevated"],"people vs hierarchy"),
  ("Cold open",["powder","electric"],"Warm welcome",["warm","intimate"],"ice vs hug"),
  ("Lowercase",["fresh","street"],"Title Case",["editorial","elevated"],"casual vs formal"),
  ("Honest no",["raw","warm"],"Polite maybe",["anonymity","mainstream"],"candor vs safety"),
  ("Show the scars",["raw","intimate"],"Show the trophy",["spectacle","elevated"],"vulnerable vs triumphant"),
  ("Nickname",["warm","street"],"Full name",["editorial","elevated"],"familiar vs formal"),
  ("Chill",["powder","fresh"],"Hyped",["electric","spectacle"],"cool calm vs high energy"),
  ("Postcard",["warm","global"],"Newsletter",["concrete","mainstream"],"personal note vs broadcast"),
 ],
}
pool = []
for axis, rows in CARDS.items():
    assert len(rows) == 16, (axis, len(rows))
    for i, (ln, lt, rn, rt, why) in enumerate(rows, 1):
        for t in lt + rt:
            assert t in TRAITS, (axis, i, t)
        pool.append({'id': f'r2-{axis}-{i:02d}', 'axis': axis,
                     'left': {'name': ln, 'traits': lt}, 'right': {'name': rn, 'traits': rt},
                     'rationale': why})
names = [c['left']['name'] for c in pool] + [c['right']['name'] for c in pool]
dup = [n for n, k in collections.Counter(names).items() if k > 1]
traits = collections.Counter(t for c in pool for s in ('left','right') for t in c[s]['traits'])
doc = {
  'title': 'Glacier Align round 2 draft pool',
  'status': 'DRAFT. Not loaded by the live server. Daily 30-card decks are drawn by draw.js.',
  'prepared': 'Dec 2, 2026, ET',
  'traits': TRAITS,
  'axes': AXES,
  'perAxisPerDraw': 5,
  'trait_counts': {t: traits.get(t, 0) for t in TRAITS},
  'cards': pool,
}
(HERE / 'pool.json').write_text(json.dumps(doc, indent=2, ensure_ascii=False) + '\n')

cur = json.load(open(HERE.parent.parent / 'cards.json'))
old = {c['number']: c for c in cur['rounds'][0]['cards']}
REPLACED = {1:'r2-risk-01',2:'r2-standout-01',3:'r2-pace-01',5:'r2-scene-01',12:'r2-collide-01',15:'r2-voice-02',
            16:'r2-voice-03',20:'r2-risk-02',24:'r2-scene-04',25:'r2-scene-02',27:'r2-voice-01',30:'r2-voice-04'}
byid = {c['id']: c for c in pool}
md = ['# Glacier Align, round 2 DRAFT pool', '',
 'Status: draft, flagged off. The live server still loads `app/cards.json` (unchanged). Nothing in this folder is read at runtime yet.', '',
 '## Design', '',
 f'- Pool: {len(pool)} symbolic forced-choice cards, 16 on each of 6 axes. Every card has a stable id (`r2-<axis>-NN`), an axis, two traits per option from the existing 20-trait list, and a one-line Glacier rationale.',
 '- Daily deck: 30 cards drawn fresh from the pool, 5 per axis. The SAME 30 cards for all three players that day, so the team page can still compare picks card by card.',
 '- No repeats until the pool is used up: each axis has its own shuffled queue (16 cards, 5 taken per day). When an axis runs out, its queue is reshuffled with a new cycle seed and the draw continues, skipping any card already in that day\'s deck. All six axes are the same size, so they run out on the same day.',
 '- Deterministic and resumable: the draw state (seed, cycle number and cursor per axis, plus each drawn day\'s card ids) is saved in state. The day\'s deck is picked once, under the existing state lock, when the first run of that day starts. After that it is only read back, so reconnecting or entering the PIN again shows the same cards in the same order.',
 '- Optional per-player order: `orderFor()` shuffles the day\'s 30 ids with a seed made from the day, player id and run index. The result should be saved on the run, so a reload keeps the order.',
 '- Picks must be keyed by card id, not card number, once this is wired in, because numbers change every day. The throwaway test renders a daily draw into the old `cards.json` shape (numbers 1-30 plus an `id` field), so the existing server can play it unchanged.',
 '- The AI five-word result reads option text (what was chosen and what was passed on). Traits are kept for balance and for the legacy tally; they do not go to the model.\n- Code: `draw.js` (draw, resume, `orderFor`, `toDeckFile`) and `draw.test.js` (7 checks: stable ids, 5 per axis per draw, no repeats until exhaustion, reshuffle after, same deck for all players on a day, deterministic resume, rendered deck passes the live `loadDeck` validator). `node draw.js <day> <out.json> [seed]` renders one day for a throwaway server started with `ALIGN_CARDS_PATH`.\n- Known gap: axes are exactly balanced, but trait use across the pool is uneven (see the counts below), because the polish and mainstream sides lean on `elevated`, `mainstream` and `editorial`. Retag before this goes live if the legacy trait tally matters; the AI words do not use traits.\n- `current-deck-30.json` is a byte copy of the live `app/cards.json`, kept for reference.', '',
 '## Axes', '']
for a, label in AXES.items():
    md.append(f'- `{a}`: {label} (16 cards)')
md += ['', '## Trait counts across the pool (192 option slots)', '', '| Trait | Pool uses |', '|---|---|']
for t in TRAITS:
    md.append(f'| {t} | {traits.get(t,0)} |')
v = list(traits.values())
md += ['', f'Min {min(v)}, max {max(v)}, std dev {statistics.pstdev(v):.2f}.', '',
 '## Low-signal cards in the current 30-card deck and their pool replacements', '',
 'Food pairs, colors and metals, and literal vehicles, which carry no symbolic read. These are reference only; the current deck is not changed.', '',
 '| # | Old pair | Pool replacement | Why it maps to Glacier |', '|---|---|---|---|']
for n, cid in REPLACED.items():
    c = byid[cid]
    md.append(f"| {n} | {old[n]['left']['name']} vs {old[n]['right']['name']} | {cid}: {c['left']['name']} vs {c['right']['name']} | {c['rationale']} |")
md += ['', '## Every pool card', '', '| Id | Axis | Left | Right | Rationale |', '|---|---|---|---|---|']
for c in pool:
    md.append(f"| {c['id']} | {c['axis']} | {c['left']['name']} ({', '.join(c['left']['traits'])}) | {c['right']['name']} ({', '.join(c['right']['traits'])}) | {c['rationale']} |")
(HERE / 'cards.md').write_text('\n'.join(md) + '\n')
print('pool', len(pool), 'dupe names', dup)
print('trait counts', dict(sorted(traits.items(), key=lambda x: -x[1])))
print('min', min(v), 'max', max(v), 'stdev', round(statistics.pstdev(v), 2))
