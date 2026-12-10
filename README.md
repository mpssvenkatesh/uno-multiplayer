# Last Card — multiplayer card game (2–15 players)

A room-code card game with UNO-style rules. Plain HTML/JS + Firebase Realtime Database, deploys to Vercel as a static site (same setup as bingo-friends).

## Files
| File | What it does |
|---|---|
| `index.html`, `style.css` | Page and styling (works on phones) |
| `app.js` | Rooms, lobby, table UI, Firebase sync, practice-vs-bots mode |
| `game.js` | All the rules (no Firebase/DOM) |
| `voice.js` | Phone-to-phone voice (fallback) |
| `sfuvoice.js` | Voice through Cloudflare's voice server |
| `api/sfu.js` | Vercel function that talks to Cloudflare with the secret key |
| `firebase-config.js` | **Paste your Firebase config here** |
| `database.rules.json` | Realtime Database rules (`uno-rooms`, `uno-voice`, plus bingo's `rooms`) |

## Setup
1. **Firebase** — reuse your bingo project or make a new one. Make sure *Realtime Database* is enabled.
   Copy the web app config (Project settings → Your apps → Config) into `firebase-config.js`, including `databaseURL`.
2. **Rules** — Realtime Database → Rules. If the project already has bingo rules, *add* the `"uno-rooms"` block next to them instead of replacing everything.
3. **Deploy** — in Vercel: *Add New → Project → Import* `uno-multiplayer` (Framework preset: *Other*, no build command, output directory left blank). Every push to `main` redeploys.
4. **Run locally** — `npm run dev`, then open http://localhost:5173 (opening `index.html` directly won't work because of ES modules).
5. **Rules check** — `npm test` simulates 4,200 bot games (2–15 players, with and without house rules), checks no cards are lost or duplicated, and checks each stacking/doubles rule. `python3 tests/ui3.py` plays rounds in a real browser and `python3 tests/voice_test.py` connects 3 tabs with real WebRTC audio, and `python3 tests/online_test.py` runs the whole online flow (rooms, chat, game, voice, help screens) against an in-browser stand-in for Firebase (all need Playwright). `python3 tests/sfu_test.py` runs 3 players through a fake Cloudflare voice server (`TONE=1` isolates the client), and `node tests/sfu_api.mjs` checks the Vercel function.

Practice mode (you + 1–14 bots) works even before Firebase is set up.

## Interface
- Oval table with every player seated around it. The rim glows in the active color, and an arrow ring spins in the direction of play.
- Cards fly from the deck when dealt or drawn, flip over, and land on a messy discard pile. Your hand is fanned, and the cards you can play lift up and glow.
- Pop-up effects for SKIP / REVERSE / +2 / +4 / color changes, speech bubbles for "Last card!", a wobbling **Catch!** button, a confetti win screen with a scoreboard.
- A glowing pointer orbits the piles toward whoever's turn it is; landing cards send a color ripple across the textured felt; +4s shake the screen.
- On desktop, playable cards tilt in 3D and catch the light as you hover them.
- **Emoji reactions** (😂 🔥 😡 😱 👏 💀) float up from a player's seat for everyone in the room; bots react too in practice mode.
- **Room chat** — 💬 button in the lobby and during games. Messages also pop up as speech bubbles over the sender's seat, with an unread badge when the panel is closed and quick-chat buttons (gg 🤝, rematch?, …). Rooms keep the last ~50 messages; chat is deleted with the room. Bots answer back in practice mode.
- **Voice chat** — tap the green 🎙️ in an online room (lobby or game) to talk; 🎙️/🔇 mute (red banner when muted), 📞 hang up, avatars glow green while someone talks.
  - **Cloudflare voice server (when configured):** each player sends their voice once to Cloudflare's Realtime SFU, which forwards it to everyone — works on mobile networks that block phone-to-phone calls, and stays light on phones in a 15-player game. Free up to 1,000 GB/month. Needs `CF_SFU_APP_ID` and `CF_SFU_APP_SECRET` in Vercel → Settings → Environment Variables (optional `CF_TURN_KEY_ID` / `CF_TURN_KEY_TOKEN` for a TURN fallback). The secret stays on Vercel (`api/sfu.js`); the browser never sees it.
  - **Without those settings** it falls back to direct phone-to-phone voice (fine on most home Wi-Fi, often blocked on mobile data).
  - If voice won't start, a help screen explains the fix (link opened inside WhatsApp/Instagram/Telegram, blocked or busy microphone). A ⚠️ on an avatar means voice couldn't reach that player.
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
