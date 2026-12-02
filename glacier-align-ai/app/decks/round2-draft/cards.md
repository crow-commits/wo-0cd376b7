# Glacier Align, round 2 DRAFT pool

Status: draft, flagged off. The live server still loads `app/cards.json` (unchanged). Nothing in this folder is read at runtime yet.

## Design

- Pool: 96 symbolic forced-choice cards, 16 on each of 6 axes. Every card has a stable id (`r2-<axis>-NN`), an axis, two traits per option from the existing 20-trait list, and a one-line Glacier rationale.
- Daily deck: 30 cards drawn fresh from the pool, 5 per axis. The SAME 30 cards for all three players that day, so the team page can still compare picks card by card.
- No repeats until the pool is used up: each axis has its own shuffled queue (16 cards, 5 taken per day). When an axis runs out, its queue is reshuffled with a new cycle seed and the draw continues, skipping any card already in that day's deck. All six axes are the same size, so they run out on the same day.
- Deterministic and resumable: the draw state (seed, cycle number and cursor per axis, plus each drawn day's card ids) is saved in state. The day's deck is picked once, under the existing state lock, when the first run of that day starts. After that it is only read back, so reconnecting or entering the PIN again shows the same cards in the same order.
- Optional per-player order: `orderFor()` shuffles the day's 30 ids with a seed made from the day, player id and run index. The result should be saved on the run, so a reload keeps the order.
- Picks must be keyed by card id, not card number, once this is wired in, because numbers change every day. The throwaway test renders a daily draw into the old `cards.json` shape (numbers 1-30 plus an `id` field), so the existing server can play it unchanged.
- The AI five-word result reads option text (what was chosen and what was passed on). Traits are kept for balance and for the legacy tally; they do not go to the model.
- Code: `draw.js` (draw, resume, `orderFor`, `toDeckFile`) and `draw.test.js` (7 checks: stable ids, 5 per axis per draw, no repeats until exhaustion, reshuffle after, same deck for all players on a day, deterministic resume, rendered deck passes the live `loadDeck` validator). `node draw.js <day> <out.json> [seed]` renders one day for a throwaway server started with `ALIGN_CARDS_PATH`.
- Known gap: axes are exactly balanced, but trait use across the pool is uneven (see the counts below), because the polish and mainstream sides lean on `elevated`, `mainstream` and `editorial`. Retag before this goes live if the legacy trait tally matters; the AI words do not use traits.
- `current-deck-30.json` is a byte copy of the live `app/cards.json`, kept for reference.

## Axes

- `risk`: Creative risk vs polish (16 cards)
- `standout`: Standing out vs fitting in (16 cards)
- `pace`: Speed vs depth (16 cards)
- `scene`: Underground vs mainstream (16 cards)
- `collide`: Unexpected collisions vs proven formula (16 cards)
- `voice`: Candid and warm vs cool and crafted (16 cards)

## Trait counts across the pool (192 option slots)

| Trait | Pool uses |
|---|---|
| powder | 17 |
| concrete | 17 |
| fresh | 18 |
| mysterious | 11 |
| elevated | 32 |
| raw | 28 |
| global | 7 |
| spectacle | 26 |
| cult | 16 |
| street | 23 |
| artisan | 14 |
| athletic | 9 |
| anonymity | 6 |
| warm | 29 |
| electric | 29 |
| culture | 12 |
| editorial | 27 |
| intimate | 21 |
| mainstream | 31 |
| nocturnal | 11 |

Min 6, max 32, std dev 8.24.

## Low-signal cards in the current 30-card deck and their pool replacements

Food pairs, colors and metals, and literal vehicles, which carry no symbolic read. These are reference only; the current deck is not changed.

| # | Old pair | Pool replacement | Why it maps to Glacier |
|---|---|---|---|
| 1 | Burgers vs Pizza | r2-risk-01: Wild first draft vs Flawless final cut | ship the rough bold idea or the perfect one |
| 2 | Red vs Blue | r2-standout-01: Stand out vs Blend in | how loud the brand wants to be |
| 3 | Limousine vs Sports car | r2-pace-01: Ship it tonight vs Take another month | move fast or craft longer |
| 5 | Coffee vs Tea | r2-scene-01: Basement show vs Stadium tour | small loyal crowd or the biggest stage |
| 12 | Tacos vs Sushi | r2-collide-01: Odd-couple collab vs Proven formula | unexpected collisions vs the safe repeat |
| 15 | Black vs White | r2-voice-02: Inside joke vs Big reveal | insider tone vs broadcast |
| 16 | Steak vs Lobster | r2-voice-03: Handwritten note vs Press release | personal touch vs official |
| 20 | Gold vs Silver | r2-risk-02: Break the rules vs Master the rules | mischief vs mastery |
| 24 | Fries vs Onion rings | r2-scene-04: Hidden bar vs Rooftop launch | discovered vs announced |
| 25 | Truck vs Convertible | r2-scene-02: Local legend vs World tour | rooted in a scene vs everywhere |
| 27 | Champagne vs Beer | r2-voice-01: Say it straight vs Say it beautifully | candid voice vs crafted voice |
| 30 | Ice cream vs Cake | r2-voice-04: Limited drop vs Crowd favorite | scarcity vs beloved |

## Every pool card

| Id | Axis | Left | Right | Rationale |
|---|---|---|---|---|
| r2-risk-01 | risk | Wild first draft (raw, electric) | Flawless final cut (elevated, editorial) | ship the rough bold idea or the perfect one |
| r2-risk-02 | risk | Break the rules (raw, street) | Master the rules (elevated, editorial) | mischief vs mastery |
| r2-risk-03 | risk | Paint outside the lines (raw, culture) | Pixel-perfect grid (editorial, concrete) | loose expression vs exact craft |
| r2-risk-04 | risk | Live demo (electric, raw) | Rehearsed keynote (elevated, spectacle) | thrill of things going wrong vs a safe run |
| r2-risk-05 | risk | Hand-drawn sketch (artisan, raw) | Glossy render (elevated, spectacle) | visible hand vs finished sheen |
| r2-risk-06 | risk | One big swing (electric, spectacle) | Ten safe bets (mainstream, warm) | all-in creative bet vs spread risk |
| r2-risk-07 | risk | Mess with the logo (street, raw) | Protect the logo (editorial, elevated) | playing with the brand vs guarding it |
| r2-risk-08 | risk | Pirate radio (cult, nocturnal) | Prime-time slot (mainstream, spectacle) | rogue channel vs sanctioned slot |
| r2-risk-09 | risk | Improv set (electric, intimate) | Scripted show (editorial, spectacle) | in-the-moment vs planned |
| r2-risk-10 | risk | Spray can (street, raw) | Fine brush (artisan, elevated) | fast loud mark vs careful detail |
| r2-risk-11 | risk | Prototype in the wild (fresh, raw) | Lab-tested launch (concrete, elevated) | learn in public vs perfect in private |
| r2-risk-12 | risk | Ugly but brilliant (raw, cult) | Pretty but safe (elevated, mainstream) | idea over finish |
| r2-risk-13 | risk | Stunt (spectacle, electric) | Campaign plan (editorial, concrete) | one daring moment vs a measured arc |
| r2-risk-14 | risk | Leave the rough edges (raw, warm) | Sand it smooth (elevated, powder) | character vs finish |
| r2-risk-15 | risk | Dare (electric, street) | Checklist (concrete, editorial) | nerve vs process |
| r2-risk-16 | risk | Fresh tracks (powder, fresh) | Groomed run (elevated, mainstream) | untracked line vs the prepared path |
| r2-standout-01 | standout | Stand out (spectacle, electric) | Blend in (anonymity, mysterious) | how loud the brand wants to be |
| r2-standout-02 | standout | Neon sign (electric, nocturnal) | Unmarked door (anonymity, mysterious) | announce vs let them find you |
| r2-standout-03 | standout | Loud jacket (spectacle, street) | Perfect white tee (fresh, editorial) | statement vs quiet confidence |
| r2-standout-04 | standout | Front of the line (spectacle, electric) | Back of the room (anonymity, intimate) | seen vs observing |
| r2-standout-05 | standout | Own color (electric, culture) | House palette (editorial, mainstream) | signature vs consistent |
| r2-standout-06 | standout | Headline act (spectacle, mainstream) | Secret guest (mysterious, cult) | top billing vs surprise |
| r2-standout-07 | standout | Name in lights (spectacle, elevated) | Name on the wall in chalk (street, raw) | fame vs scrappy credit |
| r2-standout-08 | standout | Mascot (warm, spectacle) | Monogram (editorial, elevated) | playful presence vs restrained mark |
| r2-standout-09 | standout | Turn heads (electric, spectacle) | Earn nods (intimate, warm) | attention vs respect |
| r2-standout-10 | standout | Custom kicks (street, artisan) | Classic loafers (elevated, editorial) | personal style vs timeless code |
| r2-standout-11 | standout | Mural (street, culture) | Framed print (editorial, elevated) | public scale vs curated frame |
| r2-standout-12 | standout | Shout (electric, raw) | Whisper (intimate, mysterious) | volume vs pull |
| r2-standout-13 | standout | Odd one out (cult, raw) | Part of the set (mainstream, warm) | misfit vs belonging |
| r2-standout-14 | standout | Flag on the summit (powder, spectacle) | Footprints in the snow (powder, anonymity) | planting a claim vs leaving a trace |
| r2-standout-15 | standout | Signature move (athletic, electric) | Team play (athletic, warm) | individual flair vs collective |
| r2-standout-16 | standout | Spotlight (spectacle, nocturnal) | Candlelight (intimate, warm) | stage vs table |
| r2-pace-01 | pace | Ship it tonight (street, electric) | Take another month (artisan, editorial) | move fast or craft longer |
| r2-pace-02 | pace | Sprint (athletic, electric) | Marathon (athletic, raw) | burst vs endurance |
| r2-pace-03 | pace | Story in a story (fresh, electric) | Long read (editorial, intimate) | snackable vs deep |
| r2-pace-04 | pace | Pop-up (fresh, street) | Flagship (elevated, concrete) | temporary energy vs permanent home |
| r2-pace-05 | pace | Same-day turnaround (electric, mainstream) | Slow-cooked (artisan, warm) | speed vs care |
| r2-pace-06 | pace | Hot take (electric, raw) | Field notes (editorial, intimate) | react now vs observe first |
| r2-pace-07 | pace | Flash sale (mainstream, electric) | Waiting list (cult, mysterious) | instant vs anticipated |
| r2-pace-08 | pace | Voice note (warm, raw) | Letter (artisan, intimate) | quick candid vs considered |
| r2-pace-09 | pace | Speed run (athletic, electric) | Deep dive (mysterious, editorial) | pace vs depth |
| r2-pace-10 | pace | Weekend build (raw, street) | Five-year plan (concrete, elevated) | short burst vs long arc |
| r2-pace-11 | pace | Chairlift (powder, mainstream) | Skin track (powder, raw) | quick lift vs earned climb |
| r2-pace-12 | pace | Trend jump (fresh, mainstream) | Timeless piece (elevated, artisan) | now vs always |
| r2-pace-13 | pace | First take (raw, fresh) | Final mix (editorial, elevated) | spark vs refinement |
| r2-pace-14 | pace | Group chat (warm, electric) | Offsite (intimate, global) | constant pace vs slow focus |
| r2-pace-15 | pace | Drop it Friday (street, nocturnal) | Let it age (artisan, mysterious) | momentum vs patience |
| r2-pace-16 | pace | Quick sketch (fresh, raw) | Study (artisan, editorial) | gesture vs detail |
| r2-scene-01 | scene | Basement show (cult, nocturnal) | Stadium tour (mainstream, spectacle) | small loyal crowd or the biggest stage |
| r2-scene-02 | scene | Local legend (street, cult) | World tour (global, concrete) | rooted in a scene vs everywhere |
| r2-scene-03 | scene | Zine (cult, artisan) | Magazine cover (mainstream, editorial) | self-made vs official |
| r2-scene-04 | scene | Hidden bar (mysterious, nocturnal) | Rooftop launch (spectacle, elevated) | discovered vs announced |
| r2-scene-05 | scene | B-side (cult, mysterious) | Radio single (mainstream, electric) | deep cut vs hit |
| r2-scene-06 | scene | Skate park (street, athletic) | Country club (elevated, mainstream) | street scene vs establishment |
| r2-scene-07 | scene | Warehouse rave (nocturnal, electric) | Gala (elevated, spectacle) | raw venue vs formal |
| r2-scene-08 | scene | Backcountry (powder, raw) | Resort (powder, mainstream) | off-piste vs on-piste |
| r2-scene-09 | scene | Indie label (cult, culture) | Major label (mainstream, global) | independent vs big machine |
| r2-scene-10 | scene | Corner store (street, warm) | Department store (mainstream, concrete) | neighborhood vs mass |
| r2-scene-11 | scene | Cult film (cult, nocturnal) | Blockbuster (mainstream, spectacle) | devoted few vs everyone |
| r2-scene-12 | scene | Street team (street, raw) | Ad buy (mainstream, concrete) | grassroots vs paid reach |
| r2-scene-13 | scene | Open mic (raw, intimate) | Award show (spectacle, elevated) | proving ground vs prestige |
| r2-scene-14 | scene | Thrift find (cult, culture) | New season (fresh, mainstream) | discovery vs latest |
| r2-scene-15 | scene | Late-night set (nocturnal, cult) | Main stage at noon (mainstream, warm) | after hours vs daylight crowd |
| r2-scene-16 | scene | Word of mouth (intimate, cult) | Billboard (concrete, mainstream) | earned vs bought |
| r2-collide-01 | collide | Odd-couple collab (culture, fresh) | Proven formula (mainstream, warm) | unexpected collisions vs the safe repeat |
| r2-collide-02 | collide | Mischief meets luxury (street, elevated) | Luxury as usual (elevated, editorial) | clash of codes vs one code |
| r2-collide-03 | collide | Snowboard at a gallery (powder, culture) | Snowboard at the mountain (powder, athletic) | out-of-context vs expected setting |
| r2-collide-04 | collide | Chef plus DJ (culture, electric) | Chef plus menu (artisan, warm) | crossover vs classic pairing |
| r2-collide-05 | collide | Mashup (culture, electric) | Original recipe (artisan, warm) | remix vs faithful |
| r2-collide-06 | collide | Streetwear on the runway (street, elevated) | Couture on the runway (elevated, editorial) | high-low vs high-high |
| r2-collide-07 | collide | Athlete as artist (athletic, culture) | Athlete as athlete (athletic, mainstream) | unexpected role vs expected |
| r2-collide-08 | collide | Ice and fire (powder, electric) | Ice and ice (powder, fresh) | contrast vs harmony |
| r2-collide-09 | collide | New city every time (global, fresh) | Same city, better (concrete, warm) | new terrain vs depth in one place |
| r2-collide-10 | collide | Strangers at one table (intimate, culture) | Friends at one table (intimate, warm) | new mix vs familiar circle |
| r2-collide-11 | collide | Brand meets band (culture, spectacle) | Brand meets brand (mainstream, concrete) | culture collab vs co-marketing |
| r2-collide-12 | collide | Swap the venue (fresh, raw) | Book the usual (mainstream, warm) | surprise setting vs reliable |
| r2-collide-13 | collide | Remix the classic (fresh, street) | Restore the classic (artisan, elevated) | reinterpret vs preserve |
| r2-collide-14 | collide | Cold plunge after the party (powder, nocturnal) | Nightcap after the party (warm, nocturnal) | jolt vs comfort |
| r2-collide-15 | collide | Global sound, local crowd (global, street) | Local sound, local crowd (street, warm) | import vs homegrown |
| r2-collide-16 | collide | Wildcard guest (mysterious, electric) | Confirmed lineup (mainstream, concrete) | surprise vs certainty |
| r2-voice-01 | voice | Say it straight (warm, raw) | Say it beautifully (editorial, elevated) | candid voice vs crafted voice |
| r2-voice-02 | voice | Inside joke (cult, intimate) | Big reveal (spectacle, global) | insider tone vs broadcast |
| r2-voice-03 | voice | Handwritten note (warm, artisan) | Press release (concrete, editorial) | personal touch vs official |
| r2-voice-04 | voice | Limited drop (fresh, cult) | Crowd favorite (mainstream, intimate) | scarcity vs beloved |
| r2-voice-05 | voice | Text back (warm, intimate) | Auto-reply (concrete, anonymity) | human vs system |
| r2-voice-06 | voice | Behind the scenes (raw, intimate) | Final campaign (spectacle, editorial) | process shown vs polish shown |
| r2-voice-07 | voice | Dry humor (powder, mysterious) | Big laugh (warm, spectacle) | cool deadpan vs open warmth |
| r2-voice-08 | voice | Three words (fresh, powder) | Three paragraphs (editorial, intimate) | concise vs explained |
| r2-voice-09 | voice | First names (warm, intimate) | Job titles (concrete, elevated) | people vs hierarchy |
| r2-voice-10 | voice | Cold open (powder, electric) | Warm welcome (warm, intimate) | ice vs hug |
| r2-voice-11 | voice | Lowercase (fresh, street) | Title Case (editorial, elevated) | casual vs formal |
| r2-voice-12 | voice | Honest no (raw, warm) | Polite maybe (anonymity, mainstream) | candor vs safety |
| r2-voice-13 | voice | Show the scars (raw, intimate) | Show the trophy (spectacle, elevated) | vulnerable vs triumphant |
| r2-voice-14 | voice | Nickname (warm, street) | Full name (editorial, elevated) | familiar vs formal |
| r2-voice-15 | voice | Chill (powder, fresh) | Hyped (electric, spectacle) | cool calm vs high energy |
| r2-voice-16 | voice | Postcard (warm, global) | Newsletter (concrete, mainstream) | personal note vs broadcast |
