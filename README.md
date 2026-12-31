# Krillmas

A Christmas trivia game inspired by Krillion. Each dive asks 7 "Name a …" questions with 25 seconds each. The rarer your answer, the deeper you dive, past a snowy pixel-art village and down to the krill's secret Christmas party. Every answer list is revealed together at the end of the dive.

It comes with 56 questions and more than 14,000 answers about Christmas, Minecraft, Pokémon, Overwatch, Deadlock, Frieren, K-pop, J-music, Singapore, waiting tables and more. You can add your own with a simple CSV file.

Some lists contain strong language, such as the vulgar and offensive words in the Singlish list. If children will play, look through `questions/` first and delete any file you don't want.

## Run it

You need [Node.js](https://nodejs.org) 22.18 or newer. The game is written in TypeScript, but there is nothing to install and no build step: Node runs `.ts` files directly by stripping out the types.

```sh
git clone https://github.com/zh-xu0/krillmas.git
cd krillmas
node server.ts
```

Open http://localhost:8787 and press `Ctrl+C` in the terminal to stop it.

- `node server.ts` starts the web server. It loads the question lists, then serves the game and its API.
- It only listens on `127.0.0.1` (your own machine). See [Put it online](#put-it-online) to let other people play.

## Change the message

New players see a short Christmas message before their first dive. To write your own, edit `public/message.txt`: the first paragraph becomes the heading, and a blank line starts a new paragraph.

## Run the checks

```sh
node --test
```

This tests answer matching, the question files, and the whole game API. It also checks every real answer in `questions/`.

### Type checking

Node only strips the types; it doesn't check them. To check them, install the TypeScript compiler once and run it:

```sh
npm install
npm run typecheck
```

- `npm install` downloads `typescript` and `@types/node` into `node_modules/` (only needed for checking, not for running the game).
- `npm run typecheck` checks the server (`tsconfig.json`) and then the browser code (`public/tsconfig.json`). No output means no errors.

## Add a question

Each question is one CSV file in `questions/`. Copy an existing file, rename it (for example `zelda-items.csv`), and edit it:

```csv
# prompt: Name a Zelda item
# topic: Zelda
# color: #4caf50
tier,answer,also_accept,note,fun_fact
Common,Master Sword,,,
Common,Hookshot,Clawshot,,
Rare,Ocarina of Time,Ocarina,,
Deep Cut,"Lens of Truth",,,
One in a Krillmas,Fishing Rod,,the joke answer,"A fun, surprising fact shown at the end."
```

- **`# prompt:`** (required) is the question shown to the player.
- **`# topic:`** is the small label above the question. It defaults to the file name.
- **`# color:`** is the topic's accent color, as a hex code like `#e8a33d`.
- **`tier`** is one of `Common` (100 m), `Schooler` (300 m), `Rare` (600 m), `Deep Cut` (850 m) or `One in a Krillmas` (1,000 m).
- **`also_accept`** holds other spellings, separated by `|`, for example `NJZ|New Jeans`.
- **`note`** is shown next to the answer in the reveal, such as a hero name.
- **`fun_fact`** goes on the One in a Krillmas row: a short surprising fact shown on its card at the end. The server warns at startup if it's missing.

Matching already ignores capital letters, accents, punctuation, spaces and a leading "The", so "dunste", "Dünste" and "D-U-N-S-T-E" are all the same answer. Use `also_accept` for genuinely different names, such as Korean titles, abbreviations or nicknames.

### "Did you mean …?"

A guess with the same letters as an answer is accepted right away. An alias, or a guess that's close but not exact, is never accepted on its own: the game asks "Did you mean QWER?", and the player presses Enter to take it. That's why typos don't need aliases.

How close counts, by the length of the guess (after the cleanup above):

| Guess length | Typos it can fix | Example |
|---|---|---|
| 1-4 letters | none, exact only | "IVE" |
| 5 | 1 | QSWER → QWER |
| 6-11 | 2 | Orchid → Orchard |
| 12+ | 3 | Paradoxicl Swpa → Paradoxical Swap |

Keyword lists (`# match: keywords`) are a bit stricter: 6-7 letters fix only 1.

A missing, extra, wrong or swapped letter each count as one typo. These rules keep made-up words from landing on answers:
- With 2 or more typos, the first letter must be right.
- A typo never changes a number: "Home Alone 3" is not "Home Alone 2".
- One word of a longer answer works if no other answer has it, but only spelled right: "whale" suggests "Blue Whale", "whalo" doesn't.
- A guess of 6+ letters that sounds the same as an answer or alias gets one extra typo: "picaresk" suggests "Picaresque".

An unfinished answer is suggested too, once it has at least 5 letters and covers half the answer: "Paradoxi" suggests "Paradoxical Swap".

The settings are in `lib/generosity.ts` (and `maxDistance` in `lib/match.ts` for keyword lists). After changing them, run `npm run gameability -- all` to see how often made-up words match. It should stay well under 3%.

If a cell contains a comma, wrap it in double quotes: `"Rule, Ratannia!"`.

**Then restart the server**, because questions are read at startup. If you run it as a service, that's `sudo systemctl restart krillmas`.

If a file has a mistake (an unknown tier, a missing prompt, or the same answer twice), the server skips just that file. It prints the file name and line number in the log, so check the terminal or `journalctl -u krillmas -n 50`. Running `node --test` also catches mistakes.

## Put it online

The server speaks plain HTTP on your own machine only, so put something with HTTPS in front of it, such as a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/), Caddy or nginx, and point it at `http://localhost:8787`.

On Linux with systemd, `krillmas.service` starts the game on boot, restarts it if it crashes, and keeps it in a sandbox. It expects the game in `/opt/krillmas`, a user named `krillmas`, and Node at `/usr/bin/node`:

```sh
sudo git clone https://github.com/zh-xu0/krillmas.git /opt/krillmas
sudo useradd --system --home-dir /opt/krillmas --shell /usr/sbin/nologin krillmas
sudo install -d -o krillmas -g krillmas /opt/krillmas/data
sudo cp /opt/krillmas/krillmas.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now krillmas
systemctl status krillmas
```

- `useradd` makes a user with no login that runs only the game.
- `install -d` makes the `data` folder, the only place the game may write to.
- `daemon-reload` tells systemd to read the new file.
- `enable --now` starts the game now and on every boot. `status` should say `active (running)`.

Rate limits are counted per visitor, using the `CF-Connecting-IP` header that Cloudflare sends. Behind another proxy, make it set that header to the visitor's address itself. Otherwise all visitors share one limit, or a visitor can fake the header to avoid it.

## Scores and the leaderboard

Scores are saved in `data/krillmas.db`, a SQLite file the server creates on first run. Every finished dive is kept; the leaderboard shows each name's best dive.

To reset the leaderboard, stop the server, delete the database, and start it again:

```sh
sudo systemctl stop krillmas
rm data/krillmas.db*
sudo systemctl start krillmas
```

## Settings (environment variables)

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8787` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to listen on |
| `QUESTIONS_DIR` | `questions` | Folder of question CSVs |
| `DB_PATH` | `data/krillmas.db` | Leaderboard database file |
| `TIME_LIMIT_MS` | `25000` | Time per question, in milliseconds |
| `GRACE_MS` | `3000` | Extra time allowed for slow connections |

## How it works

- `server.ts` is the web server and game API.
- `lib/questions.ts` reads and checks the CSV files.
- `lib/match.ts` turns typed guesses into answers: exact matches, or "Did you mean" suggestions.
- `lib/db.ts` stores the leaderboard.
- `public/` is the game page itself (HTML, CSS, TypeScript). The browser asks for `app.js`; the server answers with `app.ts` with its types stripped.

Answers are checked on the server, not in the browser, so nobody can find them by reading the page's code. The full answer lists are only sent once every question in the dive is over (answered, skipped or out of time).

## Credits

- The idea comes from Krillion. Krillmas is a fan-made game and is not connected to it.
- Fonts: [Silkscreen](https://github.com/googlefonts/silkscreen) and VT323, both under the SIL Open Font License. Their licence files are in `public/assets/fonts/`.
- The games, shows, artists and brands in the questions belong to their owners, who are not connected to this project.

## Licence

Copyright (C) 2026 Zachary Xu. Krillmas is free software under the [GNU General Public License](LICENSE), version 3 or any later version. You may use, share and change it under that licence, and it comes with no warranty. The fonts keep their own licence.
