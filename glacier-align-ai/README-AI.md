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
