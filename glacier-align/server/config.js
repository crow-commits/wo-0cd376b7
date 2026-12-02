'use strict';

// The one switch. Off unless ALIGN_ROUND2=1. A second round is dealt only
// when this is on and the deck file actually contains those cards.
// ALIGN_SELF_RESET_PLAYERS is a comma list of ids who may replay. Default: crow.

function selfResetPlayers() {
  const raw = process.env.ALIGN_SELF_RESET_PLAYERS;
  const source = raw == null ? 'crow' : raw;
  const allowed = new Set();
  source.split(',').forEach((part) => {
    const id = part.trim().toLowerCase();
    if (id) allowed.add(id);
  });
  return allowed;
}

function canSelfReset(playerId) {
  return selfResetPlayers().has(String(playerId || '').toLowerCase());
}

module.exports = {
  round2: process.env.ALIGN_ROUND2 === '1',
  selfResetPlayers,
  canSelfReset,
};
