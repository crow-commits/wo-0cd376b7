'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PLAYERS } = require('./game');

function emptyPicks() {
  const out = {};
  for (const player of PLAYERS) out[player.id] = {};
  return out;
}

function defaultState() {
  return { version: 1, tokens: {}, picks: emptyPicks() };
}

let queue = Promise.resolve();

function withLock(fn) {
  const run = queue.then(() => fn());
  queue = run.then(() => {}, () => {});
  return run;
}

function readState(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  const data = JSON.parse(raw);
  if (!data || typeof data !== 'object') throw new Error('State file is not an object');
  if (!data.tokens || typeof data.tokens !== 'object') data.tokens = {};
  if (!data.picks || typeof data.picks !== 'object') data.picks = emptyPicks();
  for (const player of PLAYERS) {
    if (!data.picks[player.id] || typeof data.picks[player.id] !== 'object') {
      data.picks[player.id] = {};
    }
  }
  return data;
}

function writeAtomic(file, obj) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    '.' + path.basename(file) + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp'
  );
  const data = JSON.stringify(obj, null, 2) + '\n';
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function mintToken() {
  // 32 bytes is 256 bits, well past the 128-bit floor. base64url is URL-safe.
  return crypto.randomBytes(32).toString('base64url');
}

function ensureTokens(state) {
  let minted = false;
  for (const player of PLAYERS) {
    const current = state.tokens[player.id];
    if (typeof current !== 'string' || current.length < 22) {
      state.tokens[player.id] = mintToken();
      minted = true;
    }
  }
  return minted;
}

function playerFromToken(state, token) {
  if (!token || typeof token !== 'string') return null;
  let presented;
  try {
    presented = Buffer.from(token);
  } catch (err) {
    return null;
  }
  for (const player of PLAYERS) {
    const known = state.tokens[player.id];
    if (typeof known !== 'string') continue;
    const expected = Buffer.from(known);
    if (expected.length !== presented.length) continue;
    if (crypto.timingSafeEqual(expected, presented)) return player.id;
  }
  return null;
}

function secretsMatch(header, secret) {
  if (!secret || !header) return false;
  const ha = crypto.createHash('sha256').update(String(header)).digest();
  const hb = crypto.createHash('sha256').update(String(secret)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function formatLinks(baseUrl, state) {
  return PLAYERS.map((player) => player.name + '  ' + baseUrl + '/p/' + state.tokens[player.id]).join('\n');
}

function writeLinks(file, baseUrl, state) {
  const lines = [
    'Glacier Align Test — personal links',
    'These are secrets. Do not commit this file.',
    '',
  ];
  for (const player of PLAYERS) {
    lines.push(player.name + '\t' + baseUrl + '/p/' + state.tokens[player.id]);
  }
  lines.push('');
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, lines.join('\n'));
  fs.renameSync(tmp, file);
}

module.exports = {
  emptyPicks,
  defaultState,
  withLock,
  readState,
  writeAtomic,
  ensureTokens,
  playerFromToken,
  secretsMatch,
  formatLinks,
  writeLinks,
};
