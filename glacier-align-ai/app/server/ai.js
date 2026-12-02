'use strict';

// AI results for the Glacier Align AI test.
// The model sees only option texts: for each card, what the player chose and
// what they passed on. It returns five adjectives that describe Glacier as a
// marketing company, each with a one-line reason. No trait tags are used.
//
// Provider is pluggable by env. Keys are read from env only, never logged,
// never sent to the client.
//   ALIGN_AI_PROVIDER   ollama (default) | xai | openai | test
//   ALIGN_AI_MODEL      model name (default qwen2.5:7b-instruct for ollama)
//   ALIGN_AI_URL        base URL override (ollama default http://127.0.0.1:11434)
//   ALIGN_AI_TIMEOUT_MS per-attempt timeout (default 120000)
//   XAI_API_KEY / OPENAI_API_KEY  only for those providers

const fs = require('fs');
const path = require('path');

const PROVIDER = (process.env.ALIGN_AI_PROVIDER || 'ollama').toLowerCase();
const DEFAULT_MODELS = { ollama: 'qwen2.5:7b-instruct', xai: 'grok-3-mini', openai: 'gpt-4o-mini' };
const MODEL = process.env.ALIGN_AI_MODEL || DEFAULT_MODELS[PROVIDER] || '';
const TIMEOUT_MS = Number(process.env.ALIGN_AI_TIMEOUT_MS || 120000);
const TEST_HOOKS = process.env.ALIGN_AI_TEST_HOOKS === '1';

// Words that are things, not descriptions, or are off-brand for a company.
const BLOCK = new Set([
  'powder', 'concrete', 'nocturnal', 'spectacle', 'cult', 'street', 'culture', 'anonymity',
  'anonymous', 'artisan', 'glacier', 'glaciers', 'marketing', 'company', 'companies', 'brand', 'brands',
  'agency', 'team', 'business', 'campaign', 'campaigns', 'sponsorship', 'experience', 'experiences',
  'icy', 'frozen', 'cold', 'snowy', 'wintry', 'sexy', 'drunk', 'boozy', 'lazy', 'cheap', 'boring',
  'mediocre', 'bad', 'good', 'outdoor', 'indoor', 'outdoorsy', 'sporty', 'nice', 'great', 'very', 'thing', 'things', 'stuff', 'people',
]);

function optionWords(cards) {
  const out = new Set();
  for (const card of cards) {
    for (const side of ['left', 'right']) {
      String(card[side].name).toLowerCase().split(/[^a-z]+/).forEach((w) => { if (w.length > 2) out.add(w); });
    }
  }
  // Single-word option labels that also work as plain adjectives stay allowed.
  ['red', 'blue', 'black', 'white', 'gold', 'silver'].forEach((w) => out.add(w));
  return out;
}

function describePicks(cards, picks) {
  const lines = [];
  for (const card of cards) {
    const side = picks[String(card.number)];
    if (side !== 'left' && side !== 'right') continue;
    const other = side === 'left' ? 'right' : 'left';
    lines.push(card.number + '. chose "' + card[side].name + '" over "' + card[other].name + '"');
  }
  return lines;
}

const SCHEMA = {
  type: 'object',
  properties: {
    words: {
      type: 'array',
      minItems: 6,
      maxItems: 6,
      items: {
        type: 'object',
        properties: { word: { type: 'string' }, reason: { type: 'string' } },
        required: ['word', 'reason'],
      },
    },
  },
  required: ['words'],
};

function buildMessages(cards, picks, feedback) {
  const system = [
    'You are a brand strategist. Glacier is a marketing company: a strategic partner that creates, connects,',
    'and grows brands through experiences, sponsorships, and high-impact campaigns.',
    'A team member played a this-or-that game. For each card they picked the option that feels more like Glacier.',
    'Read the OVERALL PATTERN of what they chose and what they passed on, then describe Glacier as a company.',
    'Return 6 candidate ADJECTIVES ranked best first (we keep the top 5 valid ones): all 6 different, lowercase, one word each, that a client could use about a marketing company',
    '(an adjective that describes a company\'s style, values, or approach). Base every word on these picks, not on generic marketing talk:',
    'someone who chose the opposite options should get clearly different words.',
    'Never return nouns, never return an option name from the cards, never return literal or physical words like',
    'powder, concrete, nocturnal, snowy, or icy. Avoid generic words like good, nice, great.',
    'For each word give one short reason (under 100 characters) that names 2 of the actual picks below, copied exactly in the form "Chose X over Y" (X is what they chose).',
    'Answer with JSON only: {"words":[{"word":"...","reason":"..."}, ... 6 items]}',
  ].join(' ');
  let user = 'Their 30 picks:\n' + describePicks(cards, picks).join('\n');
  if (feedback) user += '\n\nYour last answer was rejected: ' + feedback + ' Fix it and answer again with 6 valid, different adjectives.';
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

const NOUN_SUFFIX = /(ity|ness|tion|sion|ment|ism|ship|hood|ance|ence)$/;

// Long reasons are cut back at a pick boundary rather than thrown away.
function tidyReason(reason) {
  if (reason.length <= 140) return reason;
  const cut = reason.slice(0, 140);
  const at = Math.max(cut.lastIndexOf(','), cut.lastIndexOf(';'), cut.lastIndexOf('.'));
  return (at > 40 ? cut.slice(0, at) : cut.slice(0, cut.lastIndexOf(' '))).trim();
}

// Option names in their real spelling, first letter capitalised.
function polishReason(reason, cards) {
  let out = reason;
  for (const card of cards) {
    for (const side of ['left', 'right']) {
      const name = card[side].name;
      out = out.replace(new RegExp('\\b' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi'), name);
    }
  }
  out = out.replace(/,\s*chose\b/gi, ', chose');
  return out.charAt(0).toUpperCase() + out.slice(1);
}

// True if the reason cites a card the wrong way round ("Chose <rejected> over <chosen>").
function citesBackwards(reason, cards, picks) {
  if (!picks) return false;
  const text = reason.toLowerCase();
  return cards.some((card) => {
    const side = picks[String(card.number)];
    if (side !== 'left' && side !== 'right') return false;
    const chosen = card[side].name.toLowerCase();
    const passed = card[side === 'left' ? 'right' : 'left'].name.toLowerCase();
    return text.includes(passed + ' over ' + chosen);
  });
}

function validate(raw, cards, picks) {
  let data;
  try {
    data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (err) {
    return { ok: false, problem: 'the answer was not valid JSON.' };
  }
  const list = data && Array.isArray(data.words) ? data.words : null;
  if (!list) return { ok: false, problem: 'there was no "words" list.' };
  const banned = optionWords(cards);
  const seen = new Set();
  const words = [];
  const problems = [];
  for (const item of list) {
    if (words.length === 5) break;
    const word = String((item && item.word) || '').trim().toLowerCase().replace(/[.!,;:]+$/, '');
    const reason = polishReason(tidyReason(String((item && item.reason) || '').replace(/["'`]/g, '').trim().replace(/\s+/g, ' ')), cards);
    if (!/^[a-z]{3,20}$/.test(word)) { problems.push('"' + word + '" is not a single lowercase word'); continue; }
    if (BLOCK.has(word) || (banned.has(word) && !['red', 'blue', 'black', 'white', 'gold', 'silver'].includes(word))) {
      problems.push('"' + word + '" is a noun, an option name, or off-brand'); continue;
    }
    if (['red', 'blue', 'black', 'white', 'gold', 'silver'].includes(word)) { problems.push('"' + word + '" is a colour, not a company trait'); continue; }
    if (NOUN_SUFFIX.test(word)) { problems.push('"' + word + '" is a noun, not an adjective'); continue; }
    if (citesBackwards(reason, cards, picks)) { problems.push('the reason for "' + word + '" cites a pick the wrong way round'); continue; }
    if (seen.has(word)) { problems.push('"' + word + '" is repeated'); continue; }
    if (reason.length < 8 || reason.length > 140) { problems.push('the reason for "' + word + '" must be 8 to 140 characters'); continue; }
    seen.add(word);
    words.push({ word: word, reason: reason });
  }
  if (words.length !== 5) {
    problems.push('only ' + words.length + ' usable adjectives');
    return { ok: false, problem: problems.join('; ') + '.', partial: words };
  }
  return { ok: true, words: words };
}

async function callProvider(messages) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  if (PROVIDER === 'ollama') {
    const base = (process.env.ALIGN_AI_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const res = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: signal,
      body: JSON.stringify({
        model: MODEL,
        messages: messages,
        stream: false,
        format: SCHEMA,
        keep_alive: '30m',
        options: { temperature: 0.7, num_ctx: 4096, num_predict: 700, num_thread: Number(process.env.ALIGN_AI_THREADS || 6) },
      }),
    });
    if (!res.ok) throw new Error('provider http ' + res.status);
    const data = await res.json();
    return data && data.message ? data.message.content : '';
  }
  if (PROVIDER === 'xai' || PROVIDER === 'openai') {
    const key = PROVIDER === 'xai' ? process.env.XAI_API_KEY : process.env.OPENAI_API_KEY;
    if (!key) throw new Error('provider key missing');
    const base = (process.env.ALIGN_AI_URL || (PROVIDER === 'xai' ? 'https://api.x.ai/v1' : 'https://api.openai.com/v1')).replace(/\/+$/, '');
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      signal: signal,
      body: JSON.stringify({ model: MODEL, messages: messages, temperature: 0.7, response_format: { type: 'json_object' } }),
    });
    if (!res.ok) throw new Error('provider http ' + res.status);
    const data = await res.json();
    return data && data.choices && data.choices[0] ? data.choices[0].message.content : '';
  }
  throw new Error('unknown provider');
}

// Test hook (only with ALIGN_AI_TEST_HOOKS=1): a file named ai-fail-next in
// the data dir makes the next job fail as a timeout, once.
function takeFailHook(dataFile) {
  if (!TEST_HOOKS) return false;
  const flag = path.join(path.dirname(dataFile), 'ai-fail-next');
  try { fs.unlinkSync(flag); return true; } catch (err) { return false; }
}

async function describe(cards, picks, dataFile) {
  const started = Date.now();
  if (takeFailHook(dataFile)) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const err = new Error('timeout');
    err.kind = 'timeout';
    throw err;
  }
  if (describePicks(cards, picks).length !== cards.length) {
    const err = new Error('incomplete picks');
    err.kind = 'invalid';
    throw err;
  }
  if (PROVIDER === 'test') {
    return { words: testWordsForPicks(cards, picks), attempts: 1, ms: Date.now() - started, provider: 'test', model: 'fixture' };
  }
  let feedback = '';
  let kept = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    let raw;
    try {
      raw = await callProvider(buildMessages(cards, picks, feedback));
    } catch (err) {
      const e = new Error(err && err.name === 'TimeoutError' ? 'timeout' : 'provider');
      e.kind = err && err.name === 'TimeoutError' ? 'timeout' : 'provider';
      throw e;
    }
    const verdict = validate(raw, cards, picks);
    if (verdict.ok) {
      return { words: verdict.words, attempts: attempt, ms: Date.now() - started, provider: PROVIDER, model: MODEL };
    }
    // Second attempt: valid words from attempt 1 still count (re-validated together).
    if (attempt === 2 && verdict.partial) {
      const merged = validate({ words: kept.concat(verdict.partial) }, cards, picks);
      if (merged.ok) return { words: merged.words, attempts: attempt, ms: Date.now() - started, provider: PROVIDER, model: MODEL };
    }
    kept = verdict.partial || [];
    feedback = verdict.problem;
    console.log('ai: attempt ' + attempt + ' rejected (' + feedback.slice(0, 200) + ')');
  }
  const err = new Error('invalid');
  err.kind = 'invalid';
  throw err;
}

function pickLine(cards, picks, number) {
  const card = cards.find((c) => c.number === number);
  if (!card) return null;
  const side = picks[String(number)];
  if (side !== 'left' && side !== 'right') return null;
  const other = side === 'left' ? 'right' : 'left';
  return { chosen: card[side].name, passed: card[other].name };
}

function fixtureReason(cards, picks, a, b) {
  const first = pickLine(cards, picks, a);
  const second = pickLine(cards, picks, b);
  if (!first || !second) return 'Chose one option over the other across the 30 cards.';
  return 'Chose ' + first.chosen + ' over ' + first.passed + ', chose ' + second.chosen + ' over ' + second.passed + '.';
}

// Deterministic palettes for ALIGN_AI_PROVIDER=test (throwaway tests only).
// All-left, all-right and mixed runs get clearly different word sets, with
// some exact overlaps so the team view can be asserted.
function testWordsForPicks(cards, picks) {
  const total = cards.length;
  let lefts = 0;
  for (const card of cards) {
    if (picks[String(card.number)] === 'left') lefts += 1;
  }
  const reason = (i, j) => fixtureReason(cards, picks, i, j);
  const left = [
    { word: 'bold', reason: reason(1, 2) },
    { word: 'dynamic', reason: reason(3, 4) },
    { word: 'urban', reason: reason(5, 6) },
    { word: 'adventurous', reason: reason(7, 8) },
    { word: 'social', reason: reason(9, 10) },
  ];
  const right = [
    { word: 'intimate', reason: reason(1, 2) },
    { word: 'quiet', reason: reason(3, 4) },
    { word: 'crafted', reason: reason(5, 6) },
    { word: 'careful', reason: reason(7, 8) },
    { word: 'warm', reason: reason(9, 10) },
  ];
  const mix = [
    { word: 'bold', reason: reason(1, 2) },
    { word: 'intimate', reason: reason(3, 4) },
    { word: 'curious', reason: reason(5, 6) },
    { word: 'modern', reason: reason(7, 8) },
    { word: 'playful', reason: reason(9, 10) },
  ];
  if (lefts >= Math.ceil(total * 2 / 3)) return left;
  if (lefts <= Math.floor(total / 3)) return right;
  return mix;
}

const TEAM_SCHEMA = {
  type: 'object',
  properties: {
    themes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          members: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, word: { type: 'string' } },
              required: ['id', 'word'],
            },
          },
        },
        required: ['label', 'members'],
      },
    },
  },
  required: ['themes'],
};

const TEST_THEME_GROUPS = [
  { label: 'bold', words: ['bold', 'adventurous', 'dynamic'] },
  { label: 'intimate', words: ['intimate', 'warm', 'quiet'] },
];

function testThemes(players) {
  const themes = [];
  for (const group of TEST_THEME_GROUPS) {
    const members = [];
    const who = [];
    const allow = new Set(group.words);
    for (const person of players) {
      const match = (person.topWords || []).find((w) => allow.has(String(w.word || w.id || '').toLowerCase()));
      if (!match) continue;
      const word = String(match.word || match.id).toLowerCase();
      who.push(person.id);
      members.push({ id: person.id, word: word });
    }
    if (who.length >= 2) themes.push({ label: group.label, who: who, members: members });
  }
  return themes;
}

function parseJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch (err) { return null; }
}

function validateThemes(raw, players) {
  const data = parseJson(raw);
  if (!data || !Array.isArray(data.themes)) return { ok: false, problem: 'expected a themes array', themes: [] };
  const byId = {};
  for (const person of players) {
    const words = new Set((person.topWords || []).map((w) => String(w.word || w.id || '').toLowerCase()).filter(Boolean));
    byId[person.id] = words;
  }
  const allowedIds = new Set(Object.keys(byId));
  const themes = [];
  const seen = new Set();
  for (const item of data.themes) {
    if (!item || typeof item.label !== 'string') continue;
    const label = item.label.trim().toLowerCase();
    if (!/^[a-z]+(?: [a-z]+)?$/.test(label) || label.length > 24 || seen.has(label)) continue;
    const members = [];
    const who = [];
    const used = new Set();
    const list = Array.isArray(item.members) ? item.members : [];
    for (const m of list) {
      if (!m || !allowedIds.has(m.id) || used.has(m.id)) continue;
      const word = String(m.word || '').trim().toLowerCase();
      if (!byId[m.id].has(word)) continue;
      used.add(m.id);
      who.push(m.id);
      members.push({ id: m.id, word: word });
    }
    if (who.length < 2) continue;
    seen.add(label);
    themes.push({ label: label, who: who, members: members });
    if (themes.length >= 6) break;
  }
  if (!themes.length) return { ok: false, problem: 'no valid shared themes', themes: [] };
  return { ok: true, themes: themes };
}

function buildTeamMessages(players, feedback) {
  const lines = players.map((person) => {
    const words = (person.topWords || []).map((w) => {
      const word = (w.word || w.id || '').toLowerCase();
      const reason = w.reason ? ' (' + String(w.reason).slice(0, 140) + ')' : '';
      return word + reason;
    });
    return person.name + ' (' + person.id + '): ' + words.join('; ');
  });
  const system = [
    'You are a brand strategist looking at three teammates\' five-word reads of Glacier, a marketing company.',
    'Find shared THEMES: exact matches and near-synonyms (for example bold and adventurous, or warm and intimate).',
    'Do not invent words that nobody used. Every member.word must be copied exactly from that person\'s list.',
    'Return at most 6 themes, only themes shared by at least two people, each with a short lowercase label (one or two words).',
    'Answer with JSON only: {"themes":[{"label":"...","members":[{"id":"player-id","word":"..."}]}]}',
  ].join(' ');
  let user = 'Their words:\n' + lines.join('\n');
  if (feedback) user += '\n\nYour last answer was rejected: ' + feedback + ' Fix it and answer again.';
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

async function callTeamProvider(messages) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  if (PROVIDER === 'ollama') {
    const base = (process.env.ALIGN_AI_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const res = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: signal,
      body: JSON.stringify({
        model: MODEL,
        messages: messages,
        stream: false,
        format: TEAM_SCHEMA,
        keep_alive: keepAlive(),
        options: { temperature: 0.3, num_ctx: 4096, num_predict: 500, num_thread: Number(process.env.ALIGN_AI_THREADS || 6) },
      }),
    });
    if (!res.ok) throw new Error('provider http ' + res.status);
    const data = await res.json();
    return data && data.message ? data.message.content : '';
  }
  if (PROVIDER === 'xai' || PROVIDER === 'openai') {
    const key = PROVIDER === 'xai' ? process.env.XAI_API_KEY : process.env.OPENAI_API_KEY;
    if (!key) throw new Error('provider key missing');
    const base = (process.env.ALIGN_AI_URL || (PROVIDER === 'xai' ? 'https://api.x.ai/v1' : 'https://api.openai.com/v1')).replace(/\/+$/, '');
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      signal: signal,
      body: JSON.stringify({ model: MODEL, messages: messages, temperature: 0.3, response_format: { type: 'json_object' } }),
    });
    if (!res.ok) throw new Error('provider http ' + res.status);
    const data = await res.json();
    return data && data.choices && data.choices[0] ? data.choices[0].message.content : '';
  }
  throw new Error('unknown provider');
}

async function synthesizeTeam(players, dataFile) {
  const started = Date.now();
  if (takeFailHook(dataFile)) {
    const err = new Error('timeout');
    err.kind = 'timeout';
    throw err;
  }
  if (PROVIDER === 'test') {
    return { themes: testThemes(players), attempts: 1, ms: Date.now() - started, provider: 'test', model: 'fixture' };
  }
  let feedback = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let raw;
    try {
      raw = await callTeamProvider(buildTeamMessages(players, feedback));
    } catch (err) {
      const e = new Error(err && err.name === 'TimeoutError' ? 'timeout' : 'provider');
      e.kind = err && err.name === 'TimeoutError' ? 'timeout' : 'provider';
      console.log('ai: team provider error (' + ((err && err.message) || 'unknown').slice(0, 200) + ')');
      throw e;
    }
    const verdict = validateThemes(raw, players);
    if (verdict.ok) {
      return { themes: verdict.themes, attempts: attempt, ms: Date.now() - started, provider: PROVIDER, model: MODEL };
    }
    feedback = verdict.problem;
    console.log('ai: team attempt ' + attempt + ' rejected (' + String(feedback).slice(0, 200) + ')');
  }
  const err = new Error('invalid');
  err.kind = 'invalid';
  throw err;
}

// ---- Team Five ---------------------------------------------------------------
// Five NEW words for the three players' combined read, from their 15 words.
// Runs as a background job (see server.js); the client never waits on it.

const TEAM_FIVE_ATTEMPT_MS = Number(process.env.ALIGN_TEAM_FIVE_ATTEMPT_MS || 75000);

// Corporate filler and AI-sounding words. Glacier's voice is never these.
const CORPORATE = new Set([
  'synergy', 'synergistic', 'synergetic', 'innovative', 'innovation', 'innovating', 'solution', 'solutions',
  'holistic', 'leverage', 'leveraged', 'scalable', 'strategic', 'robust', 'seamless', 'impactful', 'disruptive',
  'empowering', 'empowered', 'passionate', 'professional', 'dynamic', 'agile', 'visionary', 'driven',
  'excellence', 'excellent', 'quality', 'leading', 'premier', 'worldclass', 'transformative', 'value', 'valuable',
  'vibrant', 'multifaceted', 'harmonious', 'cohesive', 'unified', 'collaborative', 'engaging', 'impactfull',
  'versatile', 'comprehensive', 'optimal', 'optimized', 'efficient', 'effective', 'proactive', 'results',
  'customer', 'centric', 'forward', 'forwardthinking', 'cuttingedge', 'bestinclass', 'unleashed', 'tapestry',
  'elevating', 'curated', 'bespoke', 'authentic', 'unique', 'creative', 'exciting', 'amazing', 'awesome',
  'good', 'nice', 'great', 'best', 'very', 'fun', 'cool', 'team', 'teams', 'glacier', 'marketing', 'company',
  'brand', 'brands', 'agency', 'business', 'campaign', 'vision', 'combined',
]);
// "cool" is in the brand notes as a feel, but as a bare word it is the most generic answer; ask for sharper ones.

const SUFFIXES = ['nesses', 'ness', 'ities', 'ity', 'ingly', 'ingly', 'edly', 'fully', 'ful', 'ously', 'ous',
  'ively', 'ive', 'ally', 'al', 'ly', 'ings', 'ing', 'ers', 'er', 'est', 'ed', 'ies', 'es', 's', 'y'];

function stemOf(word) {
  let w = String(word).toLowerCase().replace(/[^a-z]/g, '');
  for (const s of SUFFIXES) {
    if (w.length - s.length >= 3 && w.endsWith(s)) { w = w.slice(0, -s.length); break; }
  }
  return w.replace(/(.)\1$/, '$1');
}

function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

// True if `word` restates any player word: same word, same stem, a one-letter
// change, or one contains the other (bold / bolder / boldly / unbold).
function restates(word, pool) {
  if (word.includes('-')) {
    for (const part of word.split('-')) {
      const hit = part.length >= 3 ? restates(part, pool) : null;
      if (hit) return hit;
    }
  }
  const w = word.replace(/-/g, '');
  const ws = stemOf(w);
  for (const raw of pool) {
    const p = String(raw).toLowerCase().replace(/[^a-z]/g, '');
    if (!p) continue;
    if (w === p) return p;
    const ps = stemOf(p);
    if (ws === ps) return p;
    if (Math.min(w.length, p.length) >= 4 && editDistance(w, p) <= 1) return p;
    if (Math.min(ws.length, ps.length) >= 4 && (ws.includes(ps) || ps.includes(ws))) return p;
  }
  return null;
}

function playerWordPool(players) {
  const out = [];
  for (const person of players || []) {
    for (const w of person.topWords || []) out.push(String(w.word || w.id || '').toLowerCase());
  }
  return out.filter(Boolean);
}

function validateTeamFive(raw, players) {
  const data = typeof raw === 'string' ? parseJson(raw) : raw;
  if (!data || !Array.isArray(data.words)) return { ok: false, problem: 'expected {"words":[...]}', partial: [] };
  const pool = playerWordPool(players);
  const problems = [];
  const words = [];
  const seen = new Set();
  for (const item of data.words) {
    if (!item || typeof item.word !== 'string' || typeof item.reason !== 'string') { problems.push('each item needs word and reason'); continue; }
    const word = item.word.trim().toLowerCase();
    const reason = item.reason.replace(/\s+/g, ' ').trim();
    if (!/^[a-z]+(?:-[a-z]+)?$/.test(word) || word.length < 3 || word.length > 18) { problems.push('"' + word + '" is not one lowercase word'); continue; }
    if (CORPORATE.has(word) || CORPORATE.has(word.replace(/-/g, ''))) { problems.push('"' + word + '" is corporate or generic'); continue; }
    if (NOUN_SUFFIX.test(word) && !/^(chance|ice)$/.test(word)) { problems.push('"' + word + '" is a noun, not a descriptor'); continue; }
    const hit = restates(word, pool);
    if (hit) { problems.push('"' + word + '" restates the player word "' + hit + '"'); continue; }
    const s = stemOf(word);
    if ([...seen].some((x) => stemOf(x) === s)) { problems.push('"' + word + '" is repeated'); continue; }
    if (reason.length < 15 || reason.length > 140 || reason.split(' ').length < 4) { problems.push('the reason for "' + word + '" must be one plain sentence of 4+ words'); continue; }
    if (/\b(ban|banned|bans|kith|mischief meets|glacier|instruction|prompt|teammates' words)\b/i.test(reason)) { problems.push('the reason for "' + word + '" talks about the instructions'); continue; }
    seen.add(word);
    words.push({ word: word, reason: reason });
    if (words.length === 5) break;
  }
  if (words.length !== 5) {
    problems.push('only ' + words.length + ' usable words');
    return { ok: false, problem: problems.join('; ') + '.', partial: words };
  }
  return { ok: true, words: words };
}

const TEAM_FIVE_CANDIDATES = 10;

const TEAM_FIVE_SCHEMA = {
  type: 'object',
  properties: {
    vision: { type: 'string' },
    words: {
      type: 'array', minItems: TEAM_FIVE_CANDIDATES, maxItems: TEAM_FIVE_CANDIDATES,
      items: { type: 'object', properties: { word: { type: 'string' }, reason: { type: 'string' } }, required: ['word', 'reason'] },
    },
  },
  required: ['vision', 'words'],
};

function buildTeamFiveMessages(players, feedback, avoidExtra) {
  const pool = playerWordPool(players);
  const banned = Array.from(new Set(pool.concat(avoidExtra || [])));
  const evidence = (players || []).map((person) => '- ' + person.name + ': ' + (person.topWords || []).map((w) => {
    const word = String(w.word || w.id || '').toLowerCase();
    return word + (w.reason ? ' (' + String(w.reason).slice(0, 120) + ')' : '');
  }).join('; ')).join('\n');
  const system = [
    'You name the shared vision of a three-person team at Glacier, a marketing company (experiences, sponsorships, campaigns).',
    'Voice: short, cool, a little playful, street, warm and candid. Think "Mischief meets Kith", a chill, icy cool, unexpected collisions.',
    'Never corporate, never AI-sounding, no taglines.',
    'Step 1: in "vision", one plain sentence on what the three have in common.',
    'Step 2: give ' + TEAM_FIVE_CANDIDATES + ' FRESH descriptor words for that vision, best first.',
    'Each word: one lowercase adjective (a hyphen is fine), something a friend would say about the crew.',
    'Pick words a friend would use about this crew, not words from a pitch deck. Plain everyday English.',
    'Each reason: one plain sentence of 6 to 14 words about what the three picked that earns the word. Talk about the team, not about these instructions.',
    'Do not quote the voice notes above (no Kith, no "mischief meets", no Glacier) and never mention rules or bans.',
    'JSON only: {"vision":"...","words":[{"word":"...","reason":"..."}]}',
  ].join(' ');
  let user = 'The teammates\' words, with why each got them:\n' + evidence +
    '\n\nBANNED words (the teammates already used these; do not use them or any form of them): ' + banned.join(', ') + '.' +
    '\nAlso banned: synergy, innovative, solutions, creative, authentic, dynamic, vibrant, unique, strategic, inclusive.' +
    '\nEvery word you give must be NEW, not in the banned lists.';
  if (feedback) user += '\n\nLast answer rejected: ' + feedback + ' Give ' + TEAM_FIVE_CANDIDATES + ' different new words.';
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

async function callTeamFiveProvider(messages, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  if (PROVIDER === 'ollama') {
    const base = (process.env.ALIGN_AI_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const res = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: signal,
      body: JSON.stringify({
        model: MODEL, messages: messages, stream: false, format: TEAM_FIVE_SCHEMA, keep_alive: keepAlive(),
        options: { temperature: 0.8, num_ctx: 4096, num_predict: 600, num_thread: Number(process.env.ALIGN_AI_THREADS || 6) },
      }),
    });
    if (!res.ok) throw new Error('provider http ' + res.status);
    const data = await res.json();
    return data && data.message ? data.message.content : '';
  }
  if (PROVIDER === 'xai' || PROVIDER === 'openai') {
    const key = PROVIDER === 'xai' ? process.env.XAI_API_KEY : process.env.OPENAI_API_KEY;
    if (!key) throw new Error('provider key missing');
    const base = (process.env.ALIGN_AI_URL || (PROVIDER === 'xai' ? 'https://api.x.ai/v1' : 'https://api.openai.com/v1')).replace(/\/+$/, '');
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      signal: signal,
      body: JSON.stringify({ model: MODEL, messages: messages, temperature: 0.8, response_format: { type: 'json_object' } }),
    });
    if (!res.ok) throw new Error('provider http ' + res.status);
    const data = await res.json();
    return data && data.choices && data.choices[0] ? data.choices[0].message.content : '';
  }
  if (PROVIDER === 'test') {
    return JSON.stringify({ words: [
      { word: 'after-hours', reason: 'Nocturnal picks across all three: hidden bars, late sets, basement shows.' },
      { word: 'offbeat', reason: 'The odd-couple collabs and wildcard guests keep turning up.' },
      { word: 'unpolished', reason: 'Rough drafts and live demos beat the glossy version.' },
      { word: 'neighborly', reason: 'Local legends and first names over job titles.' },
      { word: 'frosty', reason: 'Dry humor and cold opens, with a chill feel.' },
      { word: 'scrappy', reason: 'Street teams and weekend builds over ad buys.' },
      { word: 'loyal', reason: 'Inside jokes and word of mouth.' },
    ] });
  }
  throw new Error('unknown provider');
}

function takeTeamFiveHook(dataFile) {
  if (!TEST_HOOKS || !dataFile) return false;
  const flag = path.join(path.dirname(dataFile), 'team-five-fail-next');
  try { fs.unlinkSync(flag); return true; } catch (err) { return false; }
}

// opts.call: provider override (tests). opts.attemptMs: per-attempt timeout.
async function teamFive(players, dataFile, opts) {
  const options = opts || {};
  const call = options.call || callTeamFiveProvider;
  const attemptMs = options.attemptMs || TEAM_FIVE_ATTEMPT_MS;
  const started = Date.now();
  if (takeTeamFiveHook(dataFile)) {
    const err = new Error('timeout');
    err.kind = 'timeout';
    throw err;
  }
  let feedback = '';
  let kept = [];
  const rejected = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    let raw;
    try {
      raw = await call(buildTeamFiveMessages(players, feedback, rejected.concat(kept.map((w) => w.word))), attemptMs);
    } catch (err) {
      const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError' || err.kind === 'timeout');
      const e = new Error(timeout ? 'timeout' : 'provider');
      e.kind = timeout ? 'timeout' : 'provider';
      console.log('ai: team five provider error (' + (timeout ? 'timeout' : String((err && err.message) || 'unknown').slice(0, 120)) + ')');
      throw e;
    }
    const verdict = validateTeamFive(raw, players);
    if (verdict.ok && !kept.length) return { words: verdict.words, attempts: attempt, ms: Date.now() - started, provider: PROVIDER, model: MODEL };
    const parsed = parseJson(raw);
    const fresh = verdict.ok ? verdict.words : (verdict.partial || []);
    const merged = validateTeamFive({ words: kept.concat(fresh) }, players);
    if (merged.ok) return { words: merged.words, attempts: attempt, ms: Date.now() - started, provider: PROVIDER, model: MODEL };
    kept = merged.partial || kept;
    if (parsed && Array.isArray(parsed.words)) {
      for (const item of parsed.words) {
        const w = item && typeof item.word === 'string' ? item.word.trim().toLowerCase() : '';
        if (w && !kept.some((k) => k.word === w) && !rejected.includes(w)) rejected.push(w);
      }
    }
    feedback = (verdict.problem || '') + ' Kept so far: ' + (kept.map((w) => w.word).join(', ') || 'none') + '. Need ' + (5 - kept.length) + ' more.';
    console.log('ai: team five attempt ' + attempt + ' kept ' + kept.length + ' (' + String(verdict.problem).slice(0, 160) + ')');
  }
  const err = new Error('invalid');
  err.kind = 'invalid';
  throw err;
}

module.exports = { describe, validate, describePicks, synthesizeTeam, validateThemes, testWordsForPicks, teamFive, validateTeamFive, restates, buildTeamFiveMessages, PROVIDER, MODEL };


