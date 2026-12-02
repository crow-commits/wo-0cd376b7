# Glacier Align — AI results (test version)

A separate copy of the game where the results come only from an AI. No trait points,
no tally, no word tags: when the player finishes card 30, the server sends all 30
"chose X over Y" pairs to a local open-weights model and shows five adjectives
describing Glacier as a marketing company, each with a one-line reason.

* One player only (`crow-test`), port 18760, own data dir, own Cloudflare quick tunnel.
* `app/server/ai.js` is the provider layer: `ALIGN_AI_PROVIDER=ollama|xai|openai`,
  `ALIGN_AI_MODEL`, `ALIGN_AI_URL`, `ALIGN_AI_TIMEOUT_MS` (default 120000),
  `ALIGN_AI_THREADS`. Keys only from env (`XAI_API_KEY` / `OPENAI_API_KEY`); never
  sent to the client or logged. Default and tested: Ollama + `qwen2.5:7b-instruct`.
* Output is validated: exactly 5 unique lowercase single-word adjectives; noun /
  option-name / colour / off-brand blocklist plus noun-suffix check; reasons
  trimmed to <=140 chars and rejected if they cite a pick backwards. The model ranks 6
  candidates and the first 5 valid ones are kept; one retry with the problems fed back.
* Job runs server-side (one at a time); the client polls `/api/me` (each request has
  the 8 s timeout). While the job runs, a full-screen branded hold screen (wordmark,
  snow, rotating status lines; respects prefers-reduced-motion) is shown and the
  results page stays hidden and empty. When all five words are ready the results
  appear fully filled in. On failure, "Try again" (`POST /api/ai-retry`) stays on the
  hold screen. The result is saved in `state.ai[player]` so reloads keep it (or keep
  showing the loader if the job is still pending); Play again (`/api/reset-me`) moves
  it into the `pickHistory` entry.
* `ALIGN_AI_TEST_HOOKS=1` + a file `data/ai-fail-next` forces the next job to fail (retry test).

Run: `./run.sh start|stop|status|restart-server`. Test: `python3 test/ai_drive.py <base-url> <shot-prefix>`.
Bench: `node bench.js <model> left|right|mix [n]`.

* Shared link: the site root (or `/play`) is a name picker. After choosing a name the player enters a 4-digit PIN. The server returns that player's token only when the PIN is right, then the existing game flow runs. Sessions are remembered in the browser; Not you? Switch forgets them. Personal `/p/<token>` links still work. Play again stays Crow-only. Wrong PINs are rate-limited (5 tries, then a 5-minute lockout). Only salted hashes are stored in state.

## Team Five (Dec 2)

Five new words for the three players as one, from the 15 words in their latest finished runs. Shown on the team page (Words tab) only when all three have finished, and only in the signed-in `/api/me`.

- Background job, keyed by the team fingerprint (the three latest runIds), cached in `state.teamFive` next to `teamSynthesis`. A new finished run changes the fingerprint and regenerates.
- Bounded: `ALIGN_TEAM_FIVE_ATTEMPT_MS` (75 s per model call, up to 3 calls with validation feedback), `ALIGN_TEAM_FIVE_DEADLINE_MS` (150 s per job), `ALIGN_TEAM_FIVE_TRIES` (2 jobs per fingerprint, `ALIGN_TEAM_FIVE_RETRY_MS` 30 s apart). A player's own five-word job always runs before team jobs.
- The client never waits on the model: it polls `/api/me` (8 s per request) every 3 s and shows "Working on the team's five…" while pending, or "Team words unavailable right now." after a failure or timeout.
- Validation: 5 single lowercase words (a hyphen is allowed), none equal to or a trivial variant of any player word (stem, one-letter edit, containment, hyphen parts), no corporate or generic filler, and a plain one-sentence reason for each.
- Test hook (only with `ALIGN_AI_TEST_HOOKS=1`): create `team-five-fail-next` in the data dir to force the next Team Five job to time out.

## Round 2 draft deck (not live)

`app/decks/round2-draft/` holds a 96-card pool, a daily draw module and tests. The live server does not read it. `ALIGN_CARDS_PATH` lets a throwaway server play a rendered daily deck; the real server leaves it unset and keeps `app/cards.json`.
