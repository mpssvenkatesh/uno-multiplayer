// Pure game rules — no Firebase, no DOM. Every move takes a game state and
// mutates it, returning an error string or null. Used by both online rooms
// (inside a Firebase transaction) and practice mode (locally).

export const COLORS = ['r', 'y', 'g', 'b'];
export const COLOR_NAMES = { r: 'Red', y: 'Yellow', g: 'Green', b: 'Blue' };
export const MAX_PLAYERS = 15;
export const HAND_SIZE = 7;

// Card codes: "r5" red five, "gS" green skip, "bR" blue reverse,
// "yD" yellow draw two, "W" wild, "W4" wild draw four.
export const colorOf = (c) => (c === 'W' || c === 'W4' ? null : c[0]);
export const valueOf = (c) => (c === 'W' || c === 'W4' ? c : c.slice(1));
export const isWild = (c) => c === 'W' || c === 'W4';

export function makeDeck(copies = 1) {
  const deck = [];
  for (let k = 0; k < copies; k++) {
    for (const col of COLORS) {
      deck.push(col + '0');
      for (let n = 1; n <= 9; n++) deck.push(col + n, col + n);
      for (const a of ['S', 'R', 'D']) deck.push(col + a, col + a);
    }
    for (let i = 0; i < 4; i++) deck.push('W', 'W4');
  }
  return deck; // 108 cards per copy
}

export function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Firebase drops empty arrays/objects, so always normalise on read.
export function normalize(g) {
  if (!g) return g;
  g.order = g.order || [];
  g.hands = g.hands || {};
  for (const id of g.order) g.hands[id] = g.hands[id] || [];
  g.draw = g.draw || [];
  g.discard = g.discard || [];
  g.called = g.called || {};
  g.unsafe = g.unsafe || {};
  g.log = g.log || [];
  return g;
}

export function decksFor(n) {
  return n <= 6 ? 1 : 2; // 15 players × 7 cards = 105, so big games need two decks
}

export function newGame(playerIds, names = {}) {
  const n = playerIds.length;
  if (n < 2) throw new Error('Need at least 2 players');
  if (n > MAX_PLAYERS) throw new Error(`Max ${MAX_PLAYERS} players`);
  const draw = shuffle(makeDeck(decksFor(n)));
  const hands = {};
  for (const id of playerIds) hands[id] = draw.splice(0, HAND_SIZE);
  // Flip until the starter is a plain number card.
  let top;
  for (;;) {
    top = draw.shift();
    if (/^[rygb]\d$/.test(top)) break;
    draw.push(top);
  }
  const g = {
    order: [...playerIds],
    names: { ...names },
    hands,
    draw,
    discard: [top],
    color: colorOf(top),
    turn: Math.floor(Math.random() * n),
    dir: 1,
    pending: null, // id of player who just drew a playable card
    called: {}, // id -> true once they've called "last card"
    unsafe: {}, // id -> true if they're on 1 card without calling (catchable)
    winner: null,
    log: [],
    moves: 0,
  };
  addLog(g, `New game with ${n} players${decksFor(n) > 1 ? ' (2 decks)' : ''}.`);
  g.fx = { seq: 1, ev: [{ t: 'start' }] };
  return g;
}

export const top = (g) => g.discard[g.discard.length - 1];
export const current = (g) => g.order[g.turn];
const nameOf = (g, id) => (g.names && g.names[id]) || 'Someone';

// Animation events for the UI: each move replaces g.fx with a new seq number.
export function fx(g, ...ev) {
  g.fx = { seq: ((g.fx && g.fx.seq) || 0) + 1, ev };
}

export function addLog(g, text) {
  g.log = [...(g.log || []), text].slice(-8);
}

export function canPlay(g, card) {
  if (isWild(card)) return true;
  const t = top(g);
  return colorOf(card) === g.color || valueOf(card) === valueOf(t);
}

function step(g, k) {
  const n = g.order.length;
  return (((g.turn + g.dir * k) % n) + n) % n;
}

function drawCards(g, id, k) {
  const got = [];
  for (let i = 0; i < k; i++) {
    if (g.draw.length === 0) {
      // Reshuffle everything under the top card back into the draw pile.
      const t = g.discard.pop();
      g.draw = shuffle(g.discard);
      g.discard = [t];
      if (g.draw.length === 0) break; // truly out of cards
    }
    got.push(g.draw.pop());
  }
  g.hands[id] = [...g.hands[id], ...got];
  if (g.hands[id].length > 1) {
    g.called[id] = false;
    g.unsafe[id] = false;
  }
  return got;
}

export function playCard(g, id, index, chosenColor) {
  normalize(g);
  if (g.winner) return 'Game is over.';
  if (current(g) !== id) return "It's not your turn.";
  const hand = g.hands[id];
  const card = hand[index];
  if (card === undefined) return 'No such card.';
  if (g.pending === id && index !== hand.length - 1) return 'You can only play the card you just drew.';
  if (!canPlay(g, card)) return "That card doesn't match.";
  if (isWild(card) && !COLORS.includes(chosenColor)) return 'Pick a color.';

  hand.splice(index, 1);
  g.discard.push(card);
  g.color = isWild(card) ? chosenColor : colorOf(card);
  g.pending = null;
  g.moves++;

  // Catch window for everyone else closes when someone plays.
  for (const k of Object.keys(g.unsafe)) if (k !== id) g.unsafe[k] = false;
  if (hand.length === 1 && !g.called[id]) g.unsafe[id] = true;

  const who = nameOf(g, id);
  const ev = [{ t: 'play', by: id, card, color: g.color }];
  if (hand.length === 0) {
    g.winner = id;
    addLog(g, `${who} played their last card and wins! 🎉`);
    fx(g, ...ev, { t: 'win', by: id });
    return null;
  }

  const v = valueOf(card);
  const n = g.order.length;
  const colorTxt = isWild(card) ? ` → ${COLOR_NAMES[chosenColor]}` : '';
  if (v === 'S') {
    const victim = g.order[step(g, 1)];
    g.turn = step(g, 2);
    ev.push({ t: 'skip', victim });
    addLog(g, `${who} skipped ${nameOf(g, victim)}.`);
  } else if (v === 'R') {
    g.dir *= -1;
    g.turn = n === 2 ? step(g, 2) : step(g, 1);
    ev.push({ t: 'reverse' });
    addLog(g, `${who} reversed direction.`);
  } else if (v === 'D' || v === 'W4') {
    const k = v === 'D' ? 2 : 4;
    const victim = g.order[step(g, 1)];
    drawCards(g, victim, k);
    g.turn = step(g, 2);
    ev.push({ t: 'plus', n: k, victim }, { t: 'draw', to: victim, n: k });
    addLog(g, `${who} played +${k}${colorTxt}. ${nameOf(g, victim)} draws ${k} and is skipped.`);
  } else {
    g.turn = step(g, 1);
    if (v === 'W') { addLog(g, `${who} played Wild${colorTxt}.`); ev.push({ t: 'wild' }); }
  }
  fx(g, ...ev);
  return null;
}

export function drawOne(g, id) {
  normalize(g);
  if (g.winner) return 'Game is over.';
  if (current(g) !== id) return "It's not your turn.";
  if (g.pending === id) return 'Play the card you drew or pass.';
  const got = drawCards(g, id, 1);
  g.moves++;
  fx(g, { t: 'draw', to: id, n: got.length });
  if (got.length && canPlay(g, got[0])) {
    g.pending = id; // may play it or pass
  } else {
    g.turn = step(g, 1);
    addLog(g, `${nameOf(g, id)} drew a card.`);
  }
  return null;
}

export function pass(g, id) {
  normalize(g);
  if (current(g) !== id || g.pending !== id) return 'You can only pass after drawing.';
  g.pending = null;
  g.turn = step(g, 1);
  g.moves++;
  addLog(g, `${nameOf(g, id)} drew a card and passed.`);
  fx(g, { t: 'pass', by: id });
  return null;
}

export function callLast(g, id) {
  normalize(g);
  const len = (g.hands[id] || []).length;
  if (len > 2) return 'You can only call with 2 or fewer cards.';
  g.called[id] = true;
  g.unsafe[id] = false;
  addLog(g, `${nameOf(g, id)} called LAST CARD!`);
  fx(g, { t: 'call', by: id });
  return null;
}

export function catchPlayer(g, catcher, target) {
  normalize(g);
  if (catcher === target) return "You can't catch yourself.";
  if (!g.unsafe[target] || g.hands[target].length !== 1) return 'Too late!';
  g.unsafe[target] = false;
  drawCards(g, target, 2);
  fx(g, { t: 'catch', by: catcher, target }, { t: 'draw', to: target, n: 2 });
  addLog(g, `${nameOf(g, catcher)} caught ${nameOf(g, target)}! +2 cards.`);
  return null;
}

// Remove a player mid-game (left or kicked). Their cards go back in the deck.
export function removePlayer(g, id) {
  normalize(g);
  const idx = g.order.indexOf(id);
  if (idx < 0) return null;
  g.draw = shuffle([...g.draw, ...(g.hands[id] || [])]);
  delete g.hands[id];
  delete g.called[id];
  delete g.unsafe[id];
  if (g.pending === id) g.pending = null;
  g.order.splice(idx, 1);
  const n = g.order.length;
  addLog(g, `${nameOf(g, id)} left the game.`);
  fx(g, { t: 'leave', id });
  if (n === 0) return null;
  if (idx < g.turn) g.turn--;
  else if (idx === g.turn) g.turn = g.dir === 1 ? idx % n : (idx - 1 + n) % n;
  g.turn = ((g.turn % n) + n) % n;
  if (n === 1 && !g.winner) {
    g.winner = g.order[0];
    addLog(g, `${nameOf(g, g.winner)} is the last one standing and wins!`);
    fx(g, { t: 'win', by: g.winner });
  }
  return null;
}

// Simple bot for practice mode. Returns a move description.
export function botMove(g, id) {
  const hand = g.hands[id];
  const idxs = hand.map((c, i) => i).filter((i) => (g.pending === id ? i === hand.length - 1 : true) && canPlay(g, hand[i]));
  if (idxs.length) {
    // Prefer colored cards, action cards first; keep wilds for later.
    idxs.sort((a, b) => score(hand[b]) - score(hand[a]));
    const i = idxs[0];
    return { type: 'play', index: i, color: isWild(hand[i]) ? favoriteColor(hand, i) : null, callFirst: hand.length === 2 && Math.random() < 0.85 };
  }
  return g.pending === id ? { type: 'pass' } : { type: 'draw' };
}
function score(c) {
  if (c === 'W4') return 0;
  if (c === 'W') return 1;
  return /[SRD]$/.test(c) ? 3 : 2;
}
function favoriteColor(hand, skip) {
  const count = { r: 0, y: 0, g: 0, b: 0 };
  hand.forEach((c, i) => { if (i !== skip && colorOf(c)) count[colorOf(c)]++; });
  return COLORS.reduce((a, b) => (count[b] > count[a] ? b : a), COLORS[Math.floor(Math.random() * 4)]);
}
