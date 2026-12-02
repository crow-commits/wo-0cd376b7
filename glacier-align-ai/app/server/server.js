'use strict';

// Zero-dependency server. From this directory: node server.js
// Serves the static game and a small JSON API. Identity is the unguessable
// link token. Missing or unknown tokens get an empty 404.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PLAYERS, loadDeck, publicState, validatePick, canContinue, answeredCount, activeTotal, allTeamFinished, teamFingerprint, buildAiTeam } = require('./game');
const pin = require('./pin');
const ai = require('./ai');
const { canSelfReset } = require('./config');
const {
  defaultState,
  withLock,
  readState,
  writeAtomic,
  ensureTokens,
  playerFromToken,
  secretsMatch,
  formatLinks,
  writeLinks,
  emptyPicks,
} = require('./store');

const PORT = Number(process.env.PORT || 3000);
const DATA = process.env.ALIGN_DATA_PATH || path.join(__dirname, '..', 'data', 'state.json');
const LINKS = process.env.ALIGN_LINKS_PATH || path.join(__dirname, '..', 'data', 'links.txt');
const RESET_SECRET = process.env.ALIGN_RESET_SECRET || '';
const PUBLIC = path.join(__dirname, '..', 'public');
// ALIGN_CARDS_PATH lets a throwaway play a draft deck; the live server leaves it unset.
const CARDS = process.env.ALIGN_CARDS_PATH || path.join(__dirname, '..', 'cards.json');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};

function baseUrl() {
  const fromEnv = process.env.ALIGN_BASE_URL;
  if (fromEnv) return String(fromEnv).replace(/\/+$/, '');
  return 'http://127.0.0.1:' + PORT;
}

function loadCards() {
  return loadDeck(JSON.parse(fs.readFileSync(CARDS, 'utf8')));
}

let cards;

// ---- AI result jobs -------------------------------------------------------
// One job at a time (the local model is CPU-bound). A job is keyed by runId so
// a Play again during a job can never write an old result onto a new run.
const aiQueue = [];
let aiBusy = false;

function finishedPlayer(state, playerId) {
  return answeredCount(state.picks[playerId] || {}, activeTotal(cards)) >= activeTotal(cards);
}

// Must be called inside withLock with a fresh state; returns true if it changed state.
function ensureAiJob(state, playerId, force) {
  if (!finishedPlayer(state, playerId)) return false;
  if (!state.ai || typeof state.ai !== 'object') state.ai = {};
  const rec = state.ai[playerId];
  if (rec && !force && (rec.status === 'done' || rec.status === 'pending' || rec.status === 'error')) {
    if (rec.status === 'pending' && !aiQueue.some((j) => j.runId === rec.runId) && aiCurrent !== rec.runId) {
      aiQueue.push({ playerId: playerId, runId: rec.runId });
      pumpAi();
    }
    return false;
  }
  const runId = crypto.randomBytes(8).toString('hex');
  state.ai[playerId] = { runId: runId, status: 'pending', startedAt: new Date().toISOString(), tries: ((rec && rec.tries) || 0) + 1 };
  aiQueue.push({ playerId: playerId, runId: runId });
  setImmediate(pumpAi);
  return true;
}

// Must be called inside withLock. Starts at most one synthesis job per fingerprint.
function ensureTeamJob(state) {
  if (!allTeamFinished(state, cards)) return false;
  const key = teamFingerprint(state, cards);
  if (!key || key.split('|').some((part) => !part || part === '-')) return false;
  const rec = state.teamSynthesis;
  if (rec && rec.key === key && (rec.status === 'done' || rec.status === 'pending' || rec.status === 'error')) {
    if (rec.status === 'pending' && !aiQueue.some((j) => j.kind === 'team' && j.key === key) && aiCurrent !== key) {
      aiQueue.push({ kind: 'team', key: key, runId: key });
      setImmediate(pumpAi);
    }
    return false;
  }
  state.teamSynthesis = { key: key, status: 'pending', startedAt: new Date().toISOString() };
  aiQueue.push({ kind: 'team', key: key, runId: key });
  setImmediate(pumpAi);
  return true;
}

// ---- Team Five ------------------------------------------------------------
// Cached per team fingerprint (the three latest runIds), next to teamSynthesis.
// The model call is bounded: per attempt (ALIGN_TEAM_FIVE_ATTEMPT_MS, in ai.js),
// per job (ALIGN_TEAM_FIVE_DEADLINE_MS), and per fingerprint (ALIGN_TEAM_FIVE_TRIES jobs,
// RETRY_MS apart). Clients only ever read the cached record through /api/me.
const FIVE_DEADLINE_MS = Number(process.env.ALIGN_TEAM_FIVE_DEADLINE_MS || 150000);
const FIVE_TRIES = Math.max(1, Number(process.env.ALIGN_TEAM_FIVE_TRIES || 2));
const FIVE_RETRY_MS = Number(process.env.ALIGN_TEAM_FIVE_RETRY_MS || 30000);

function fiveJobId(key) { return 'five:' + key; }

function queueFive(key) {
  const id = fiveJobId(key);
  if (aiQueue.some((j) => j.runId === id) || aiCurrent === id) return;
  aiQueue.push({ kind: 'five', key: key, runId: id });
  setImmediate(pumpAi);
}

// Must be called inside withLock. Returns true if it changed state.
function ensureTeamFive(state) {
  if (!allTeamFinished(state, cards)) return false;
  const key = teamFingerprint(state, cards);
  if (!key || key.split('|').some((part) => !part || part === '-')) return false;
  const rec = state.teamFive;
  if (rec && rec.key === key) {
    if (rec.status === 'pending') queueFive(key);
    return false;
  }
  state.teamFive = { key: key, status: 'pending', tries: 1, startedAt: new Date().toISOString() };
  queueFive(key);
  return true;
}

function withDeadline(promise, ms) {
  let timer;
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { kind: 'timeout' })), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function runFiveJob(job) {
  const snapshot = currentState();
  if (!allTeamFinished(snapshot, cards) || teamFingerprint(snapshot, cards) !== job.key) return;
  const draft = buildAiTeam(cards, snapshot, null, null);
  if (!draft) return;
  let outcome;
  try {
    const result = await withDeadline(ai.teamFive(draft.players, DATA), FIVE_DEADLINE_MS);
    outcome = { status: 'done', words: result.words, ms: result.ms, attempts: result.attempts, provider: result.provider, model: result.model };
    console.log('ai: team five in ' + result.ms + 'ms (attempts ' + result.attempts + ')');
  } catch (err) {
    outcome = { status: 'error', error: (err && err.kind) || 'error' };
    console.log('ai: team five failed (' + outcome.error + ')');
  }
  let retry = false;
  await withLock(() => {
    const fresh = currentState();
    if (teamFingerprint(fresh, cards) !== job.key) return;   // A newer run finished; drop this.
    const prev = fresh.teamFive && fresh.teamFive.key === job.key ? fresh.teamFive : { tries: 1 };
    const tries = prev.tries || 1;
    fresh.teamFive = Object.assign({
      key: job.key,
      tries: tries,
      startedAt: prev.startedAt || new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    }, outcome);
    if (outcome.status === 'error' && tries < FIVE_TRIES) retry = true;
    writeAtomic(DATA, fresh);
  });
  if (retry) {
    setTimeout(() => {
      withLock(() => {
        const fresh = currentState();
        const rec = fresh.teamFive;
        if (!rec || rec.key !== job.key || rec.status !== 'error') return;
        fresh.teamFive = { key: job.key, status: 'pending', tries: (rec.tries || 1) + 1, startedAt: new Date().toISOString() };
        writeAtomic(DATA, fresh);
        queueFive(job.key);
      }).catch(() => {});
    }, FIVE_RETRY_MS).unref();
  }
}

let aiCurrent = null;

async function runDescribeJob(job) {
  let outcome;
  try {
    const picks = (currentState().picks[job.playerId]) || {};
    const result = await ai.describe(cards, picks, DATA);
    outcome = { status: 'done', words: result.words, ms: result.ms, attempts: result.attempts, provider: result.provider, model: result.model };
    console.log('ai: result in ' + result.ms + 'ms (attempts ' + result.attempts + ')');
  } catch (err) {
    outcome = { status: 'error', error: err && err.kind === 'timeout' ? 'timeout' : (err && err.kind) || 'error' };
    console.log('ai: job failed (' + outcome.error + ')');
  }
  await withLock(() => {
    const fresh = currentState();
    const rec = fresh.ai && fresh.ai[job.playerId];
    if (!rec || rec.runId !== job.runId) return;   // Play again happened; drop it.
    fresh.ai[job.playerId] = Object.assign({ runId: rec.runId, startedAt: rec.startedAt, tries: rec.tries, finishedAt: new Date().toISOString() }, outcome);
    ensureTeamJob(fresh);
    ensureTeamFive(fresh);
    writeAtomic(DATA, fresh);
  });
}

async function runTeamJob(job) {
  const snapshot = currentState();
  if (!allTeamFinished(snapshot, cards) || teamFingerprint(snapshot, cards) !== job.key) return;
  const draft = buildAiTeam(cards, snapshot, null, null);
  if (!draft) return;
  let outcome;
  try {
    const result = await ai.synthesizeTeam(draft.players, DATA);
    outcome = { status: 'done', themes: result.themes, ms: result.ms, attempts: result.attempts, provider: result.provider, model: result.model };
    console.log('ai: team synthesis in ' + result.ms + 'ms (attempts ' + result.attempts + ')');
  } catch (err) {
    outcome = { status: 'error', error: (err && err.kind) || 'error' };
    console.log('ai: team synthesis failed (' + outcome.error + ')');
  }
  await withLock(() => {
    const fresh = currentState();
    if (teamFingerprint(fresh, cards) !== job.key) return;  // A newer run finished; drop this.
    fresh.teamSynthesis = Object.assign({
      key: job.key,
      startedAt: (fresh.teamSynthesis && fresh.teamSynthesis.startedAt) || new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    }, outcome);
    writeAtomic(DATA, fresh);
  });
}

async function pumpAi() {
  if (aiBusy) return;
  // A player's own five words always go before team jobs.
  let at = aiQueue.findIndex((j) => !j.kind);
  if (at < 0) at = 0;
  const job = aiQueue.splice(at, 1)[0];
  if (!job) return;
  aiBusy = true;
  aiCurrent = job.runId;
  try {
    if (job.kind === 'team') await runTeamJob(job);
    else if (job.kind === 'five') await runFiveJob(job);
    else await runDescribeJob(job);
  } finally {
    aiBusy = false;
    aiCurrent = null;
    setImmediate(pumpAi);
  }
}

function boot() {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    console.error('PORT must be an integer from 1 to 65535');
    process.exit(1);
  }
  cards = loadCards();
  let state = readState(DATA);
  if (!state) state = defaultState();
  ensureTokens(state);
  for (const player of PLAYERS) {
    if (!state.picks[player.id]) state.picks[player.id] = {};
  }
  for (const player of PLAYERS) {
    const rec = state.ai && state.ai[player.id];
    if (rec && rec.status === 'pending') aiQueue.push({ playerId: player.id, runId: rec.runId });
  }
  if (state.teamSynthesis && state.teamSynthesis.status === 'pending' && state.teamSynthesis.key) {
    aiQueue.push({ kind: 'team', key: state.teamSynthesis.key, runId: state.teamSynthesis.key });
  } else if (ensureTeamJob(state)) {
    // queued a fresh synthesis; state already updated
  }
  if (state.teamFive && state.teamFive.status === 'pending' && state.teamFive.key) queueFive(state.teamFive.key);
  else ensureTeamFive(state);
  writeAtomic(DATA, state);
  writeLinks(LINKS, baseUrl(), state);
  setImmediate(pumpAi);
  console.log('Glacier Align Test');
  console.log(formatLinks(baseUrl(), state));
  console.log('Links file: ' + LINKS);
  return state;
}

function securityHeaders(extra) {
  return Object.assign({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
  }, extra || {});
}

function send(res, status, body, type) {
  const payload = body == null ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  const headers = securityHeaders({
    'Content-Type': type || (body && typeof body !== 'string' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8'),
    'Content-Length': Buffer.byteLength(payload),
  });
  res.writeHead(status, headers);
  res.end(payload);
}

function sendEmpty(res, status) {
  res.writeHead(status, securityHeaders({ 'Content-Length': '0' }));
  res.end();
}

function tokenFrom(req) {
  const auth = req.headers.authorization || '';
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const header = req.headers['x-align-token'];
  if (typeof header === 'string') return header.trim();
  return '';
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { code: 'large' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function safePublicPath(urlPath) {
  const decoded = decodeURIComponent(urlPath);
  if (decoded.includes('\0')) return null;
  const relative = decoded.replace(/^\/+/, '');
  if (!relative || relative.split('/').some((part) => part === '..' || part === '.')) {
    if (relative === '') return null;
  }
  const full = path.normalize(path.join(PUBLIC, relative));
  if (full !== PUBLIC && !full.startsWith(PUBLIC + path.sep)) return null;
  return full;
}

function serveFile(res, file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    sendEmpty(res, 404);
    return;
  }
  if (!stat.isFile()) {
    sendEmpty(res, 404);
    return;
  }
  const ext = path.extname(file).toLowerCase();
  const type = TYPES[ext];
  if (!type) {
    sendEmpty(res, 404);
    return;
  }
  const cache = ext === '.html' ? 'no-store' : 'no-cache';
  res.writeHead(200, securityHeaders({
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': cache,
  }));
  fs.createReadStream(file).pipe(res);
}

function currentState() {
  return readState(DATA) || defaultState();
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/players' && req.method === 'GET') {
    send(res, 200, {
      players: PLAYERS.map((player) => ({ id: player.id, name: player.name })),
    });
    return;
  }

  if (url.pathname === '/api/enter' && req.method === 'POST') {
    let body;
    try {
      body = JSON.parse(await readBody(req, 2048) || '{}');
    } catch (err) {
      send(res, 400, { error: 'invalid' });
      return;
    }
    const id = body && typeof body.id === 'string' ? body.id.trim() : '';
    const code = pin.normalizePin(body && body.pin);
    const person = PLAYERS.find((player) => player.id === id);
    if (!person || !code) {
      send(res, 400, { error: 'invalid' });
      return;
    }
    let status = 401;
    let payload = { error: 'wrong' };
    await withLock(() => {
      const fresh = currentState();
      const record = fresh.pin && fresh.pin[id];
      if (!record) {
        status = 503;
        payload = { error: 'unavailable' };
        return;
      }
      const lock = pin.lockStatus(fresh, id);
      if (lock.locked) {
        status = 429;
        payload = { error: 'locked', retryAfter: lock.retryAfter };
        return;
      }
      if (!pin.verifyPin(record, code)) {
        const after = pin.recordFail(fresh, id);
        writeAtomic(DATA, fresh);
        if (after.locked) {
          status = 429;
          payload = { error: 'locked', retryAfter: after.retryAfter };
        } else {
          status = 401;
          payload = { error: 'wrong' };
        }
        return;
      }
      pin.recordSuccess(fresh, id);
      writeAtomic(DATA, fresh);
      const token = fresh.tokens && fresh.tokens[id];
      if (typeof token !== 'string' || token.length < 22) {
        status = 503;
        payload = { error: 'unavailable' };
        return;
      }
      status = 200;
      payload = { token: token, id: person.id, name: person.name };
    });
    send(res, status, payload);
    return;
  }

  if (url.pathname === '/api/admin/reset' && req.method === 'POST') {
    const header = req.headers['x-reset-secret'];
    if (!RESET_SECRET || !secretsMatch(header, RESET_SECRET)) {
      sendEmpty(res, 404);
      return;
    }
    await withLock(() => {
      const state = currentState();
      ensureTokens(state);
      state.picks = emptyPicks();
      state.openedRound = {};
      writeAtomic(DATA, state);
    });
    send(res, 200, { ok: true });
    return;
  }

  const state = currentState();
  const playerId = playerFromToken(state, tokenFrom(req));
  if (!playerId) {
    sendEmpty(res, 404);
    if (req.method !== 'GET' && req.method !== 'HEAD') req.resume();
    return;
  }

  if (url.pathname === '/api/me' && req.method === 'GET') {
    let view = null;
    await withLock(() => {
      const fresh = currentState();
      let dirty = false;
      if (finishedPlayer(fresh, playerId) && !(fresh.ai && fresh.ai[playerId])) {
        if (ensureAiJob(fresh, playerId, false)) dirty = true;
      } else if (fresh.ai && fresh.ai[playerId] && fresh.ai[playerId].status === 'pending') {
        ensureAiJob(fresh, playerId, false);
      }
      if (ensureTeamJob(fresh)) dirty = true;
      if (ensureTeamFive(fresh)) dirty = true;
      if (dirty) writeAtomic(DATA, fresh);
      view = publicState(cards, fresh, playerId);
    });
    send(res, 200, view);
    return;
  }

  if (url.pathname === '/api/ai-retry' && req.method === 'POST') {
    try {
      await readBody(req, 2048);
    } catch (err) {
      send(res, 400, { error: 'invalid' });
      return;
    }
    let status = 200;
    let payload = null;
    await withLock(() => {
      const fresh = currentState();
      const rec = fresh.ai && fresh.ai[playerId];
      if (!finishedPlayer(fresh, playerId) || !rec || rec.status !== 'error') {
        status = finishedPlayer(fresh, playerId) ? 200 : 400;
        payload = status === 200 ? publicState(cards, fresh, playerId) : { error: 'invalid' };
        return;
      }
      ensureAiJob(fresh, playerId, true);
      writeAtomic(DATA, fresh);
      payload = publicState(cards, fresh, playerId);
    });
    send(res, status, payload);
    return;
  }

  if (url.pathname === '/api/continue' && req.method === 'POST') {
    try {
      await readBody(req, 2048);
    } catch (err) {
      send(res, 400, { error: 'invalid' });
      return;
    }
    let status = 200;
    let payload = null;
    await withLock(() => {
      const fresh = currentState();
      if (!canContinue(cards, fresh, playerId)) {
        status = 400;
        payload = { error: 'invalid' };
        return;
      }
      if (!fresh.openedRound || typeof fresh.openedRound !== 'object') fresh.openedRound = {};
      fresh.openedRound[playerId] = 2;
      writeAtomic(DATA, fresh);
      payload = publicState(cards, fresh, playerId);
    });
    send(res, status, payload);
    return;
  }

  if (url.pathname === '/api/reset-me' && req.method === 'POST') {
    try {
      await readBody(req, 2048);
    } catch (err) {
      send(res, 400, { error: 'invalid' });
      return;
    }
    if (!canSelfReset(playerId)) {
      send(res, 403, { error: 'forbidden' });
      return;
    }
    let payload = null;
    await withLock(() => {
      const fresh = currentState();
      if (!fresh.pickHistory || typeof fresh.pickHistory !== 'object' || Array.isArray(fresh.pickHistory)) {
        fresh.pickHistory = {};
      }
      const prior = fresh.pickHistory[playerId];
      const history = Array.isArray(prior) ? prior.slice() : [];
      const current = fresh.picks[playerId] || {};
      const snapshot = {};
      Object.keys(current).forEach((key) => { snapshot[key] = current[key]; });
      const entry = { resetAt: new Date().toISOString(), picks: snapshot };
      const prevAi = fresh.ai && fresh.ai[playerId];
      if (prevAi) {
        entry.ai = prevAi;
        delete fresh.ai[playerId];
      }
      history.push(entry);
      fresh.pickHistory[playerId] = history;
      fresh.picks[playerId] = {};
      if (fresh.openedRound && typeof fresh.openedRound === 'object') {
        delete fresh.openedRound[playerId];
      }
      writeAtomic(DATA, fresh);
      payload = publicState(cards, fresh, playerId);
    });
    send(res, 200, payload);
    return;
  }

  if (url.pathname === '/api/pick' && req.method === 'POST') {
    let text;
    try {
      text = await readBody(req, 2048);
    } catch (err) {
      send(res, 400, { error: 'invalid' });
      return;
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch (err) {
      send(res, 400, { error: 'invalid' });
      return;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      send(res, 400, { error: 'invalid' });
      return;
    }
    const card = body.card;
    const side = body.side;
    let status = 200;
    let payload = null;
    await withLock(() => {
      const fresh = currentState();
      const verdict = validatePick(cards, fresh, playerId, card, side);
      if (verdict === 'invalid') {
        status = 400;
        payload = { error: 'invalid' };
        return;
      }
      if (verdict === 'conflict') {
        status = 409;
        payload = { error: 'conflict' };
        return;
      }
      if (verdict === 'ok') {
        fresh.picks[playerId][String(card)] = side;
        ensureAiJob(fresh, playerId, false);
        writeAtomic(DATA, fresh);
      }
      payload = publicState(cards, fresh, playerId);
    });
    send(res, status, payload);
    return;
  }

  sendEmpty(res, 404);
}

function handle(req, res) {
  let url;
  try {
    url = new URL(req.url, 'http://127.0.0.1');
  } catch (err) {
    sendEmpty(res, 400);
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((err) => {
      console.error('request failed', err && err.message);
      if (!res.headersSent) send(res, 500, { error: 'error' });
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendEmpty(res, 404);
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/play') {
    serveFile(res, path.join(PUBLIC, 'play.html'));
    return;
  }

  if (url.pathname.startsWith('/p/')) {
    serveFile(res, path.join(PUBLIC, 'play.html'));
    return;
  }

  const file = safePublicPath(url.pathname);
  if (!file) {
    sendEmpty(res, 404);
    return;
  }
  serveFile(res, file);
}

function listen() {
  const server = http.createServer(handle);
  server.listen(PORT, '0.0.0.0', () => {
    const shown = server.address().port;
    console.log('Listening on ' + shown);
  });
  return server;
}

if (require.main === module) {
  const mintOnly = process.argv.includes('--mint-only');
  boot();
  if (!mintOnly) listen();
}

module.exports = { boot, listen };
