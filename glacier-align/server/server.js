'use strict';

// Zero-dependency server. From this directory: node server.js
// Serves the static game and a small JSON API. Identity is the unguessable
// link token. Missing or unknown tokens get an empty 404.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { PLAYERS, loadDeck, publicState, validatePick, canContinue } = require('./game');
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
  writeAtomic(DATA, state);
  writeLinks(LINKS, baseUrl(), state);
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
  const cache = ext === '.html' ? 'no-store' : 'public, max-age=86400';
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
    send(res, 200, publicState(cards, state, playerId));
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
      history.push({ resetAt: new Date().toISOString(), picks: snapshot });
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
      console.error('request failed');
      if (!res.headersSent) send(res, 500, { error: 'error' });
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendEmpty(res, 404);
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    serveFile(res, path.join(PUBLIC, 'index.html'));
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
