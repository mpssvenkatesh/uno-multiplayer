# Last Card — multiplayer card game (2–15 players)

A room-code card game with UNO-style rules. Plain HTML/JS + Firebase Realtime Database, deploys to Vercel as a static site (same setup as bingo-friends).

## Files
| File | What it does |
|---|---|
| `index.html`, `style.css` | Page and styling (works on phones) |
| `app.js` | Rooms, lobby, table UI, Firebase sync, practice-vs-bots mode |
| `game.js` | All the rules (no Firebase/DOM) |
| `voice.js` | Voice chat (WebRTC mesh + Firebase signaling) |
| `ptt.js` | Walkie-talkie clips (8 kHz μ-law, decoded in the browser) |
| `firebase-config.js` | **Paste your Firebase config here** |
| `database.rules.json` | Realtime Database rules (`uno-rooms`, `uno-voice`, plus bingo's `rooms`) |

## Setup
1. **Firebase** — reuse your bingo project or make a new one. Make sure *Realtime Database* is enabled.
   Copy the web app config (Project settings → Your apps → Config) into `firebase-config.js`, including `databaseURL`.
2. **Rules** — Realtime Database → Rules. If the project already has bingo rules, *add* the `"uno-rooms"` block next to them instead of replacing everything.
3. **Deploy** — in Vercel: *Add New → Project → Import* `uno-multiplayer` (Framework preset: *Other*, no build command, output directory left blank). Every push to `main` redeploys.
4. **Run locally** — `npm run dev`, then open http://localhost:5173 (opening `index.html` directly won't work because of ES modules).
5. **Rules check** — `npm test` simulates 4,200 bot games (2–15 players, with and without house rules), checks no cards are lost or duplicated, and checks each stacking/doubles rule. `python3 tests/ui3.py` plays rounds in a real browser and `python3 tests/voice_test.py` connects 3 tabs with real WebRTC audio, and `python3 tests/online_test.py` runs the whole online flow (rooms, chat, game, voice, help screens) against an in-browser stand-in for Firebase (all need Playwright).

Practice mode (you + 1–14 bots) works even before Firebase is set up.

## Interface
- Oval table with every player seated around it. The rim glows in the active color, and an arrow ring spins in the direction of play.
- Cards fly from the deck when dealt or drawn, flip over, and land on a messy discard pile. Your hand is fanned, and the cards you can play lift up and glow.
- Pop-up effects for SKIP / REVERSE / +2 / +4 / color changes, speech bubbles for "Last card!", a wobbling **Catch!** button, a confetti win screen with a scoreboard.
- A glowing pointer orbits the piles toward whoever's turn it is; landing cards send a color ripple across the textured felt; +4s shake the screen.
- On desktop, playable cards tilt in 3D and catch the light as you hover them.
- **Emoji reactions** (😂 🔥 😡 😱 👏 💀) float up from a player's seat for everyone in the room; bots react too in practice mode.
- **Room chat** — 💬 button in the lobby and during games. Messages also pop up as speech bubbles over the sender's seat, with an unread badge when the panel is closed and quick-chat buttons (gg 🤝, rematch?, …). Rooms keep the last ~50 messages; chat is deleted with the room. Bots answer back in practice mode.
- **Walkie-talkie** — hold the orange 🎤 (bottom-left in the lobby, next to 😄 at the table), talk up to 8 s, let go: everyone in the room hears the clip a second later and your avatar glows while it plays. Slide away to cancel. Clips go through Firebase like chat (~10 KB per second of speech, deleted after a minute), so they work on **every** network, including mobile data where live voice can't connect. In practice mode it plays your clip back so you can hear yourself.
- **Voice chat** — tap the green 🎙️ in an online room (lobby or game) to talk. Your browser asks for the microphone once. Then you get 🎙️/🔇 mute and 📞 hang-up; the number on the mic shows who's in voice, and avatars glow green while someone is talking. Audio goes straight between players (WebRTC), only Firebase is used to connect them — no extra service or cost.
  - Works best with **up to ~8 talkers** (everyone connects to everyone; 15 is possible on good Wi-Fi). Headphones avoid echo.
  - **If voice won't start**, the game shows a help screen with the fix: links opened inside WhatsApp/Instagram/Telegram (open in Chrome/Safari instead), a blocked microphone (step-by-step for Android, iPhone, laptop), or a mic busy with a call.
  - A player voice can't reach gets a ⚠️ on their avatar (⏳ while connecting); connections are retried automatically before giving up.
  - A few strict networks (some mobile carriers, school/office Wi-Fi) block direct connections. Fixing that needs a TURN relay server (e.g. a free Cloudflare/Metered account) — not set up yet.
- Built-in sound effects with no audio files (mute button in the top bar). Works on phones and respects "reduce motion".
- Fonts: Lilita One + Nunito from Google Fonts. If they can't load, the game falls back to system fonts.

## How to play
- Host creates a room and shares the 4-letter code or invite link. Up to 15 players join, host presses **Start**.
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
