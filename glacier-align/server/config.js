'use strict';

// The one switch for this release. Round 2 (cards 31–60) stays in the deck
// and in the game code, but it is off unless ALIGN_ROUND2=1.
module.exports = {
  round2: process.env.ALIGN_ROUND2 === '1',
};
