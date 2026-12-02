'use strict';

// Zero-dependency server. From this directory: node server.js
// Serves the static game and a small JSON API. Identity is the unguessable
// link token. Missing or unknown tokens get an empty 404.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PLAYERS, loadDeck, publicState, validatePick, canContinue, answeredCount, activeTotal } = require('./game');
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
const CARDS = path.join(__dirname, '..', 'cards.json');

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

let aiCurrent = null;
async function pumpAi() {
  if (aiBusy) return;
  const job = aiQueue.shift();
  if (!job) return;
  aiBusy = true;
  aiCurrent = job.runId;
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
    writeAtomic(DATA, fresh);
  });
  aiBusy = false;
  aiCurrent = null;
  setImmediate(pumpAi);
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
    if (finishedPlayer(state, playerId) && !(state.ai && state.ai[playerId])) {
      await withLock(() => {
        const fresh = currentState();
        if (ensureAiJob(fresh, playerId, false)) writeAtomic(DATA, fresh);
        view = publicState(cards, fresh, playerId);
      });
    } else {
      if (state.ai && state.ai[playerId] && state.ai[playerId].status === 'pending') ensureAiJob(state, playerId, false);
      view = publicState(cards, state, playerId);
    }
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
