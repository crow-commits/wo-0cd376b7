'use strict';

// Deck scoring and the public view of a game.
// Traits never leave this module. Other players' picks and words are added
// to a response only after every player has finished the rounds that are on.
// Picks for cards outside the active set are ignored here and never deleted.

const { round2, canSelfReset } = require('./config');

// AI test version: Crow, Jordan and Coby. Tokens are minted on boot for any
// new id; existing tokens (including crow-test) are left alone.
const PLAYERS = [
  { id: 'crow-test', name: 'Crow', initials: 'C' },
  { id: 'jordan', name: 'Jordan', initials: 'J' },
  { id: 'coby', name: 'Coby', initials: 'Co' },
];

const ROUND_LENGTH = 30;

function secondRoundInDeck(cards) {
  return cards.some((card) => card.number > ROUND_LENGTH);
}

// Round 2 is dealt only when the switch is on AND the deck actually has those cards.
function playingRound2(cards) {
  return round2 && secondRoundInDeck(cards);
}

function activeTotal(cards) {
  if (playingRound2(cards)) return cards.length;
  return cards.filter((card) => card.number <= ROUND_LENGTH).length;
}

function loadDeck(doc) {
  const known = new Set(doc.traits || []);
  const cards = [];
  for (const round of doc.rounds || []) {
    for (const card of round.cards || []) cards.push(card);
  }
  cards.sort((a, b) => a.number - b.number);
  if (!cards.length) throw new Error('Deck has no cards');
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (card.number !== i + 1) throw new Error('Card numbers must be 1..' + cards.length + ' in order');
    for (const side of ['left', 'right']) {
      if (!card[side] || typeof card[side].name !== 'string') {
        throw new Error('Card ' + card.number + ' is missing a ' + side + ' name');
      }
      if (!Array.isArray(card[side].traits) || card[side].traits.length !== 2) {
        throw new Error('Card ' + card.number + ' ' + side + ' needs two traits');
      }
      for (const trait of card[side].traits) {
        if (known.size && !known.has(trait)) {
          throw new Error('Card ' + card.number + ' uses unknown trait ' + trait);
        }
      }
    }
  }
  return cards;
}

function activeCards(cards) {
  const total = activeTotal(cards);
  return cards.filter((card) => card.number <= total);
}

function cardsThrough(cards, lastNumber) {
  return cards.filter((card) => card.number <= lastNumber);
}

function capWord(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function sentenceFromIds(ids) {
  const parts = ids.map((id, i) => (i === 0 ? capWord(id) : id));
  return parts.join(', ') + '.';
}

function scorePlayer(cardList, picks) {
  const totals = {};
  for (const card of cardList) {
    const side = picks[String(card.number)];
    if (side !== 'left' && side !== 'right') continue;
    for (const trait of card[side].traits) {
      totals[trait] = (totals[trait] || 0) + 1;
    }
  }
  return totals;
}

// Same idea as the old flat 12: how many times the trait is attached to an
// option in this card set. Round 1 is not a flat 12.
function traitMaxes(cardList) {
  const maxes = {};
  for (const card of cardList) {
    for (const side of ['left', 'right']) {
      for (const trait of card[side].traits) {
        maxes[trait] = (maxes[trait] || 0) + 1;
      }
    }
  }
  return maxes;
}

function topWords(totals, maxes, n) {
  const entries = Object.entries(totals);
  entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return entries.slice(0, n == null ? 5 : n).map(([id, points], i) => ({
    rank: i + 1,
    id: id,
    word: capWord(id),
    points: points,
    max: maxes[id] || 0,
  }));
}

function answeredCount(picks, limit) {
  let n = 0;
  for (let i = 1; i <= limit; i++) {
    const side = picks[String(i)];
    if (side !== 'left' && side !== 'right') break;
    n++;
  }
  return n;
}

// 2 once they have chosen to enter round 2, or already stored a round-2 pick.
function openedRound(state, playerId, deckLength) {
  const picks = (state.picks && state.picks[playerId]) || {};
  const last = deckLength == null ? ROUND_LENGTH : deckLength;
  for (let n = ROUND_LENGTH + 1; n <= last; n++) {
    const side = picks[String(n)];
    if (side === 'left' || side === 'right') return 2;
  }
  const stored = state.openedRound && Number(state.openedRound[playerId]);
  return stored >= 2 ? 2 : 1;
}

function phaseFor(cards, answered, opened) {
  const total = activeTotal(cards);
  if (answered <= 0) return 'start';
  if (!playingRound2(cards)) return answered < total ? 'play' : 'result';
  const firstRound = cards.filter((card) => card.number <= ROUND_LENGTH).length;
  if (answered < firstRound) return 'play';
  if (answered === firstRound && opened < 2) return 'roundResult';
  if (answered < total) return 'play';
  return 'result';
}

function cardView(card, cards) {
  const round = card.number <= ROUND_LENGTH ? 1 : 2;
  const inRound = cards.filter((item) => (item.number <= ROUND_LENGTH ? 1 : 2) === round);
  const index = round === 1 ? card.number : card.number - ROUND_LENGTH;
  return {
    number: card.number,
    round: round,
    index: index,
    of: inRound.length,
    left: card.left.name,
    right: card.right.name,
    leftNote: card.left.note ? String(card.left.note) : '',
    rightNote: card.right.note ? String(card.right.note) : '',
  };
}

function gameInfo(cards) {
  const second = playingRound2(cards);
  return {
    round2: second,
    rounds: second ? 2 : 1,
    cards: activeTotal(cards),
    perRound: second ? ROUND_LENGTH : activeTotal(cards),
  };
}

function byCombined(a, b) {
  return b.combined - a.combined || a.id.localeCompare(b.id);
}

function buildTeam(cardList, picksById) {
  const maxes = traitMaxes(cardList);
  const totals = {};
  const tops = {};
  for (const player of PLAYERS) {
    totals[player.id] = scorePlayer(cardList, picksById[player.id] || {});
    tops[player.id] = topWords(totals[player.id], maxes);
  }

  const combined = {};
  for (const card of cardList) {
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
  for (const card of cardList) {
    const left = [];
    const right = [];
    for (const player of PLAYERS) {
      const side = (picksById[player.id] || {})[String(card.number)];
      if (side === 'left') left.push(player.id);
      else if (side === 'right') right.push(player.id);
    }
    const round = card.number <= ROUND_LENGTH ? 1 : 2;
    const view = {
      number: card.number,
      round: round,
      index: round === 1 ? card.number : card.number - ROUND_LENGTH,
      of: ROUND_LENGTH,
      left: { name: card.left.name, players: left, note: card.left.note || '' },
      right: { name: card.right.name, players: right, note: card.right.note || '' },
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

function scoredCards(cards, phase) {
  if (phase === 'roundResult') return cardsThrough(cards, ROUND_LENGTH);
  return activeCards(cards);
}

function rosterView(state, cards) {
  const total = activeTotal(cards);
  return PLAYERS.map((player) => {
    const answered = answeredCount(state.picks[player.id] || {}, total);
    return {
      id: player.id,
      name: player.name,
      initials: player.initials,
      finished: answered >= total,
      started: answered > 0,
      you: false,
    };
  });
}

function allFinished(state, cards) {
  const total = activeTotal(cards);
  return PLAYERS.every((player) => answeredCount(state.picks[player.id] || {}, total) >= total);
}

function ownScore(cards, picks, phase) {
  const list = scoredCards(cards, phase);
  const top = topWords(scorePlayer(list, picks), traitMaxes(list));
  const ids = top.map((word) => word.id);
  return {
    topWords: top,
    definitionWords: ids.map((id, i) => (i === 0 ? capWord(id) : id)),
    definitionLine: sentenceFromIds(ids),
  };
}

function aiView(state, playerId) {
  const rec = state.ai && state.ai[playerId];
  if (!rec) return { status: 'pending' };
  if (rec.status === 'done') {
    const ids = rec.words.map((w) => w.word);
    return { status: 'done', words: rec.words, definitionLine: sentenceFromIds(ids) };
  }
  if (rec.status === 'error') return { status: 'error', reason: rec.error === 'timeout' ? 'timeout' : 'failed' };
  return { status: 'pending', since: rec.startedAt };
}

// What one authenticated player is allowed to see.
function publicState(cards, state, playerId) {
  const picks = state.picks[playerId] || {};
  const total = activeTotal(cards);
  const answered = answeredCount(picks, total);
  const opened = openedRound(state, playerId, cards.length);
  const phase = phaseFor(cards, answered, opened);
  const finished = phase === 'result';
  const everyone = allFinished(state, cards);
  const you = PLAYERS.find((player) => player.id === playerId);
  const roster = rosterView(state, cards).map((person) => {
    person.you = person.id === playerId;
    return person;
  });
  const body = {
    you: { id: you.id, name: you.name, initials: you.initials },
    game: gameInfo(cards),
    phase: phase,
    answered: answered,
    total: total,
    finished: finished,
    allFinished: everyone,
    roster: roster,
    card: answered < total ? cardView(cards[answered], cards) : null,
    ai: null,
    definitionLine: null,
    team: null,
  };

  // Results come only from the AI job (see server/ai.js). No trait tally.
  if (phase === 'roundResult' || phase === 'result') body.ai = aiView(state, playerId);
  if (canSelfReset(playerId)) body.canReset = true;
  return body;
}

function canContinue(cards, state, playerId) {
  if (!playingRound2(cards)) return false;
  const picks = state.picks[playerId] || {};
  const firstRound = cards.filter((card) => card.number <= ROUND_LENGTH).length;
  return answeredCount(picks, activeTotal(cards)) === firstRound && openedRound(state, playerId, cards.length) < 2;
}

// 'ok' | 'idempotent' | 'conflict' | 'invalid'
function validatePick(cards, state, playerId, card, side) {
  const total = activeTotal(cards);
  if (!Number.isInteger(card) || card < 1 || card > total) return 'invalid';
  if (side !== 'left' && side !== 'right') return 'invalid';
  const picks = state.picks[playerId] || {};
  const existing = picks[String(card)];
  if (existing === side) return 'idempotent';
  if (existing) return 'conflict';
  if (playingRound2(cards) && card > ROUND_LENGTH && openedRound(state, playerId, cards.length) < 2) return 'invalid';
  if (card !== answeredCount(picks, total) + 1) return 'invalid';
  return 'ok';
}

module.exports = {
  PLAYERS,
  ROUND_LENGTH,
  loadDeck,
  activeTotal,
  activeCards,
  capWord,
  sentenceFromIds,
  scorePlayer,
  traitMaxes,
  topWords,
  answeredCount,
  phaseFor,
  publicState,
  validatePick,
  buildTeam,
  canContinue,
  gameInfo,
};
