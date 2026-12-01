'use strict';

// Full playthrough for Jordan, Crow, and Coby against a local server.
// Checks token isolation, hidden results, resume, and team math.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ARTIFACTS = process.env.ARTIFACTS || '/opt/cursor/artifacts';
const SECRET = 'test-reset-' + require('crypto').randomBytes(16).toString('hex');
const PORT = 22000 + Math.floor(Math.random() * 20000);
const ORIGIN = 'http://127.0.0.1:' + PORT;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'glacier-align-'));
const DATA = path.join(DATA_DIR, 'state.json');
const LINKS = path.join(DATA_DIR, 'links.txt');

const FIXED = 'A strategic partner that creates, connects, and grows brands through experiences, sponsorships, and high-impact campaigns.';

function fail(message) {
  throw new Error(message);
}

function assert(cond, message) {
  if (!cond) fail(message);
}

function cap(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function sentence(ids) {
  return ids.map((id, i) => (i === 0 ? cap(id) : id)).join(', ') + '.';
}

function loadCards() {
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'cards.json'), 'utf8'));
  const cards = [];
  for (const round of doc.rounds) cards.push(...round.cards);
  cards.sort((a, b) => a.number - b.number);
  return cards;
}

function score(cards, picks) {
  const totals = {};
  for (const card of cards) {
    const side = picks[card.number];
    if (side !== 'left' && side !== 'right') continue;
    for (const trait of card[side].traits) totals[trait] = (totals[trait] || 0) + 1;
  }
  return totals;
}

function top5(totals) {
  return Object.entries(totals)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5);
}

function teamDefinition(cards, picksById) {
  const ids = ['jordan', 'crow', 'coby'];
  const tops = {};
  const combined = {};
  for (const card of cards) {
    for (const side of ['left', 'right']) {
      for (const trait of card[side].traits) combined[trait] = combined[trait] || 0;
    }
  }
  for (const id of ids) {
    const totals = score(cards, picksById[id]);
    tops[id] = top5(totals);
    for (const [trait, points] of Object.entries(totals)) combined[trait] = (combined[trait] || 0) + points;
  }
  const share = {};
  for (const trait of Object.keys(combined)) {
    share[trait] = ids.filter((id) => tops[id].some((row) => row[0] === trait)).length;
  }
  const ranked = (n) => Object.keys(combined)
    .filter((trait) => share[trait] === n)
    .sort((a, b) => combined[b] - combined[a] || a.localeCompare(b));
  let list = ranked(3).concat(ranked(2));
  if (list.length > 5) list = list.slice(0, 5);
  else if (list.length < 5) {
    const used = new Set(list);
    const rest = Object.keys(combined)
      .filter((trait) => !used.has(trait))
      .sort((a, b) => combined[b] - combined[a] || a.localeCompare(b));
    for (const trait of rest) {
      list.push(trait);
      if (list.length === 5) break;
    }
  }
  return { tops, combined, share, list, line: sentence(list) };
}

function sideFor(player, n) {
  if (player === 'jordan') return n % 3 === 0 ? 'right' : 'left';
  if (player === 'crow') return n % 2 === 0 ? 'right' : 'left';
  return n % 5 === 0 ? 'right' : (n % 2 === 0 ? 'left' : 'right');
}

function picksThrough(player, count) {
  const picks = {};
  for (let n = 1; n <= count; n++) picks[n] = sideFor(player, n);
  return picks;
}

async function request(urlPath, options) {
  const res = await fetch(ORIGIN + urlPath, options);
  const text = await res.text();
  let json = null;
  if (text && (text[0] === '{' || text[0] === '[')) json = JSON.parse(text);
  return { status: res.status, text, json };
}

function auth(token) {
  return { Authorization: 'Bearer ' + token };
}

function startServer() {
  const proc = spawn(process.execPath, ['server/server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      ALIGN_DATA_PATH: DATA,
      ALIGN_LINKS_PATH: LINKS,
      ALIGN_RESET_SECRET: SECRET,
      ALIGN_BASE_URL: ORIGIN,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (chunk) => { log += chunk.toString(); });
  proc.stderr.on('data', (chunk) => { log += chunk.toString(); });
  proc.log = () => log;
  return proc;
}

async function waitReady() {
  const start = Date.now();
  while (Date.now() - start < 8000) {
    try {
      const res = await fetch(ORIGIN + '/');
      if (res.status === 200) return;
    } catch (err) {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  fail('server did not start');
}

function readTokens() {
  const lines = fs.readFileSync(LINKS, 'utf8').split('\n').filter(Boolean);
  const tokens = {};
  for (const line of lines) {
    const match = line.match(/^(Jordan|Crow|Coby)\t(\S+)$/);
    if (!match) continue;
    const url = new URL(match[2]);
    tokens[match[1].toLowerCase()] = {
      name: match[1],
      url: match[2],
      token: url.pathname.split('/').pop(),
    };
  }
  for (const id of ['jordan', 'crow', 'coby']) {
    assert(tokens[id] && tokens[id].token.length >= 42, 'missing token for ' + id);
  }
  assert(new Set(['jordan', 'crow', 'coby'].map((id) => tokens[id].token)).size === 3, 'tokens not unique');
  return tokens;
}

function assertNoForeignWords(payload, selfId, cards, picksById) {
  assert(payload.team == null, 'team payload leaked');
  assert(!Object.prototype.hasOwnProperty.call(payload, 'picks'), 'picks leaked');
  const blob = JSON.stringify(payload);
  assert(!blob.includes('"traits"'), 'traits leaked');
  assert(!blob.includes('"tokens"'), 'tokens leaked');
  const finishedCount = {};
  for (const id of ['jordan', 'crow', 'coby']) {
    finishedCount[id] = Object.keys(picksById[id]).length;
    if (id === selfId) continue;
    if (finishedCount[id] < 60) continue;
    const foreign = top5(score(cards, picksById[id]));
    const own = payload.finished ? payload.topWords.map((word) => word.id) : [];
    for (const [trait] of foreign) {
      if (own.includes(trait)) continue;
      assert(!blob.includes('"' + trait + '"'), selfId + ' payload contains trait id ' + trait);
      assert(!blob.includes(cap(trait)), selfId + ' payload contains word ' + cap(trait));
    }
  }
  if (payload.finished) {
    const expected = top5(score(cards, picksById[selfId]));
    assert(payload.topWords.length === 5, 'expected 5 words');
    payload.topWords.forEach((word, i) => {
      assert(word.id === expected[i][0], 'rank ' + (i + 1) + ' id');
      assert(word.points === expected[i][1], 'rank ' + (i + 1) + ' points');
      assert(word.word === cap(expected[i][0]), 'display word');
    });
    assert(payload.definitionLine === sentence(expected.map((row) => row[0])), 'personal definition');
  } else {
    assert(payload.topWords == null && payload.definitionLine == null, 'words shown before the end');
  }
}

async function apiSuite(tokens, cards) {
  const nobody = await request('/api/me');
  assert(nobody.status === 404 && nobody.text === '', 'missing token should get an empty 404');
  const unknown = await request('/api/me', { headers: auth('not-a-real-token-0123456789abcdef') });
  assert(unknown.status === 404 && unknown.text === '', 'unknown token should get an empty 404');
  const postUnknown = await request('/api/pick', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, auth('nope-token-0123456789abcdef')),
    body: JSON.stringify({ card: 1, side: 'left', player: 'jordan' }),
  });
  assert(postUnknown.status === 404 && postUnknown.text === '', 'unknown token write should get nothing');

  const root = await request('/');
  assert(root.status === 200, 'root status');
  for (const word of ['Jordan', 'Crow', 'Coby', 'powder', 'Elevated', 'strategic partner', 'World Cup']) {
    assert(!root.text.includes(word), 'root leaked ' + word);
  }
  const deck = await request('/cards.json');
  assert(deck.status === 404, 'deck file must not be served');
  const state = await request('/data/state.json');
  assert(state.status === 404, 'state file must not be served');

  const badOrder = await request('/api/pick', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, auth(tokens.jordan.token)),
    body: JSON.stringify({ card: 5, side: 'left' }),
  });
  assert(badOrder.status === 400, 'out-of-order pick should be rejected');

  const parallel = await Promise.all(['jordan', 'crow', 'coby'].map((id) => request('/api/pick', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, auth(tokens[id].token)),
    body: JSON.stringify({ card: 1, side: 'left', player: id === 'jordan' ? 'crow' : 'jordan' }),
  })));
  parallel.forEach((res, i) => assert(res.status === 200 && res.json.answered === 1, 'parallel first pick ' + i));
  const jordan = await request('/api/me', { headers: auth(tokens.jordan.token) });
  const crow = await request('/api/me', { headers: auth(tokens.crow.token) });
  assert(jordan.json.you.id === 'jordan' && jordan.json.answered === 1, 'jordan identity');
  assert(crow.json.you.id === 'crow' && crow.json.answered === 1, 'a jordan request must not write crow, and crow keeps their own pick');
  assert(jordan.json.team == null && jordan.json.topWords == null, 'early response hides words');
  assert(jordan.json.card && jordan.json.card.number === 2, 'next card');
  assert(!JSON.stringify(jordan.json.card).includes('traits'), 'card view stripped traits');

  const skipRound = await request('/api/pick', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, auth(tokens.jordan.token)),
    body: JSON.stringify({ card: 31, side: 'right' }),
  });
  assert(skipRound.status === 400, 'round 2 before round 1 should be rejected');
  const again = await request('/api/pick', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, auth(tokens.jordan.token)),
    body: JSON.stringify({ card: 1, side: 'left' }),
  });
  assert(again.status === 200 && again.json.answered === 1, 'same pick is idempotent');
  const clash = await request('/api/pick', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, auth(tokens.jordan.token)),
    body: JSON.stringify({ card: 1, side: 'right' }),
  });
  assert(clash.status === 409, 'changing a pick is rejected');

  const resetMissing = await request('/api/admin/reset', { method: 'POST' });
  assert(resetMissing.status === 404 && resetMissing.text === '', 'reset without secret gets nothing');
  const reset = await request('/api/admin/reset', {
    method: 'POST',
    headers: { 'X-Reset-Secret': SECRET },
  });
  assert(reset.status === 200 && reset.json.ok === true, 'reset');
  const after = await request('/api/me', { headers: auth(tokens.jordan.token) });
  assert(after.status === 200 && after.json.answered === 0 && after.json.phase === 'start', 'reset clears picks and keeps the link');
  const crowAfter = await request('/api/me', { headers: auth(tokens.crow.token) });
  assert(crowAfter.json.answered === 0, 'reset clears every player');
  console.log('api checks passed');
}

async function swipe(page, side, kind) {
  const box = await page.locator('#card').boundingBox();
  assert(box, 'card has no box');
  const y = box.y + box.height * 0.58;
  const x1 = box.x + box.width * 0.5;
  const x2 = side === 'left' ? x1 - 160 : x1 + 160;
  if (kind === 'touch') {
    const client = await page.context().newCDPSession(page);
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: Math.round(x1), y: Math.round(y), id: 0 }],
    });
    for (let i = 1; i <= 6; i++) {
      const x = x1 + (x2 - x1) * (i / 6);
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 0 }],
      });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await client.detach();
    return;
  }
  await page.mouse.move(x1, y);
  await page.mouse.down();
  await page.mouse.move(x2, y, { steps: 10 });
  await page.mouse.up();
}

async function answer(page, side, how) {
  if (await page.locator('#screen-start').isVisible()) {
    await page.click('#start-round1');
    await page.locator('#screen-play').waitFor({ state: 'visible' });
  }
  if (await page.locator('#screen-round2').isVisible()) {
    await page.click('#start-round2');
    await page.locator('#screen-play').waitFor({ state: 'visible' });
  }
  const before = await page.locator('#count-label').innerText();
  const beforeCard = await page.evaluate(() => document.body.dataset.card || '');
  if (how === 'touch' || how === 'mouse') await swipe(page, side, how);
  else if (how === 'key') await page.keyboard.press(side === 'left' ? 'ArrowLeft' : 'ArrowRight');
  else if (how === 'tap') await page.locator(side === 'left' ? '.half-left' : '.half-right').click();
  else await page.locator(side === 'left' ? '#choose-left' : '#choose-right').click();
  await page.waitForFunction((prev, prevCard) => {
    const result = document.getElementById('screen-result');
    const round2 = document.getElementById('screen-round2');
    if (result && !result.hidden) return true;
    if (round2 && !round2.hidden) return true;
    const label = document.getElementById('count-label');
    return label && label.textContent !== prev && document.body.dataset.card !== prevCard;
  }, before, beforeCard, { timeout: 8000 });
}

function howFor(player, n) {
  if (player !== 'jordan') return 'button';
  if (n === 1) return 'touch';
  if (n === 2) return 'mouse';
  if (n === 3) return 'key';
  if (n === 4) return 'tap';
  return 'button';
}

async function playRange(page, player, from, to) {
  for (let n = from; n <= to; n++) {
    await answer(page, sideFor(player, n), howFor(player, n));
    if (n % 15 === 0) console.log(player + ' answered ' + n);
  }
}

async function shot(page, name) {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const file = path.join(ARTIFACTS, name);
  await page.screenshot({ path: file });
  console.log('screenshot ' + file);
  return file;
}

async function openPlayer(browser, link) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    colorScheme: 'light',
    hasTouch: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(link, { waitUntil: 'networkidle' });
  await page.locator('#screen-start').waitFor({ state: 'visible' });
  return { context, page };
}

async function main() {
  const cards = loadCards();
  assert(cards.length === 60, 'deck length');
  const proc = startServer();
  const shots = [];
  let browser;
  try {
    await waitReady();
    const tokens = readTokens();
    await apiSuite(tokens, cards);

    const { chromium } = require('playwright');
    browser = await chromium.launch({ channel: 'chrome', headless: true });

    const gate = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    const gatePage = await gate.newPage();
    await gatePage.goto(ORIGIN + '/', { waitUntil: 'networkidle' });
    const gateText = await gatePage.locator('body').innerText();
    assert(gateText.includes('Use your personal link'), 'gate copy');
    for (const word of ['Jordan', 'Crow', 'Coby', 'strategic partner', 'Elevated', 'World Cup']) {
      assert(!gateText.includes(word), 'gate visible text leaked ' + word);
    }
    const bad = await gate.newPage();
    await bad.goto(ORIGIN + '/p/this-link-is-not-real-000000', { waitUntil: 'networkidle' });
    const badText = await bad.locator('body').innerText();
    assert(/isn't recognized/i.test(badText), 'unknown link copy');
    for (const word of ['Jordan', 'Crow', 'Coby', 'strategic partner', 'Elevated']) {
      assert(!badText.includes(word), 'unknown link leaked ' + word);
    }
    await gate.close();

    const jordan = await openPlayer(browser, tokens.jordan.url);
    const crow = await openPlayer(browser, tokens.crow.url);
    const coby = await openPlayer(browser, tokens.coby.url);

    const startCopy = await jordan.page.locator('#def').evaluate((el) => el.textContent.replace(/\s+/g, ' ').trim());
    assert(startCopy === 'noun. ' + FIXED, 'start definition wording: ' + startCopy);
    const pron = await jordan.page.locator('.pron').evaluate((el) => el.textContent.replace(/\s+/g, ' ').trim());
    assert(pron.includes('Gla\u00b7cier'), 'wordmark line missing Gla·cier');
    assert(pron.includes('[\u0067l\u0101-s\u0113-er]'), 'pronunciation line: ' + pron);
    assert(!(await jordan.page.locator('body').innerText()).includes('Example'), 'example label');
    const stored = await jordan.page.evaluate(() => JSON.stringify(localStorage));
    assert(stored === '{}', 'no device token in localStorage');
    shots.push(await shot(jordan.page, 'start_whiteout.png'));

    await playRange(jordan.page, 'jordan', 1, 11);
    const roundText = await jordan.page.locator('#round-label').evaluate((el) => el.textContent.trim());
    const countText = await jordan.page.locator('#count-label').evaluate((el) => el.textContent.trim());
    assert(roundText === 'Round 1', 'round label ' + roundText);
    assert(countText === '12/30', 'mid round count ' + countText);
    assert((await jordan.page.evaluate(() => document.body.dataset.card)) === '12', 'card 12');
    const card12 = cards[11];
    assert((await jordan.page.locator('#opt-left').innerText()) === card12.left.name, 'card 12 left');
    shots.push(await shot(jordan.page, 'mid_round1.png'));

    await jordan.page.reload({ waitUntil: 'networkidle' });
    await jordan.page.locator('#screen-play').waitFor({ state: 'visible' });
    const resumeCount = await jordan.page.locator('#count-label').evaluate((el) => el.textContent.trim());
    const resumeRound = await jordan.page.locator('#round-label').evaluate((el) => el.textContent.trim());
    assert(resumeCount === '12/30', 'resume count ' + resumeCount);
    assert(resumeRound === 'Round 1', 'resume round ' + resumeRound);
    assert((await jordan.page.locator('#opt-left').innerText()) === card12.left.name, 'resume card');
    console.log('refresh resume passed');

    await Promise.all([
      (async () => {
        await playRange(jordan.page, 'jordan', 12, 56);
        const lateRound = await jordan.page.locator('#round-label').evaluate((el) => el.textContent.trim());
        const lateCount = await jordan.page.locator('#count-label').evaluate((el) => el.textContent.trim());
        assert(lateRound === 'Round 2', 'late round ' + lateRound);
        assert(lateCount === '27/30', 'late count ' + lateCount);
        shots.push(await shot(jordan.page, 'late_round2.png'));
        await playRange(jordan.page, 'jordan', 57, 60);
        await jordan.page.locator('#screen-result').waitFor({ state: 'visible' });
      })(),
      playRange(crow.page, 'crow', 1, 60),
      playRange(coby.page, 'coby', 1, 10),
    ]);

    const picksNow = {
      jordan: picksThrough('jordan', 60),
      crow: picksThrough('crow', 60),
      coby: picksThrough('coby', 10),
    };
    const jordanView = await request('/api/me', { headers: auth(tokens.jordan.token) });
    const cobyView = await request('/api/me', { headers: auth(tokens.coby.token) });
    assert(jordanView.json.finished === true && jordanView.json.allFinished === false, 'jordan finished, team still closed');
    assert(cobyView.json.finished === false && cobyView.json.card.number === 11, 'coby still on card 11');
    assertNoForeignWords(jordanView.json, 'jordan', cards, picksNow);
    assertNoForeignWords(cobyView.json, 'coby', cards, picksNow);
    const visible = await jordan.page.locator('body').innerText();
    const own = new Set(jordanView.json.topWords.map((word) => word.id));
    for (const [trait] of top5(score(cards, picksNow.crow))) {
      if (own.has(trait)) continue;
      const re = new RegExp('\\b' + trait + '\\b', 'i');
      assert(!re.test(visible), 'jordan UI shows crow word ' + trait);
    }
    assert(visible.includes(jordanView.json.definitionLine), 'personal definition visible');
    assert(visible.includes('noun.'), 'noun label');
    assert(!visible.includes('Example'), 'no example label on result');
    await jordan.page.waitForFunction(() => document.getElementById('def-body').dataset.reveal === 'done');
    shots.push(await shot(jordan.page, 'personal_result.png'));
    console.log('privacy checks passed');
    console.log('jordan line: ' + jordanView.json.definitionLine);

    const stolen = await request('/api/pick', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, auth(tokens.jordan.token)),
      body: JSON.stringify({ card: 11, side: 'right', player: 'coby' }),
    });
    assert(stolen.status === 409, 'a different side cannot overwrite a pick, status ' + stolen.status);
    const cobyStill = await request('/api/me', { headers: auth(tokens.coby.token) });
    assert(cobyStill.json.answered === 10, 'jordan token did not write coby');

    await playRange(coby.page, 'coby', 11, 60);
    await coby.page.locator('#screen-result').waitFor({ state: 'visible' });
    console.log('coby result visible');

    const donePicks = {
      jordan: picksThrough('jordan', 60),
      crow: picksThrough('crow', 60),
      coby: picksThrough('coby', 60),
    };
    const teamMath = teamDefinition(cards, donePicks);
    console.log('opening team');
    await jordan.page.reload({ waitUntil: 'networkidle' });
    await jordan.page.locator('#team-btn').waitFor({ state: 'visible' });
    await jordan.page.click('#team-btn');
    await jordan.page.locator('#screen-team').waitFor({ state: 'visible' });
    console.log('team open');
    await jordan.page.waitForFunction(() => document.getElementById('def-body').dataset.reveal === 'done');

    const finalView = await request('/api/me', { headers: auth(tokens.jordan.token) });
    assert(finalView.json.allFinished === true && finalView.json.team, 'team unlocked');
    assert(finalView.json.team.definitionLine === teamMath.line, 'team line ' + finalView.json.team.definitionLine + ' vs ' + teamMath.line);
    for (const id of ['jordan', 'crow', 'coby']) {
      const got = finalView.json.team.players.find((player) => player.id === id);
      const expected = teamMath.tops[id];
      got.topWords.forEach((word, i) => {
        assert(word.id === expected[i][0] && word.points === expected[i][1], id + ' team top ' + i);
      });
    }
    const agreed = new Set();
    const split = new Set();
    for (const card of cards) {
      const votes = { left: [], right: [] };
      for (const id of ['jordan', 'crow', 'coby']) votes[donePicks[id][card.number]].push(id);
      const bucket = votes.left.length === 3 || votes.right.length === 3 ? agreed : split;
      bucket.add(card.number);
      const fromApi = (votes.left.length === 3 || votes.right.length === 3
        ? finalView.json.team.agreements
        : finalView.json.team.splits
      ).find((item) => item.number === card.number);
      assert(fromApi, 'missing card ' + card.number);
      assert(fromApi.left.players.slice().sort().join() === votes.left.slice().sort().join(), 'left votes ' + card.number);
      assert(fromApi.right.players.slice().sort().join() === votes.right.slice().sort().join(), 'right votes ' + card.number);
    }
    assert(finalView.json.team.agreements.length === agreed.size, 'agreement count');
    assert(finalView.json.team.splits.length === split.size, 'split count');

    const sharedAll = finalView.json.team.sharedAll.map((word) => word.id);
    const sharedTwo = finalView.json.team.sharedTwo.map((word) => word.id);
    for (const id of sharedAll) assert(teamMath.share[id] === 3, id + ' should be shared by all');
    for (const id of sharedTwo) assert(teamMath.share[id] === 2, id + ' should be shared by two');
    const teamText = await jordan.page.locator('#def').evaluate((el) => el.textContent.replace(/\s+/g, ' ').trim());
    assert(teamText === 'noun. ' + teamMath.line, 'team definition text: ' + teamText);

    shots.push(await shot(jordan.page, 'team_words.png'));
    await jordan.page.click('#tab-cards');
    await jordan.page.locator('#pane-cards').waitFor({ state: 'visible' });
    shots.push(await shot(jordan.page, 'team_cards.png'));

    const desktop = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
      colorScheme: 'light',
    });
    const desk = await desktop.newPage();
    await desk.goto(tokens.jordan.url + '#team', { waitUntil: 'networkidle' });
    await desk.locator('#screen-team').waitFor({ state: 'visible' });
    await desk.waitForFunction(() => document.getElementById('def-body').dataset.reveal === 'done');
    const deskText = await desk.locator('#def').evaluate((el) => el.textContent.replace(/\s+/g, ' ').trim());
    assert(deskText === 'noun. ' + teamMath.line, 'desktop definition');
    shots.push(await shot(desk, 'team_desktop.png'));

    console.log('team line: ' + teamMath.line);
    console.log('agreements ' + agreed.size + ' splits ' + split.size);
    console.log('PASS');
    console.log(shots.join('\n'));
  } catch (err) {
    console.error('FAIL ' + (err && err.stack ? err.stack : err));
    if (proc.log) console.error(proc.log().slice(-2000));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    proc.kill('SIGTERM');
  }
}

main();
