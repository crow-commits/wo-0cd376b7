'use strict';

// AI results for the Glacier Align AI test.
// The model sees only option texts: for each card, what the player chose and
// what they passed on. It returns five adjectives that describe Glacier as a
// marketing company, each with a one-line reason. No trait tags are used.
//
// Provider is pluggable by env. Keys are read from env only, never logged,
// never sent to the client.
//   ALIGN_AI_PROVIDER   ollama (default) | xai | openai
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

module.exports = { describe, validate, describePicks, PROVIDER, MODEL };
