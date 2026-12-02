'use strict';

const assert = require('assert');
const path = require('path');
const { loadPool, newDrawState, drawDay, orderFor, toDeckFile } = require('./draw');
const { loadDeck } = require('../../server/game');

const pool = loadPool(path.join(__dirname, 'pool.json'));
const axes = Object.keys(pool.axes);
let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log('ok', name); }
function days(n, start) {
  const out = [];
  const d = new Date(Date.UTC(2026, 11, start || 1));
  for (let i = 0; i < n; i++) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}
function axisOf(id) { return pool.cards.find((c) => c.id === id).axis; }

check('pool has stable unique ids, 96 cards, 16 per axis', () => {
  assert.strictEqual(pool.cards.length, 96);
  assert.strictEqual(new Set(pool.cards.map((c) => c.id)).size, 96);
  for (const a of axes) assert.strictEqual(pool.cards.filter((c) => c.axis === a).length, 16);
});

check('each daily draw is 30 unique cards, 5 per axis', () => {
  const st = newDrawState('seed-a');
  for (const day of days(10)) {
    const ids = drawDay(st, pool, day);
    assert.strictEqual(ids.length, 30);
    assert.strictEqual(new Set(ids).size, 30);
    for (const a of axes) assert.strictEqual(ids.filter((id) => axisOf(id) === a).length, 5, day + ' ' + a);
  }
});

check('no repeats until the pool is used up', () => {
  const st = newDrawState('seed-b');
  const seen = new Set();
  // 96 cards / 30 per day: days 1-3 use 90 distinct cards with no repeats.
  for (const day of days(3)) for (const id of drawDay(st, pool, day)) {
    assert.ok(!seen.has(id), 'repeat before exhaustion: ' + id);
    seen.add(id);
  }
  assert.strictEqual(seen.size, 90);
  // Day 4 must include the 6 never-drawn cards (one left on each axis).
  const left = pool.cards.map((c) => c.id).filter((id) => !seen.has(id));
  assert.strictEqual(left.length, 6);
  const d4 = drawDay(st, pool, days(4)[3]);
  for (const id of left) assert.ok(d4.includes(id), 'leftover not drawn first: ' + id);
});

check('reshuffles after exhaustion and keeps going', () => {
  const st = newDrawState('seed-c');
  const all = days(12);
  for (const day of all) drawDay(st, pool, day);
  for (const a of axes) assert.ok(st.axes[a].cycle >= 2, 'axis ' + a + ' cycle ' + st.axes[a].cycle);
  // Within one cycle of an axis, nothing repeats.
  for (const a of axes) assert.strictEqual(new Set(st.axes[a].used).size, st.axes[a].used.length);
});

check('same deck for every player on the same day; reading again does not redraw', () => {
  const st = newDrawState('seed-d');
  const first = drawDay(st, pool, '2026-12-02');
  const again = drawDay(st, pool, '2026-12-02');
  assert.deepStrictEqual(again, first);
  // players share the day's ids; orderFor only permutes
  const crow = orderFor(first, '2026-12-02', 'crow-test', 0);
  const jordan = orderFor(first, '2026-12-02', 'jordan', 0);
  assert.deepStrictEqual([...crow].sort(), [...first].sort());
  assert.deepStrictEqual([...jordan].sort(), [...first].sort());
});

check('deterministic resume from saved state (JSON round trip)', () => {
  const a = newDrawState('seed-e');
  drawDay(a, pool, '2026-12-01');
  const saved = JSON.parse(JSON.stringify(a));
  const next1 = drawDay(a, pool, '2026-12-02');
  const next2 = drawDay(saved, pool, '2026-12-02');
  assert.deepStrictEqual(next2, next1);
  // Same seed from scratch gives the same sequence too.
  const b = newDrawState('seed-e');
  drawDay(b, pool, '2026-12-01');
  assert.deepStrictEqual(drawDay(b, pool, '2026-12-02'), next1);
  // Per-player order is stable on reload.
  assert.deepStrictEqual(orderFor(next1, '2026-12-02', 'coby', 1), orderFor(next1, '2026-12-02', 'coby', 1));
});

check('rendered daily deck passes the existing loadDeck validator', () => {
  const st = newDrawState('seed-f');
  const ids = drawDay(st, pool, '2026-12-02');
  const doc = toDeckFile(pool, ids, '2026-12-02');
  const cards = loadDeck(doc);
  assert.strictEqual(cards.length, 30);
  assert.deepStrictEqual(cards.map((c) => c.id), ids);
});

console.log(passed + ' checks passed');
