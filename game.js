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
export const isNumber = (c) => /^[rygb]\d$/.test(c);
export const DEFAULT_RULES = { stack: true, multi: true };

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
  g.stack = g.stack || 0;
  g.rules = g.rules || { stack: false, multi: false };
  return g;
}

export function decksFor(n) {
  return n <= 6 ? 1 : 2; // 15 players × 7 cards = 105, so big games need two decks
}

// rules: { stack: +2/+4 stacking, multi: play same-number cards together }
export function newGame(playerIds, names = {}, rules = DEFAULT_RULES) {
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
    stack: 0, // cards the current player must take unless they stack another +2/+4
    rules: { stack: rules.stack !== false, multi: rules.multi !== false },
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
  const t = top(g);
  if (g.stack > 0) {
    // Facing a stack: +4 always stacks, +2 only on a +2.
    if (card === 'W4') return true;
    return valueOf(card) === 'D' && valueOf(t) === 'D';
  }
  if (isWild(card)) return true;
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
  return playCards(g, id, [index], chosenColor);
}

// Can `card` join a multi-card play that starts with `first`?
export function canCombine(g, first, card) {
  return !!(g.rules && g.rules.multi) && isNumber(first) && isNumber(card) && valueOf(first) === valueOf(card);
}

// Play one card, or several cards with the same number (the first must match;
// the last one ends up on top and sets the color).
export function playCards(g, id, indices, chosenColor) {
  normalize(g);
  if (g.winner) return 'Game is over.';
  if (current(g) !== id) return "It's not your turn.";
  const hand = g.hands[id];
  if (!Array.isArray(indices) || indices.length === 0) return 'Pick a card.';
  if (new Set(indices).size !== indices.length) return 'Same card picked twice.';
  const cards = indices.map((i) => hand[i]);
  if (cards.some((c) => c === undefined)) return 'No such card.';
  const first = cards[0];
  if (cards.length > 1) {
    if (!g.rules.multi) return 'Playing several cards at once is turned off.';
    if (g.pending === id) return 'You can only play the card you just drew.';
    if (!cards.every((c) => canCombine(g, first, c))) return 'Only cards with the same number can be played together.';
  }
  if (g.pending === id && indices[0] !== hand.length - 1) return 'You can only play the card you just drew.';
  if (!canPlay(g, first)) return g.stack > 0 ? `Stack a +2/+4 or take ${g.stack} cards.` : "That card doesn't match.";
  const card = cards[cards.length - 1];
  if (isWild(card) && !COLORS.includes(chosenColor)) return 'Pick a color.';

  [...indices].sort((a, b) => b - a).forEach((i) => hand.splice(i, 1));
  g.discard.push(...cards);
  g.color = isWild(card) ? chosenColor : colorOf(card);
  g.pending = null;
  g.moves++;

  // Catch window for everyone else closes when someone plays.
  for (const k of Object.keys(g.unsafe)) if (k !== id) g.unsafe[k] = false;
  if (hand.length === 1 && !g.called[id]) g.unsafe[id] = true;

  const who = nameOf(g, id);
  const ev = [{ t: 'play', by: id, card, cards, color: g.color }];
  if (cards.length > 1) {
    ev.push({ t: 'multi', n: cards.length, value: valueOf(card) });
    addLog(g, `${who} played ${cards.length} × ${valueOf(card)}s!`);
  }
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
    if (g.rules.stack) {
      // Pass the growing stack on; the next player adds to it or takes it all.
      g.stack += k;
      g.turn = step(g, 1);
      const next = g.order[g.turn];
      ev.push({ t: 'stack', n: k, total: g.stack, next });
      addLog(g, `${who} played +${k}${colorTxt}. ${nameOf(g, next)} must stack or take ${g.stack}.`);
    } else {
      const victim = g.order[step(g, 1)];
      drawCards(g, victim, k);
      g.turn = step(g, 2);
      ev.push({ t: 'plus', n: k, victim }, { t: 'draw', to: victim, n: k });
      addLog(g, `${who} played +${k}${colorTxt}. ${nameOf(g, victim)} draws ${k} and is skipped.`);
    }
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
  if (g.stack > 0) {
    // Couldn't (or didn't) stack: take the whole pile and lose the turn.
    const k = g.stack;
    g.stack = 0;
    const got = drawCards(g, id, k);
    g.moves++;
    g.turn = step(g, 1);
    fx(g, { t: 'plus', n: k, victim: id, took: true }, { t: 'draw', to: id, n: got.length });
    addLog(g, `${nameOf(g, id)} took +${k}.`);
    return null;
  }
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
    const indices = [i];
    if (g.rules && g.rules.multi && g.pending !== id) {
      hand.forEach((c, j) => { if (j !== i && canCombine(g, hand[i], c)) indices.push(j); });
    }
    return {
      type: 'play', index: i, indices,
      color: isWild(hand[i]) ? favoriteColor(hand, i) : null,
      callFirst: hand.length === 2 && indices.length === 1 && Math.random() < 0.85,
    };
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
