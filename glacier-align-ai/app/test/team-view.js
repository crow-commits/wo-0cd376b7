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

// ---- Team Five ----------------------------------------------------------------
const ai = require('../server/ai');

function finishedTeam() {
  const state = base();
  state.picks['crow-test'] = all('left');
  state.ai['crow-test'] = rec('r1', ['bold', 'dynamic', 'urban', 'adventurous', 'social']);
  state.picks.jordan = half();
  state.ai.jordan = rec('r2', ['bold', 'intimate', 'curious', 'modern', 'playful']);
  state.picks.coby = all('right');
  state.ai.coby = rec('r3', ['intimate', 'quiet', 'crafted', 'careful', 'warm']);
  return state;
}

const GOOD = [
  { word: 'after-hours', reason: 'Late sets and hidden spots run through all three lists.' },
  { word: 'offbeat', reason: 'Curious and playful picks lean away from the obvious.' },
  { word: 'scrappy', reason: 'Crafted, urban work done close to the street.' },
  { word: 'frosty', reason: 'Quiet and careful, with a chill edge.' },
  { word: 'neighborly', reason: 'Warm and social, first names over titles.' },
  { word: 'loud', reason: 'Spare pick in case one fails.' },
  { word: 'loyal', reason: 'Spare pick in case two fail.' },
];

check('Team Five is locked (no team payload) before all three finish', () => {
  const state = finishedTeam();
  state.picks.coby = { '1': 'left' };
  delete state.ai.coby;
  state.teamFive = { key: 'anything', status: 'done', words: GOOD.slice(0, 5) };
  const view = publicState(cards, state, 'crow-test');
  assert.strictEqual(view.team, null);
  assert.ok(!JSON.stringify(view).includes('after-hours'));
});

check('Team Five renders once all three finish and the cache matches the fingerprint', () => {
  const state = finishedTeam();
  const key = teamFingerprint(state, cards);
  state.teamFive = { key: key, status: 'done', words: GOOD.slice(0, 5) };
  const five = publicState(cards, state, 'coby').team.teamFive;
  assert.strictEqual(five.status, 'done');
  assert.deepStrictEqual(five.words.map((w) => w.id), ['after-hours', 'offbeat', 'scrappy', 'frosty', 'neighborly']);
  assert.ok(five.words.every((w) => w.reason.length > 8));
  // pending before the job finishes, and stale cache (old fingerprint) is treated as pending
  state.teamFive = { key: key, status: 'pending' };
  assert.strictEqual(publicState(cards, state, 'coby').team.teamFive.status, 'pending');
  state.teamFive = { key: 'old|key|x', status: 'done', words: GOOD.slice(0, 5) };
  const stale = publicState(cards, state, 'coby').team.teamFive;
  assert.strictEqual(stale.status, 'pending');
  assert.ok(!stale.words);
});

check('Team Five shows the fallback state after an AI failure or timeout', () => {
  const state = finishedTeam();
  const key = teamFingerprint(state, cards);
  for (const error of ['timeout', 'provider', 'invalid']) {
    state.teamFive = { key: key, status: 'error', error: error, tries: 2 };
    const five = publicState(cards, state, 'jordan').team.teamFive;
    assert.deepStrictEqual(five, { status: 'unavailable' });
  }
  // the existing word, theme and card sections are unaffected
  const team = publicState(cards, state, 'jordan').team;
  assert.strictEqual(team.players.length, 3);
  assert.strictEqual(team.agreements.length + team.splits.length, 30);
});

check('validation rejects restated, variant, and corporate words', () => {
  const players = buildAiTeam(cards, finishedTeam(), null, null).players;
  const bad = [
    { word: 'bold', reason: 'Exact player word.' },
    { word: 'bolder', reason: 'Trivial variant of bold.' },
    { word: 'boldly', reason: 'Trivial variant of bold.' },
    { word: 'playfully', reason: 'Trivial variant of playful.' },
    { word: 'warmer', reason: 'Trivial variant of warm.' },
    { word: 'curiously', reason: 'Trivial variant of curious.' },
    { word: 'bold-ish', reason: 'Hyphenated variant of bold.' },
    { word: 'synergy', reason: 'Corporate filler word.' },
    { word: 'innovative', reason: 'Corporate filler word.' },
    { word: 'solutions', reason: 'Corporate filler word.' },
    { word: 'two words', reason: 'Not a single word.' },
    { word: 'Offbeat', reason: '' },
  ];
  const verdict = ai.validateTeamFive(JSON.stringify({ words: bad }), players);
  assert.strictEqual(verdict.ok, false);
  assert.strictEqual(verdict.partial.length, 0);
  for (const word of ['bolder', 'boldly', 'playfully', 'warmer', 'curiously', 'bold-ish']) assert.ok(verdict.problem.includes('"' + word + '" restates'), word);
  for (const word of ['synergy', 'innovative', 'solutions']) assert.ok(verdict.problem.includes('"' + word + '" is corporate'), word);
  const ok = ai.validateTeamFive(JSON.stringify({ words: GOOD }), players);
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.words.length, 5);
});

async function asyncChecks() {
  const players = buildAiTeam(cards, finishedTeam(), null, null).players;

  // retries with feedback, then succeeds
  const prompts = [];
  const result = await ai.teamFive(players, null, {
    attemptMs: 1000,
    call: async (messages) => {
      prompts.push(messages[1].content);
      if (prompts.length === 1) return JSON.stringify({ words: [{ word: 'synergy', reason: 'Corporate.' }, { word: 'boldly', reason: 'Variant of bold.' }] });
      return JSON.stringify({ words: GOOD });
    },
  });
  assert.strictEqual(result.attempts, 2);
  assert.ok(prompts[1].includes('rejected'));
  assert.ok(prompts[0].includes('bold') && prompts[0].includes('careful'));
  passed += 1; console.log('ok Team Five retries with validation feedback');

  // provider hangs: the per-attempt timeout fires and the job fails with kind timeout
  const t0 = Date.now();
  await assert.rejects(ai.teamFive(players, null, {
    attemptMs: 150,
    call: (messages, timeoutMs) => new Promise((resolve, reject) => {
      setTimeout(() => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })), timeoutMs);
    }),
  }), (err) => err.kind === 'timeout');
  assert.ok(Date.now() - t0 < 2000);
  passed += 1; console.log('ok Team Five times out when the provider hangs (mocked)');

  // provider error
  await assert.rejects(ai.teamFive(players, null, { call: async () => { throw new Error('http 500'); } }), (err) => err.kind === 'provider');
  // never valid after two attempts
  await assert.rejects(ai.teamFive(players, null, { call: async () => JSON.stringify({ words: [{ word: 'innovative', reason: 'Nope nope.' }] }) }), (err) => err.kind === 'invalid');
  passed += 1; console.log('ok Team Five fails cleanly on provider error or invalid output (mocked)');
}

asyncChecks().then(() => {
  console.log(passed + ' checks passed');
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
