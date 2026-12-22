# Last Card — multiplayer card game (2–15 players)

A room-code card game with UNO-style rules. Plain HTML/JS + Firebase Realtime Database, hosted free on Firebase Hosting: **https://last-card-friends.web.app**

## Files
| File | What it does |
|---|---|
| `index.html`, `style.css` | Page and styling (works on phones) |
| `app.js` | Rooms, lobby, table UI, Firebase sync, practice-vs-bots mode |
| `game.js` | All the rules (no Firebase/DOM) |
| `voice.js` | Voice chat (WebRTC between players + Firebase to connect them) |
| `portal.js` | CrazyGames SDK glue (does nothing on the hub) |
| `firebase-config.js` | Firebase web config (project `last-card-friends`) |
| `database.rules.json` | Realtime Database rules (`uno-rooms`, `uno-quick`, `uno-voice`, `crazygames`) |

## Setup
1. **Firebase** — the game has its own project, `last-card-friends` (it used to share the Bingo project's database).
2. **Rules** — `firebase.cmd deploy --only database` publishes `database.rules.json`. Rules are deployed by hand, never by the workflow.
3. **Hosting** — every push to `main` deploys to Firebase Hosting via `.github/workflows/deploy.yml` (keyless: Workload Identity, no stored secret). The old GitHub Pages copy at https://mpssvenkatesh.github.io/uno-multiplayer/ also uses the new database until it is switched off.
4. **Run locally** — `npm run dev`, then open http://localhost:5173 (opening `index.html` directly won't work because of ES modules).
5. **Rules check** — `npm test` simulates 4,200 bot games (2–15 players, with and without house rules), checks no cards are lost or duplicated, and checks each stacking/doubles rule. `python3 tests/ui3.py` plays rounds in a real browser and `python3 tests/voice_test.py` connects 3 tabs with real WebRTC audio, and `python3 tests/online_test.py` runs the whole online flow (rooms, chat, game, voice, help screens) against an in-browser stand-in for Firebase (all need Playwright).

Practice mode (you + 1–14 bots) works even before Firebase is set up.

## CrazyGames build
`npm run build:crazygames` writes `dist/crazygames/`; upload the files in that folder. It is the same game with these differences:
- Rooms live under `crazygames/` in the same database, so portal and hub players never meet.
- No SquadPlay link, no voice chat, and chat is ready-made phrases only. Names are the CrazyGames username or a guest number, never typed.
- Bots come first on the home screen, and a Quick play lobby has **Play bots instead**.
- The SDK gets gameplay start/stop, the current room and invites; its mute and chat-off settings are respected.
- No ads yet: CrazyGames turns them off in Basic Launch. Add them for Full Launch.

`python3 tests/crazygames_test.py` checks the build in a frame with a stand-in SDK (needs Playwright).

## Interface
- Oval table with every player seated around it. The rim glows in the active color, and an arrow ring spins in the direction of play.
- Cards fly from the deck when dealt or drawn, flip over, and land on a messy discard pile. Your hand is fanned, and the cards you can play lift up and glow.
- Pop-up effects for SKIP / REVERSE / +2 / +4 / color changes, speech bubbles for "Last card!", a wobbling **Catch!** button, a confetti win screen with a scoreboard.
- A glowing pointer orbits the piles toward whoever's turn it is; landing cards send a color ripple across the textured felt; +4s shake the screen.
- On desktop, playable cards tilt in 3D and catch the light as you hover them.
- **Emoji reactions** (😂 🔥 😡 😱 👏 💀) float up from a player's seat for everyone in the room; bots react too in practice mode.
- **Room chat** — 💬 button in the lobby and during games. Messages also pop up as speech bubbles over the sender's seat, with an unread badge when the panel is closed and quick-chat buttons (gg 🤝, rematch?, …). Rooms keep the last ~50 messages; chat is deleted with the room. Bots answer back in practice mode.
- **Voice chat** — tap the green 🎙️ in an online room (lobby or game) to talk; 🎙️/🔇 mute (red banner when muted), 📞 hang up, avatars glow green while someone talks.
  - Audio goes straight between players' browsers (WebRTC); Firebase only introduces them. Each stream is kept light (24 kbps mono Opus with silence suppression), because in a 15-player room each phone sends its voice to 14 others.
  - A few strict networks (some mobile data, school/office Wi-Fi) block direct connections; those players get a ⚠️. Only a relay server would fix that.
  - If voice won't start, a help screen explains the fix (link opened inside WhatsApp/Instagram/Telegram, blocked or busy microphone). A ⚠️ on an avatar means voice couldn't reach that player.
- Built-in sound effects with no audio files (mute button in the top bar). Works on phones and respects "reduce motion".
- Fonts: Lilita One + Nunito from Google Fonts. If they can't load, the game falls back to system fonts.

## How to play
- Host creates a room and shares the 4-letter code or invite link. Up to 15 players join, host presses **Start**.
- **⚡ Quick play** puts strangers together at a table of 4, 5, 10 or 15. It joins the open public room of that size (`uno-quick/<size>` holds its code) or opens a new one, and deals automatically once every seat is taken. A public room stops being offered once its game starts, it is full, or nobody in it is connected (a new room counts as alive for 15 s).
- **Vote to kick** (Quick play rooms only): when a player is offline, anyone can start a vote; every other online player answers Yes/No. All yes removes the player, one no or the player coming back ends the vote. The host has no ✕ in public rooms. Rules live in `quick.js`; `node tests/quick.mjs` checks them.
- Match the top card by **color** or **number/symbol**, or play a Wild. Can't play? Tap the draw pile; if the drawn card fits you may play it, otherwise pass.
- **Skip**, **Reverse** (acts as Skip with 2 players), **+2**, **Wild**, **Wild +4** (next player draws and loses their turn).
- With 2 cards left press **📣 Last card!** If someone hits 1 card without calling, everyone else sees a **Catch!** button — catching them gives them +2. The window closes when the next card is played.
- First to empty their hand wins the round; wins are tallied in the room. Host can **Play again** or go **Back to lobby** so new people can join.

## House rules (host toggles them in the lobby; both on by default)
- **Stack +2 / +4** — a +2 or +4 doesn't hit straight away: the next player can stack a +2 on a +2, or a +4 on a +2 or +4, passing the growing total on. Whoever can't (or won't) stack taps the deck to take the whole pile and loses their turn. A +2 can't go on a +4. A red **+N** badge by the pile shows the running total.
- **Play doubles** — play every card with the same number in one go (e.g. red 7 + blue 7 + green 7). The first must match the pile; the **last one you pick lands on top** and sets the color. Tap a card that has partners → partners glow → tap them → **Play N cards** (tap the first card again as a shortcut).
- Turn both off for classic rules (+2/+4 hit immediately, one card per turn). Practice mode has the same toggles on the home screen.

## Details
- 1 deck (108 cards) for up to 6 players, **2 decks for 7–15** (15 × 7 = 105 cards dealt). Discard pile is reshuffled when the draw pile runs out.
- Every move is a Firebase transaction, so two people tapping at once can't break the game.
- Each browser tab is its own player; refreshing keeps your seat.
- If someone disconnects, their seat dims and the host can remove them (their cards go back into the deck). If the host leaves, host passes to the next player.
- Not included (easy to add later): turn timer, enforcing the "Wild +4 only if you have no matching color" rule, scoring by card points.
- Hands are stored in the database, so a tech-savvy friend could peek via dev tools — fine for casual play.
