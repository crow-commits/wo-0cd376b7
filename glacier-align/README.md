# Glacier Align Test

A private, phone-first swipe game for three people at Glacier Marketing Group. Each card is a this-or-that. You swipe toward whichever side feels more like Glacier. There is no skip, no undo, and no score while you play.

The deck in `cards.json` is one round of 30 cards. Each option carries two hidden trait words. A pick gives one point to each of that option's traits, and the bar maximum is how often that word is used in the cards being played. Finishing the round shows that player's top five. The team view opens when all three have finished. `ALIGN_ROUND2` stays in the server, default off. It deals a second round only when the deck file contains one. An optional `note` on an option is shown under the label when present; none are filled in yet.

## Run

Needs Node.js 18 or newer. The server uses only the built-in `http`, `fs`, `path`, and `crypto` modules.

```bash
cd glacier-align/server
PORT=3000 ALIGN_RESET_SECRET="$(openssl rand -hex 32)" node server.js
```

On first start the server mints three unguessable links (256-bit tokens), prints them, and writes them to the links file. Give each person only their own link. The bare site root just says to use a personal link. It has no names and no game data.

To print the links again without leaving the server up:

```bash
cd glacier-align/server
PORT=3000 node mint-links.js
```

Open a link on a phone, or on a computer for the team view. Refreshing resumes the same player, because progress lives on the server under that token.

## Environment

| Variable | Purpose |
| --- | --- |
| `PORT` | Port to listen on. Defaults to `3000`. |
| `ALIGN_DATA_PATH` | JSON file for tokens and picks. Defaults to `glacier-align/data/state.json`. |
| `ALIGN_LINKS_PATH` | Where the three links are written. Defaults to `glacier-align/data/links.txt`. |
| `ALIGN_BASE_URL` | Origin printed in the links, with no trailing slash. Defaults to `http://127.0.0.1:$PORT`. Set this to the URL phones can actually open. |
| `ALIGN_RESET_SECRET` | Long random secret for the admin reset. If unset, reset is disabled. |
| `ALIGN_ROUND2` | Set to `1` to deal a second round when the deck file has one. Default is off. This deck does not. |
| `ALIGN_SELF_RESET_PLAYERS` | Comma list of player ids who may replay their own Round 1. Defaults to `crow`. |

`data/` is gitignored. Tokens and picks must stay out of the repo. Do not commit the secret.

## Reset

This clears every pick and keeps the same links:

```bash
curl -X POST -H "X-Reset-Secret: $ALIGN_RESET_SECRET" http://127.0.0.1:3000/api/admin/reset
```

A missing or wrong secret gets an empty 404.

## Privacy

Every API call is authenticated with the token from the personal link (`Authorization: Bearer`). A missing or unknown token gets an empty 404.

Until all three have finished the rounds that are switched on, a player only receives their own card, their own top five (once a round is over), and whether each person has started or finished. Other people's picks and trait words are not in the response. Saved picks for cards that are switched off stay in the state file and are not scored. After everyone finishes, that same link can load the team results.

Trait tags are never sent to the browser. The client only receives option names, and trait words only as scored results.

## Tests

From `glacier-align/`, with dev dependencies installed (`npm install`):

```bash
npm test
```

The script plays Round 1 for all three links in headless Chrome, including a saved 30-card hand, and checks the left-option gesture after a round change.
