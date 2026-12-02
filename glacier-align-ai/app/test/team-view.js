'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadDeck, publicState, latestFinishedRun, allTeamFinished, teamFingerprint, buildAiTeam, PLAYERS, activeTotal } = require('../server/game');

const cards = loadDeck(JSON.parse(fs.readFileSync(path.join(__dirname, '../cards.json'), 'utf8')));
const total = activeTotal(cards);

function all(side) {
  const picks = {};
  for (let n = 1; n <= total; n++) picks[String(n)] = side;
  return picks;
}

function half() {
  const picks = {};
  for (let n = 1; n <= total; n++) picks[String(n)] = n % 2 === 1 ? 'left' : 'right';
  return picks;
}

function words(list) {
  return list.map((word, i) => ({ word: word, reason: 'Chose Burgers over Pizza, chose a second option over another one.' }));
}

function rec(id, list) {
  return { runId: id, status: 'done', words: words(list), finishedAt: '2026-12-01T00:00:00.000Z' };
}

function base() {
  return {
    version: 1,
    tokens: { 'crow-test': 't-c', jordan: 't-j', coby: 't-coby' },
    picks: { 'crow-test': {}, jordan: {}, coby: {} },
    ai: {},
    pickHistory: {},
  };
}

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log('ok', name);
}

check('incomplete runs do not unlock the team', () => {
  const state = base();
  state.picks['crow-test'] = all('left');
  state.ai['crow-test'] = rec('r1', ['bold', 'dynamic', 'urban', 'adventurous', 'social']);
  state.picks.jordan = all('left');
  state.ai.jordan = rec('r2', ['bold', 'curious', 'modern', 'playful', 'warm']);
  // coby mid-game, no history
  state.picks.coby = { '1': 'left', '2': 'right' };
  assert.strictEqual(allTeamFinished(state, cards), false);
  const view = publicState(cards, state, 'crow-test');
  assert.strictEqual(view.allFinished, false);
  assert.strictEqual(view.team, null);
  assert.strictEqual(view.roster.find((p) => p.id === 'coby').finished, false);
});

check('errored current AI does not count if there is no prior run', () => {
  const state = base();
  for (const id of ['crow-test', 'jordan', 'coby']) {
    state.picks[id] = all('left');
    state.ai[id] = { runId: 'x', status: 'error', error: 'timeout' };
  }
  assert.strictEqual(allTeamFinished(state, cards), false);
  assert.strictEqual(publicState(cards, state, 'jordan').team, null);
});

check('mid-replay keeps the last finished run; earlier history is ignored', () => {
  const state = base();
  state.pickHistory['crow-test'] = [
    { resetAt: '2026-11-01T00:00:00.000Z', picks: all('left'), ai: rec('old', ['stale', 'dated', 'prior', 'early', 'first']) },
    { resetAt: '2026-12-01T00:00:00.000Z', picks: all('left'), ai: rec('new', ['bold', 'dynamic', 'urban', 'adventurous', 'social']) },
  ];
  state.picks['crow-test'] = { '1': 'right' }; // mid-replay
  delete state.ai['crow-test'];
  const run = latestFinishedRun(state, 'crow-test', total);
  assert.ok(run);
  assert.strictEqual(run.runId, 'new');
  assert.deepStrictEqual(run.words.map((w) => w.word), ['bold', 'dynamic', 'urban', 'adventurous', 'social']);
  assert.ok(!run.words.some((w) => w.word === 'stale'));
});

check('a new finished run replaces the old words and changes the fingerprint', () => {
  const state = base();
  state.pickHistory['crow-test'] = [
    { resetAt: '2026-12-01T00:00:00.000Z', picks: all('left'), ai: rec('old', ['bold', 'dynamic', 'urban', 'adventurous', 'social']) },
  ];
  state.picks.jordan = all('left');
  state.ai.jordan = rec('j', ['bold', 'intimate', 'curious', 'modern', 'playful']);
  state.picks.coby = all('right');
  state.ai.coby = rec('c', ['intimate', 'quiet', 'crafted', 'careful', 'warm']);
  // crow still mid-replay with last run "old"
  const before = teamFingerprint(state, cards);
  const midTeam = buildAiTeam(cards, state, null);
  assert.ok(midTeam.players.find((p) => p.id === 'crow-test').topWords.some((w) => w.id === 'bold'));
  assert.ok(midTeam.players.find((p) => p.id === 'crow-test').topWords.every((w) => w.id !== 'intimate'));
  // crow finishes a new all-right run
  state.picks['crow-test'] = all('right');
  state.ai['crow-test'] = rec('fresh', ['intimate', 'quiet', 'crafted', 'careful', 'warm']);
  const after = teamFingerprint(state, cards);
  assert.notStrictEqual(before, after);
  const next = buildAiTeam(cards, state, null);
  const crowWords = next.players.find((p) => p.id === 'crow-test').topWords.map((w) => w.id);
  assert.deepStrictEqual(crowWords, ['intimate', 'quiet', 'crafted', 'careful', 'warm']);
  assert.ok(!crowWords.includes('bold'));
  assert.ok(!crowWords.includes('dynamic'));
  const intimate = next.sharedAll.find((w) => w.id === 'intimate');
  assert.ok(intimate && intimate.who.length === 3);
});

check('team payload only appears when all three have a finished run', () => {
  const state = base();
  state.picks['crow-test'] = all('left');
  state.ai['crow-test'] = rec('r1', ['bold', 'dynamic', 'urban', 'adventurous', 'social']);
  state.picks.jordan = half();
  state.ai.jordan = rec('r2', ['bold', 'intimate', 'curious', 'modern', 'playful']);
  state.picks.coby = all('right');
  state.ai.coby = rec('r3', ['intimate', 'quiet', 'crafted', 'careful', 'warm']);
  const view = publicState(cards, state, 'jordan');
  assert.strictEqual(view.allFinished, true);
  assert.ok(view.team);
  assert.ok(view.team.sharedTwo.some((w) => w.id === 'bold'));
  assert.ok(view.team.sharedTwo.some((w) => w.id === 'intimate'));
  assert.ok(view.team.agreements.length + view.team.splits.length === 30);
  // unauthenticated shape: team is only on this publicState (caller must be authed)
  const waiting = publicState(cards, { ...state, picks: { ...state.picks, coby: {} }, ai: { ...state.ai, coby: undefined }, pickHistory: {} }, 'jordan');
  // coby cleared
  const cleared = JSON.parse(JSON.stringify(state));
  cleared.picks.coby = {};
  delete cleared.ai.coby;
  const locked = publicState(cards, cleared, 'jordan');
  assert.strictEqual(locked.team, null);
  assert.strictEqual(locked.allFinished, false);
});

console.log(passed + ' checks passed');
