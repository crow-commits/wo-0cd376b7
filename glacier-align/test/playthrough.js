'use strict';

// The live deck is one round of 30. Crow already has cards 1–30 saved.
// ALIGN_ROUND2 stays off. A second server turns it on to confirm a
// one-round deck still finishes instead of asking for a missing round.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DECK = JSON.parse(fs.readFileSync(path.join(ROOT, 'cards.json'), 'utf8'));
const ROUND1 = DECK.rounds[0].cards;

function fail(message) { throw new Error(message); }
function assert(cond, message) { if (!cond) fail(message); }

function cap(word) { return word.charAt(0).toUpperCase() + word.slice(1); }
function sentence(ids) {
  return ids.map((id, i) => (i === 0 ? cap(id) : id)).join(', ') + '.';
}
function token() { return crypto.randomBytes(32).toString('base64url'); }

function traitMaxes(cards) {
  const maxes = {};
  for (const card of cards) {
    for (const side of ['left', 'right']) {
      for (const trait of card[side].traits) maxes[trait] = (maxes[trait] || 0) + 1;
    }
  }
  return maxes;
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
  return Object.entries(totals).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
}
function sideFor(player, n) {
  if (player === 'jordan') return n % 3 === 0 ? 'right' : 'left';
  if (player === 'crow') return n % 2 === 0 ? 'right' : 'left';
  return n % 4 === 0 ? 'right' : 'left';
}
function picksThrough(player, count) {
  const picks = {};
  for (let n = 1; n <= count; n++) picks[String(n)] = sideFor(player, n);
  return picks;
}

function startServer(env) {
  const proc = spawn(process.execPath, ['server/server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (chunk) => { proc.err = (proc.err || '') + chunk.toString(); });
  return proc;
}

async function waitReady(origin) {
  const start = Date.now();
  while (Date.now() - start < 8000) {
    try {
      const res = await fetch(origin + '/');
      if (res.status === 200) return;
    } catch (err) {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  fail('server did not start');
}

async function request(origin, urlPath, options) {
  const res = await fetch(origin + urlPath, options);
  const text = await res.text();
  let json = null;
  if (text && (text[0] === '{' || text[0] === '[')) json = JSON.parse(text);
  return { status: res.status, text: text, json: json };
}

function writeSeed(file, picks, tokens) {
  const state = {
    version: 1,
    tokens: tokens,
    picks: {
      jordan: picks.jordan || {},
      crow: picks.crow || {},
      coby: picks.coby || {},
    },
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
}

async function answer(page, side) {
  if (await page.locator('#screen-start').isVisible()) {
    await page.click('#start-round1');
    await page.locator('#screen-play').waitFor({ state: 'visible' });
  }
  const before = await page.locator('#count-label').evaluate((el) => el.textContent);
  await page.locator(side === 'left' ? '#choose-left' : '#choose-right').click();
  await page.waitForFunction((prev) => {
    const result = document.getElementById('screen-result');
    if (result && !result.hidden) return true;
    const label = document.getElementById('count-label');
    return label && label.textContent !== prev;
  }, before, { timeout: 8000 });
}

async function playRange(page, player, from, to) {
  for (let n = from; n <= to; n++) await answer(page, sideFor(player, n));
}

async function openPlayer(browser, link) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    hasTouch: true,
    colorScheme: 'light',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(link, { waitUntil: 'networkidle' });
  return { context: context, page: page };
}

async function driftLeft(page) {
  const box = await page.locator('.half-left').boundingBox();
  assert(box, 'left half has no box');
  const x = box.x + box.width * 0.45;
  const y = box.y + box.height * 0.5;
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 0 }],
  });
  for (let i = 1; i <= 5; i++) {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: Math.round(x - 20 * (i / 5)), y: Math.round(y), id: 0 }],
    });
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach();
}

async function main() {
  await selfResetChecks();
  const maxes = traitMaxes(ROUND1);
  assert(DECK.rounds.length === 1 && ROUND1.length === 30, 'deck is one round of 30');
  for (const trait of DECK.traits) {
    assert(DECK.trait_counts[trait] === maxes[trait], trait + ' count ' + DECK.trait_counts[trait] + ' vs ' + maxes[trait]);
  }
  const expectedNames = [
    ['Burgers', 'Pizza'], ['Red', 'Blue'], ['Limousine', 'Sports car'], ['Beach', 'Mountains'],
    ['Coffee', 'Tea'], ['Sunrise', 'Sunset'], ['Concert', 'Sports game'], ['Sneakers', 'Boots'],
    ['City', 'Countryside'], ['Summer', 'Winter'], ['Dogs', 'Cats'], ['Tacos', 'Sushi'],
    ['Rock', 'Hip-hop'], ['Road trip', 'Flight'], ['Black', 'White'], ['Steak', 'Lobster'],
    ['Movie theater', 'Couch at home'], ['Football', 'Basketball'], ['Hotel', 'Cabin'],
    ['Gold', 'Silver'], ['Big party', 'Small dinner'], ['Snowboard', 'Skis'],
    ['Night out', 'Night in'], ['Fries', 'Onion rings'], ['Truck', 'Convertible'],
    ['Vegas', 'New York'], ['Champagne', 'Beer'], ['Hoodie', 'Suit'],
    ['Front row', 'VIP box'], ['Ice cream', 'Cake'],
  ];
  expectedNames.forEach((pair, i) => {
    assert(ROUND1[i].left.name === pair[0] && ROUND1[i].right.name === pair[1], 'card ' + (i + 1) + ' labels');
    assert(ROUND1[i].left.traits.length === 2 && ROUND1[i].right.traits.length === 2, 'card ' + (i + 1) + ' tags');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glacier-r1-'));
  const dataFile = path.join(dir, 'state.json');
  const linksFile = path.join(dir, 'links.txt');
  const port = 26000 + Math.floor(Math.random() * 8000);
  const origin = 'http://127.0.0.1:' + port;
  const tokens = { jordan: token(), crow: token(), coby: token() };
  const crowPicks = picksThrough('crow', 30);
  writeSeed(dataFile, { crow: crowPicks }, tokens);

  const proc = startServer({
    PORT: String(port),
    ALIGN_DATA_PATH: dataFile,
    ALIGN_LINKS_PATH: linksFile,
    ALIGN_BASE_URL: origin,
    ALIGN_RESET_SECRET: 'reset-' + token(),
  });
  let browser;
  try {
    await waitReady(origin);
    const afterBoot = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert(Object.keys(afterBoot.picks.crow).length === 30, 'boot kept Crow\'s 30 picks');
    assert(afterBoot.tokens.jordan === tokens.jordan, 'boot kept the existing tokens');
    assert(!afterBoot.picks.jordan['1'], 'Jordan still has no picks');

    afterBoot.picks.crow['31'] = 'left';
    fs.writeFileSync(dataFile, JSON.stringify(afterBoot, null, 2) + '\n');

    const crow = await request(origin, '/api/me', { headers: { Authorization: 'Bearer ' + tokens.crow } });
    assert(crow.json.phase === 'result' && crow.json.finished === true, 'Crow lands on the personal result');
    assert(crow.json.game.rounds === 1 && crow.json.game.cards === 30 && crow.json.game.round2 === false, 'game is round 1 only');
    assert(crow.json.team == null, 'team stays closed');
    assert(crow.json.answered === 30, 'answered is the 30 round-1 cards');
    const expected = top5(score(ROUND1, crowPicks));
    crow.json.topWords.forEach((word, i) => {
      assert(word.id === expected[i][0] && word.points === expected[i][1], 'crow word ' + i);
      assert(word.max === maxes[word.id], 'max for ' + word.id + ' is ' + word.max + ' expected ' + maxes[word.id]);
    });
    crow.json.topWords.forEach((word, i) => {
      assert(word.points === expected[i][1], 'inactive card 31 did not change the score');
    });

    const blocked = await request(origin, '/api/pick', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens.jordan, 'Content-Type': 'application/json' },
      body: JSON.stringify({ card: 31, side: 'left' }),
    });
    assert(blocked.status === 400, 'card 31 is rejected while round 2 is off');

    const { chromium } = require('playwright');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const jordan = await openPlayer(browser, origin + '/p/' + tokens.jordan);
    const coby = await openPlayer(browser, origin + '/p/' + tokens.coby);
    const crowPage = await openPlayer(browser, origin + '/p/' + tokens.crow);

    await crowPage.page.locator('#screen-result').waitFor({ state: 'visible' });
    await crowPage.page.waitForFunction(() => document.getElementById('def-body').dataset.reveal === 'done');
    const crowText = await crowPage.page.locator('#result-meta').evaluate((el) => el.textContent);
    assert(/Round 1 done · 30 of 30/.test(crowText), 'crow result meta ' + crowText);
    assert(await crowPage.page.locator('#screen-start').isHidden(), 'crow is not sent back to the start');

    await jordan.page.locator('#screen-start').waitFor({ state: 'visible' });
    const lede = await jordan.page.locator('#lede').evaluate((el) => el.textContent);
    const startText = await jordan.page.locator('#screen-start').innerText();
    assert(lede.indexOf('One round of 30 cards') === 0, 'start lede ' + lede);
    assert(!/two rounds|60 cards|both rounds/i.test(startText), 'start copy still mentions two rounds or 60 cards');
    assert((await jordan.page.locator('#stat-rounds').textContent()) === '1', 'stat rounds');
    assert((await jordan.page.locator('#stat-cards').textContent()) === '30', 'stat cards');

    await jordan.page.click('#start-round1');
    await jordan.page.locator('#screen-play').waitFor({ state: 'visible' });
    await jordan.page.setViewportSize({ width: 360, height: 740 });
    await jordan.page.evaluate(() => {
      const opt = document.getElementById('opt-left');
      opt.className = 'opt xlong';
      opt.textContent = 'A midweek European night match in the rain';
      const note = document.getElementById('note-left');
      note.hidden = false;
      note.textContent = 'A soccer game played at night in the middle of the week.';
    });
    const fit = await jordan.page.evaluate(() => {
      const card = document.getElementById('card').getBoundingClientRect();
      const note = document.getElementById('note-left').getBoundingClientRect();
      const hint = document.querySelector('.half-left .half-hint').getBoundingClientRect();
      const half = document.querySelector('.half-left').getBoundingClientRect();
      return {
        visible: note.height > 8,
        inside: note.right <= half.right + 1 && note.left >= half.left - 1 && note.bottom <= card.bottom + 1,
        aboveHint: note.bottom <= hint.top + 2,
      };
    });
    assert(fit.visible && fit.inside && fit.aboveHint, 'note fits on a long card at 360px ' + JSON.stringify(fit));
    await jordan.page.setViewportSize({ width: 390, height: 844 });

    await playRange(jordan.page, 'jordan', 1, 11);
    assert((await jordan.page.locator('#count-label').evaluate((el) => el.textContent)) === '12/30', 'mid count');
    await jordan.page.reload({ waitUntil: 'networkidle' });
    await jordan.page.locator('#screen-play').waitFor({ state: 'visible' });
    assert((await jordan.page.locator('#round-label').evaluate((el) => el.textContent)) === 'Round 1', 'resume round');
    assert((await jordan.page.locator('#count-label').evaluate((el) => el.textContent)) === '12/30', 'resume count');
    console.log('refresh resume passed');

    await Promise.all([
      playRange(jordan.page, 'jordan', 12, 30),
      playRange(coby.page, 'coby', 1, 10),
    ]);
    await jordan.page.locator('#screen-result').waitFor({ state: 'visible' });
    const mid = await request(origin, '/api/me', { headers: { Authorization: 'Bearer ' + tokens.jordan } });
    assert(mid.json.finished === true && mid.json.allFinished === false && mid.json.team == null, 'team hidden until Coby finishes');
    const jordanTop = top5(score(ROUND1, picksThrough('jordan', 30)));
    mid.json.topWords.forEach((word, i) => {
      assert(word.id === jordanTop[i][0] && word.points === jordanTop[i][1], 'jordan top ' + i);
      assert(word.max === maxes[word.id], 'jordan max ' + word.id);
    });
    console.log('jordan line: ' + mid.json.definitionLine);

    await playRange(coby.page, 'coby', 11, 30);
    await coby.page.locator('#screen-result').waitFor({ state: 'visible' });
    await jordan.page.reload({ waitUntil: 'networkidle' });
    await jordan.page.locator('#team-btn').waitFor({ state: 'visible' });
    const unlocked = await request(origin, '/api/me', { headers: { Authorization: 'Bearer ' + tokens.jordan } });
    assert(unlocked.json.allFinished === true && unlocked.json.team, 'team unlocked after round 1');
    assert(unlocked.json.team.agreements.length + unlocked.json.team.splits.length === 30, 'team covers 30 cards');
    for (const card of ROUND1) {
      const votes = { left: [], right: [] };
      for (const id of ['jordan', 'crow', 'coby']) {
        const picks = id === 'jordan' ? picksThrough('jordan', 30) : id === 'crow' ? crowPicks : picksThrough('coby', 30);
        votes[picks[String(card.number)]].push(id);
      }
      const list = votes.left.length === 3 || votes.right.length === 3
        ? unlocked.json.team.agreements
        : unlocked.json.team.splits;
      const found = list.find((item) => item.number === card.number);
      assert(found, 'missing card ' + card.number);
      assert(found.left.players.slice().sort().join() === votes.left.sort().join(), 'left ' + card.number);
      assert(found.right.players.slice().sort().join() === votes.right.sort().join(), 'right ' + card.number);
    }
    const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert(saved.picks.crow['31'] === 'left', 'inactive card 31 pick was kept');
    assert(Object.keys(saved.picks.crow).filter((key) => Number(key) <= 30).length === 30, 'round 1 picks still stored');
    assert(saved.tokens.crow === tokens.crow, 'token still the same');
    console.log('round 1 team passed');

    await leftOptionRegression();
    console.log('PASS');
  } catch (err) {
    console.error('FAIL ' + (err && err.stack ? err.stack : err));
    if (proc.err) console.error(proc.err.slice(-1500));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    proc.kill('SIGTERM');
  }
}

async function leftOptionRegression() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glacier-r2-'));
  const dataFile = path.join(dir, 'state.json');
  const linksFile = path.join(dir, 'links.txt');
  const port = 30000 + Math.floor(Math.random() * 8000);
  const origin = 'http://127.0.0.1:' + port;
  const tokens = { jordan: token(), crow: token(), coby: token() };
  writeSeed(dataFile, { jordan: picksThrough('jordan', 5) }, tokens);
  const proc = startServer({
    PORT: String(port),
    ALIGN_DATA_PATH: dataFile,
    ALIGN_LINKS_PATH: linksFile,
    ALIGN_BASE_URL: origin,
    ALIGN_ROUND2: '1',
    ALIGN_RESET_SECRET: 'reset-' + token(),
  });
  let browser;
  try {
    await waitReady(origin);
    const flagged = await request(origin, '/api/me', { headers: { Authorization: 'Bearer ' + tokens.jordan } });
    assert(flagged.json.game.round2 === false && flagged.json.game.rounds === 1 && flagged.json.game.cards === 30, 'one-round deck ignores a second round');
    assert(flagged.json.phase === 'play' && flagged.json.card.number === 6, 'resumes inside the only round');
    const done = await request(origin, '/api/me', { headers: { Authorization: 'Bearer ' + tokens.crow } });
    const crowDone = picksThrough('crow', 30);
    writeSeed(dataFile, { jordan: picksThrough('jordan', 5), crow: crowDone }, tokens);
    const crowView = await request(origin, '/api/me', { headers: { Authorization: 'Bearer ' + tokens.crow } });
    assert(crowView.json.phase === 'result' && crowView.json.finished === true, 'full hand is the result, not a missing round 2, got ' + crowView.json.phase);
    assert(crowView.json.continue === undefined, 'no continue payload');
    const { chromium } = require('playwright');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const jordan = await openPlayer(browser, origin + '/p/' + tokens.jordan);
    await jordan.page.locator('#screen-play').waitFor({ state: 'visible' });
    await jordan.page.reload({ waitUntil: 'networkidle' });
    await jordan.page.locator('#screen-play').waitFor({ state: 'visible' });
    assert((await jordan.page.evaluate(() => document.body.dataset.card)) === '6', 'refresh stays on the next card');
    assert((await jordan.page.locator('#opt-left').evaluate((el) => el.textContent)) === 'Sunrise', 'card 6 left is Sunrise');
    await driftLeft(jordan.page);
    await jordan.page.waitForFunction(() => document.body.dataset.card === '7', null, { timeout: 8000 });
    const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert(saved.picks.jordan['6'] === 'left', 'messy left press saved as left, got ' + saved.picks.jordan['6']);
    console.log('left option after refresh passed');
  } finally {
    if (browser) await browser.close().catch(() => {});
    proc.kill('SIGTERM');
  }
}

async function selfResetChecks() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glacier-reset-'));
  const dataFile = path.join(dir, 'state.json');
  const linksFile = path.join(dir, 'links.txt');
  const port = 34000 + Math.floor(Math.random() * 8000);
  const origin = 'http://127.0.0.1:' + port;
  const tokens = { jordan: token(), crow: token(), coby: token() };
  const jordanPicks = { '1': 'left', '2': 'right' };
  const cobyPicks = { '1': 'right' };
  const crowPicks = picksThrough('crow', 30);
  writeSeed(dataFile, { jordan: jordanPicks, crow: crowPicks, coby: cobyPicks }, tokens);
  const proc = startServer({
    PORT: String(port),
    ALIGN_DATA_PATH: dataFile,
    ALIGN_LINKS_PATH: linksFile,
    ALIGN_BASE_URL: origin,
    ALIGN_SELF_RESET_PLAYERS: 'crow',
    ALIGN_RESET_SECRET: 'reset-' + token(),
  });
  let browser;
  try {
    await waitReady(origin);
    const denied = await request(origin, '/api/reset-me', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens.jordan, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert(denied.status === 403, 'jordan reset status ' + denied.status);
    const jordanMe = await request(origin, '/api/me', { headers: { Authorization: 'Bearer ' + tokens.jordan } });
    assert(!Object.prototype.hasOwnProperty.call(jordanMe.json, 'canReset'), 'jordan is not offered reset');
    assert(jordanMe.json.answered === 2, 'jordan progress unchanged');
    let saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert(saved.picks.jordan['1'] === 'left' && saved.picks.jordan['2'] === 'right', 'jordan picks unchanged');
    assert(!saved.pickHistory || !saved.pickHistory.jordan, 'denied reset wrote no history');

    const crowBefore = await request(origin, '/api/me', { headers: { Authorization: 'Bearer ' + tokens.crow } });
    assert(crowBefore.json.canReset === true, 'crow can reset');
    const first = await request(origin, '/api/reset-me', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens.crow, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert(first.status === 200 && first.json.answered === 0 && first.json.phase === 'start', 'crow is back at the start');
    assert(first.json.card && first.json.card.number === 1 && first.json.card.left === 'Burgers', 'card 1 is Burgers');
    assert(first.json.team == null, 'team locks again');
    assert(first.json.canReset === true, 'reset still offered');
    saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert(Object.keys(saved.picks.crow).length === 0, 'crow picks cleared');
    assert(saved.picks.jordan['1'] === 'left' && saved.picks.coby['1'] === 'right', 'other picks untouched');
    assert(saved.tokens.crow === tokens.crow && saved.tokens.jordan === tokens.jordan, 'tokens unchanged');
    assert(saved.pickHistory.crow.length === 1, 'one history entry');
    assert(saved.pickHistory.crow[0].picks['30'] === crowPicks['30'], 'history kept the old hand');
    assert(!Number.isNaN(Date.parse(saved.pickHistory.crow[0].resetAt)), 'resetAt is a time');

    const again = await request(origin, '/api/pick', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens.crow, 'Content-Type': 'application/json' },
      body: JSON.stringify({ card: 1, side: 'left' }),
    });
    assert(again.status === 200 && again.json.answered === 1, 'picks save after reset');
    const second = await request(origin, '/api/reset-me', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens.crow, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert(second.status === 200 && second.json.phase === 'start', 'second reset');
    saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert(saved.pickHistory.crow.length === 2, 'two history entries');
    assert(saved.pickHistory.crow[0].picks['30'] === crowPicks['30'], 'first history entry kept');
    assert(saved.pickHistory.crow[1].picks['1'] === 'left' && !saved.pickHistory.crow[1].picks['30'], 'second entry is the new run');
    assert(saved.picks.jordan['2'] === 'right', 'jordan still intact after two crow resets');

    const { chromium } = require('playwright');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    for (let n = 1; n <= 30; n++) {
      const res = await request(origin, '/api/pick', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tokens.crow, 'Content-Type': 'application/json' },
        body: JSON.stringify({ card: n, side: 'left' }),
      });
      assert(res.status === 200, 'reseed ' + n);
    }
    const page = await (await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      hasTouch: true,
    })).newPage();
    await page.goto(origin + '/p/' + tokens.crow, { waitUntil: 'networkidle' });
    await page.locator('#screen-result').waitFor({ state: 'visible' });
    await page.locator('#play-again').waitFor({ state: 'visible' });
    await page.click('#play-again');
    await page.locator('#replay-sheet').waitFor({ state: 'visible' });
    const confirm = await page.locator('#replay-sheet').innerText();
    assert(confirm.indexOf('Start over from card 1? Your current picks are saved.') !== -1, 'confirm copy');
    await page.click('#replay-yes');
    await page.locator('#screen-start').waitFor({ state: 'visible' });
    await page.click('#start-round1');
    await page.locator('#screen-play').waitFor({ state: 'visible' });
    assert((await page.locator('#opt-left').innerText()) === 'Burgers', 'back on card 1');
    await page.click('#choose-left');
    await page.waitForFunction(() => document.body.dataset.card === '2');
    saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert(saved.picks.crow['1'] === 'left', 'new run saved');
    assert(saved.pickHistory.crow.length === 3, 'browser reset appended history');
    console.log('self reset passed');
  } finally {
    if (browser) await browser.close().catch(() => {});
    proc.kill('SIGTERM');
  }
}

main();
