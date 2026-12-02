'use strict';

const crypto = require('crypto');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;

function normalizePin(pin) {
  const s = String(pin == null ? '' : pin).trim();
  return /^\d{4}$/.test(s) ? s : null;
}

function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pin, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
  });
  return {
    alg: 'scrypt',
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
    salt: salt.toString('base64'),
    hash: hash.toString('base64'),
  };
}

function verifyPin(record, pin) {
  if (!record || record.alg !== 'scrypt' || !record.salt || !record.hash) return false;
  const expected = Buffer.from(record.hash, 'base64');
  if (!expected.length) return false;
  const actual = crypto.scryptSync(pin, Buffer.from(record.salt, 'base64'), expected.length, {
    N: record.N || SCRYPT.N,
    r: record.r || SCRYPT.r,
    p: record.p || SCRYPT.p,
  });
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function lockStatus(state, id) {
  const lock = (state.pinLock && state.pinLock[id]) || {};
  const until = lock.lockedUntil ? Date.parse(lock.lockedUntil) : 0;
  if (until && Date.now() < until) {
    return {
      locked: true,
      retryAfter: Math.max(1, Math.ceil((until - Date.now()) / 1000)),
      fails: lock.fails || 0,
    };
  }
  const fails = until && Date.now() >= until ? 0 : (lock.fails || 0);
  return { locked: false, retryAfter: 0, fails: fails };
}

function recordFail(state, id) {
  if (!state.pinLock || typeof state.pinLock !== 'object') state.pinLock = {};
  const prev = lockStatus(state, id);
  const fails = prev.fails + 1;
  const rec = { fails: fails };
  if (fails >= MAX_FAILS) rec.lockedUntil = new Date(Date.now() + LOCK_MS).toISOString();
  state.pinLock[id] = rec;
  return lockStatus(state, id);
}

function recordSuccess(state, id) {
  if (state.pinLock && Object.prototype.hasOwnProperty.call(state.pinLock, id)) {
    delete state.pinLock[id];
  }
}

module.exports = {
  normalizePin,
  hashPin,
  verifyPin,
  lockStatus,
  recordFail,
  recordSuccess,
  MAX_FAILS,
  LOCK_MS,
};
