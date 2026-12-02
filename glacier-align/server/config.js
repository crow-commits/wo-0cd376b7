'use strict';

// The one switch. Off unless ALIGN_ROUND2=1. A second round is dealt only
// when this is on and the deck file actually contains those cards.
module.exports = {
  round2: process.env.ALIGN_ROUND2 === '1',
};
