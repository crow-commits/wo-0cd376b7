'use strict';

// Deck scoring and the public view of a game.
// Traits never leave this module. Other players' picks and words are added
// to a response only after all three have finished both rounds.

const PLAYERS = [
  { id: 'jordan', name: 'Jordan', initials: 'J' },
  { id: 'crow', name: 'Crow', initials: 'C' },
  { id: 'coby', name: 'Coby', initials: 'Co' },
];

const MAX_POINTS = 12;
const DECK_LENGTH = 60;
const ROUND_LENGTH = 30;

function loadDeck(doc) {
  const cards = [];
  for (const round of doc.rounds || []) {
    for (const card of round.cards || []) cards.push(card);
  }
  cards.sort((a, b) => a.number - b.number);
  if (cards.length !== DECK_LENGTH) {
    throw new Error('Deck must contain 60 cards');
  }
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (card.number !== i + 1) throw new Error('Card numbers must be 1..60 in order');
    for (const side of ['left', 'right']) {
      if (!card[side] || typeof card[side].name !== 'string') {
        throw new Error('Card ' + card.number + ' is missing a ' + side + ' name');
      }
      if (!Array.isArray(card[side].traits) || card[side].traits.length !== 2) {
        throw new Error('Card ' + card.number + ' ' + side + ' needs two traits');
      }
    }
  }
  return cards;
}

function capWord(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function sentenceFromIds(ids) {
  const parts = ids.map((id, i) => (i === 0 ? capWord(id) : id));
  return parts.join(', ') + '.';
}

function scorePlayer(cards, picks) {
  const totals = {};
  for (const card of cards) {
    const side = picks[String(card.number)];
    if (side !== 'left' && side !== 'right') continue;
    for (const trait of card[side].traits) {
      totals[trait] = (totals[trait] || 0) + 1;
    }
  }
  return totals;
}

function topWords(totals, n) {
  const entries = Object.entries(totals);
  entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return entries.slice(0, n == null ? 5 : n).map(([id, points], i) => ({
    rank: i + 1,
    id: id,
    word: capWord(id),
    points: points,
    max: MAX_POINTS,
  }));
}

function answeredCount(picks) {
  let n = 0;
  for (let i = 1; i <= DECK_LENGTH; i++) {
    const side = picks[String(i)];
    if (side !== 'left' && side !== 'right') break;
    n++;
  }
  return n;
}

function phaseFor(answered) {
  if (answered <= 0) return 'start';
  if (answered < ROUND_LENGTH) return 'play';
  if (answered === ROUND_LENGTH) return 'round2';
  if (answered < DECK_LENGTH) return 'play';
  return 'result';
}

function cardView(card) {
  const round = card.number <= ROUND_LENGTH ? 1 : 2;
  const index = round === 1 ? card.number : card.number - ROUND_LENGTH;
  return {
    number: card.number,
    round: round,
    index: index,
    of: ROUND_LENGTH,
    left: card.left.name,
    right: card.right.name,
  };
}

function byCombined(a, b) {
  return b.combined - a.combined || a.id.localeCompare(b.id);
}

function buildTeam(cards, picksById) {
  const totals = {};
  const tops = {};
  for (const player of PLAYERS) {
    totals[player.id] = scorePlayer(cards, picksById[player.id] || {});
    tops[player.id] = topWords(totals[player.id]);
  }

  const combined = {};
  for (const card of cards) {
    for (const side of ['left', 'right']) {
      for (const trait of card[side].traits) {
        if (combined[trait] == null) combined[trait] = 0;
      }
    }
  }
  for (const player of PLAYERS) {
    for (const [id, points] of Object.entries(totals[player.id])) {
      combined[id] = (combined[id] || 0) + points;
    }
  }

  const words = Object.keys(combined).map((id) => {
    const who = [];
    const ranks = {};
    for (const player of PLAYERS) {
      const found = tops[player.id].find((word) => word.id === id);
      ranks[player.id] = found ? found.rank : null;
      if (found) who.push(player.id);
    }
    return {
      id: id,
      word: capWord(id),
      combined: combined[id] || 0,
      who: who,
      share: who.length,
      ranks: ranks,
    };
  });

  const sharedAll = words.filter((word) => word.share === 3).sort(byCombined);
  const sharedTwo = words.filter((word) => word.share === 2).sort(byCombined);
  const onlyOne = words.filter((word) => word.share === 1).sort(byCombined);

  // All-three words first, then two-person words, each group by combined points.
  // Cap at 5. If fewer than 5 are shared, fill with the highest combined words left.
  let definitionIds = sharedAll.map((word) => word.id).concat(sharedTwo.map((word) => word.id));
  if (definitionIds.length > 5) {
    definitionIds = definitionIds.slice(0, 5);
  } else if (definitionIds.length < 5) {
    const used = new Set(definitionIds);
    const fillers = words.filter((word) => !used.has(word.id)).sort(byCombined);
    for (const filler of fillers) {
      definitionIds.push(filler.id);
      if (definitionIds.length === 5) break;
    }
  }

  const agreements = [];
  const splits = [];
  for (const card of cards) {
    const left = [];
    const right = [];
    for (const player of PLAYERS) {
      const side = (picksById[player.id] || {})[String(card.number)];
      if (side === 'left') left.push(player.id);
      else if (side === 'right') right.push(player.id);
    }
    const view = {
      number: card.number,
      round: card.number <= ROUND_LENGTH ? 1 : 2,
      index: card.number <= ROUND_LENGTH ? card.number : card.number - ROUND_LENGTH,
      of: ROUND_LENGTH,
      left: { name: card.left.name, players: left },
      right: { name: card.right.name, players: right },
    };
    if (left.length === 3 || right.length === 3) agreements.push(view);
    else splits.push(view);
  }

  return {
    players: PLAYERS.map((player) => ({
      id: player.id,
      name: player.name,
      initials: player.initials,
      topWords: tops[player.id],
    })),
    sharedAll: sharedAll,
    sharedTwo: sharedTwo,
    onlyOne: onlyOne,
    definitionWords: definitionIds.map((id, i) => (i === 0 ? capWord(id) : id)),
    definitionLine: sentenceFromIds(definitionIds),
    agreements: agreements,
    splits: splits,
  };
}

function rosterView(state, selfId) {
  return PLAYERS.map((player) => {
    const answered = answeredCount(state.picks[player.id] || {});
    return {
      id: player.id,
      name: player.name,
      initials: player.initials,
      finished: answered >= DECK_LENGTH,
      started: answered > 0,
      you: player.id === selfId,
    };
  });
}

function allFinished(state) {
  return PLAYERS.every((player) => answeredCount(state.picks[player.id] || {}) >= DECK_LENGTH);
}

// What one authenticated player is allowed to see.
function publicState(cards, state, playerId) {
  const picks = state.picks[playerId] || {};
  const answered = answeredCount(picks);
  const finished = answered >= DECK_LENGTH;
  const everyone = allFinished(state);
  const you = PLAYERS.find((player) => player.id === playerId);
  const body = {
    you: { id: you.id, name: you.name, initials: you.initials },
    phase: phaseFor(answered),
    answered: answered,
    total: DECK_LENGTH,
    finished: finished,
    allFinished: everyone,
    roster: rosterView(state, playerId),
    card: answered < DECK_LENGTH ? cardView(cards[answered]) : null,
    topWords: null,
    definitionWords: null,
    definitionLine: null,
    team: null,
  };

  if (finished) {
    const top = topWords(scorePlayer(cards, picks));
    const ids = top.map((word) => word.id);
    body.topWords = top;
    body.definitionWords = ids.map((id, i) => (i === 0 ? capWord(id) : id));
    body.definitionLine = sentenceFromIds(ids);
  }

  if (everyone) body.team = buildTeam(cards, state.picks);
  return body;
}

// 'ok' | 'idempotent' | 'conflict' | 'invalid'
function validatePick(state, playerId, card, side) {
  if (!Number.isInteger(card) || card < 1 || card > DECK_LENGTH) return 'invalid';
  if (side !== 'left' && side !== 'right') return 'invalid';
  const picks = state.picks[playerId] || {};
  const existing = picks[String(card)];
  if (existing === side) return 'idempotent';
  if (existing) return 'conflict';
  if (card !== answeredCount(picks) + 1) return 'invalid';
  return 'ok';
}

module.exports = {
  PLAYERS,
  MAX_POINTS,
  DECK_LENGTH,
  ROUND_LENGTH,
  loadDeck,
  capWord,
  sentenceFromIds,
  scorePlayer,
  topWords,
  answeredCount,
  phaseFor,
  publicState,
  validatePick,
  buildTeam,
};
