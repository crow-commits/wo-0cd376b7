'use strict';

// DRAFT, not loaded by the live server. Daily 30-card deck drawn from pool.json.
//
// - Same deck for every player on a given day (team card comparisons stay valid).
// - 5 cards per axis per day, from a per-axis shuffled queue. No card repeats
//   until its axis queue is used up; then that queue is reshuffled (new cycle).
// - Deterministic: the order comes from a seeded PRNG (seed + axis + cycle).
// - Resumable: drawDay() saves the day's ids in draw state the first time and
//   returns the saved ids after that. Call it inside the existing state lock.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PER_AXIS = 5;

function loadPool(file) {
  return JSON.parse(fs.readFileSync(file || path.join(__dirname, 'pool.json'), 'utf8'));
}

function seedInt(text) {
  return crypto.createHash('sha256').update(String(text)).digest().readUInt32LE(0);
}

// mulberry32
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, seedText) {
  const out = list.slice();
  const rand = rng(seedInt(seedText));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function axesOf(pool) {
  return Object.keys(pool.axes);
}

function idsByAxis(pool) {
  const out = {};
  for (const axis of axesOf(pool)) out[axis] = [];
  for (const card of pool.cards) out[card.axis].push(card.id);
  for (const axis of Object.keys(out)) out[axis].sort();
  return out;
}

function newDrawState(seed) {
  return { seed: String(seed || crypto.randomBytes(8).toString('hex')), axes: {}, days: {} };
}

function axisQueue(drawState, pool, axis) {
  let q = drawState.axes[axis];
  if (!q) {
    q = { cycle: 0, cursor: 0, used: [] };
    drawState.axes[axis] = q;
  }
  q.order = shuffled(idsByAxis(pool)[axis], drawState.seed + ':' + axis + ':' + q.cycle);
  return q;
}

function takeFromAxis(drawState, pool, axis, n, exclude) {
  const taken = [];
  let q = axisQueue(drawState, pool, axis);
  let guard = 0;
  while (taken.length < n) {
    if (guard++ > 1000) throw new Error('draw: axis ' + axis + ' cannot fill');
    if (q.cursor >= q.order.length) {
      q.cycle += 1;
      q.cursor = 0;
      q.used = [];
      q = axisQueue(drawState, pool, axis);
    }
    const id = q.order[q.cursor];
    q.cursor += 1;
    if (exclude.has(id) || taken.includes(id)) continue;   // already in today's deck after a reshuffle
    q.used.push(id);
    taken.push(id);
  }
  delete q.order;   // derivable from seed + cycle; keep state small
  return taken;
}

// Returns the day's 30 card ids. Saves them on first call; later calls only read.
function drawDay(drawState, pool, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('draw: day must be YYYY-MM-DD');
  if (drawState.days[day]) return drawState.days[day].ids.slice();
  const ids = [];
  const today = new Set();
  for (const axis of axesOf(pool)) {
    const per = pool.perAxisPerDraw || PER_AXIS;
    for (const id of takeFromAxis(drawState, pool, axis, per, today)) {
      ids.push(id);
      today.add(id);
    }
  }
  // Interleave axes so a day's deck doesn't run axis by axis.
  const order = shuffled(ids, drawState.seed + ':day:' + day);
  drawState.days[day] = { ids: order, drawnAt: new Date().toISOString() };
  return order.slice();
}

// Optional per-player order for one run. Save the result on the run.
function orderFor(dayIds, day, playerId, runIndex) {
  return shuffled(dayIds, 'order:' + day + ':' + playerId + ':' + (runIndex || 0));
}

// Renders a day's ids into the current cards.json shape (numbers 1..30 plus id),
// so the existing server can play a draft deck on a throwaway.
function toDeckFile(pool, ids, day) {
  const byId = new Map(pool.cards.map((c) => [c.id, c]));
  const traitCounts = {};
  for (const t of pool.traits) traitCounts[t] = 0;
  const cards = ids.map((id, i) => {
    const c = byId.get(id);
    for (const side of ['left', 'right']) for (const t of c[side].traits) traitCounts[t] += 1;
    return {
      number: i + 1,
      id: c.id,
      axis: c.axis,
      left: { name: c.left.name, traits: c.left.traits.slice() },
      right: { name: c.right.name, traits: c.right.traits.slice() },
    };
  });
  return {
    title: 'Glacier Align round 2 DRAFT daily deck ' + day,
    status: 'Draft daily draw. Not the live deck.',
    prepared: day,
    notes: 'Drawn from decks/round2-draft/pool.json. Numbers are positions for this day only; ids are stable.',
    traits: pool.traits.slice(),
    trait_counts: traitCounts,
    rounds: [{ name: 'Round 1', cards: cards }],
  };
}

module.exports = { loadPool, newDrawState, drawDay, orderFor, toDeckFile, shuffled, PER_AXIS };

if (require.main === module) {
  // node draw.js <day> <out.json> [seed]
  const [day, out, seed] = process.argv.slice(2);
  const pool = loadPool();
  const state = newDrawState(seed || 'throwaway');
  const ids = drawDay(state, pool, day);
  fs.writeFileSync(out, JSON.stringify(toDeckFile(pool, ids, day), null, 2) + '\n');
  console.log('drew', ids.length, 'cards for', day, '->', out);
}
