// node bench.js <model> <left|right|mix> [n]
process.env.ALIGN_AI_MODEL = process.argv[2];
const ai = require('./app/server/ai');
const { loadDeck } = require('./app/server/game');
const path = require('path');
const cards = loadDeck(JSON.parse(require('fs').readFileSync(path.join(__dirname, 'app', 'cards.json'), 'utf8')));
const mode = process.argv[3] || 'left';
const picks = {};
cards.forEach((c, i) => { picks[String(c.number)] = mode === 'mix' ? (i % 3 ? 'left' : 'right') : mode; });
(async () => {
  for (let i = 0; i < Number(process.argv[4] || 1); i++) {
    try {
      const r = await ai.describe(cards, picks, '/tmp/ai-bench-state.json');
      console.log(JSON.stringify({ ms: r.ms, attempts: r.attempts, words: r.words }));
    } catch (e) { console.log('ERR', e.kind, e.message); }
  }
})();
