import * as G from '../game.js';
const assert = (c, m) => { if (!c) throw new Error(m); };

function total(g) {
  return g.draw.length + g.discard.length + Object.values(g.hands).reduce((s, h) => s + h.length, 0);
}

let games = 0, moves = 0, stuck = 0;
let stacked = 0, multis = 0, bigStack = 0;
for (const rules of [{ stack: true, multi: true }, { stack: false, multi: false }])
for (let n = 2; n <= 15; n++) {
  for (let t = 0; t < 150; t++) {
    const ids = Array.from({ length: n }, (_, i) => 'p' + i);
    let g = G.newGame(ids, Object.fromEntries(ids.map((i) => [i, i])), rules);
    let expected = 108 * G.decksFor(n);
    assert(total(g) === expected, 'card count at start');
    let guard = 0;
    while (!g.winner && guard++ < 5000) {
      // occasionally round-trip through JSON with empty arrays removed (Firebase-like)
      if (guard % 7 === 0) g = G.normalize(JSON.parse(JSON.stringify(g, (k, v) => (Array.isArray(v) && v.length === 0 ? undefined : v))));
      const id = G.current(g);
      // random catch attempts
      for (const o of g.order) if (g.unsafe[o] && Math.random() < 0.5) G.catchPlayer(g, id === o ? g.order.find((x) => x !== o) : id, o);
      const m = G.botMove(g, id);
      if (m.callFirst) assert(G.callLast(g, id) === null, 'call');
      const err = m.type === 'play' ? G.playCards(g, id, m.indices, m.color) : m.type === 'draw' ? G.drawOne(g, id) : G.pass(g, id);
      assert(err === null, `move error: ${err} (${m.type})`);
      assert(total(g) === expected, 'card conservation');
      if (g.fx.ev.some((e) => e.t === 'stack' && e.total > e.n)) stacked++;
      if (g.fx.ev.some((e) => e.t === 'multi')) multis++;
      bigStack = Math.max(bigStack, g.stack);
      if (!rules.stack) assert(g.stack === 0, 'no stack when rule off');
      assert(g.turn >= 0 && g.turn < g.order.length, 'turn range');
      // random player leaves
      if (n > 3 && Math.random() < 0.002 && g.order.length > 2) {
        G.removePlayer(g, g.order[Math.floor(Math.random() * g.order.length)]);
        assert(total(g) === expected, 'conservation after leave');
      }
      moves++;
    }
    if (!g.winner) stuck++;
    games++;
  }
}
// illegal move checks
const g = G.newGame(['a', 'b', 'c']);
const notTurn = g.order.find((x) => x !== G.current(g));
assert(G.playCard(g, notTurn, 0) !== null, 'should reject out of turn');
assert(G.pass(g, G.current(g)) !== null, 'should reject pass without draw');
// --- targeted rule checks ---
function rig(hands, topCard, rules = G.DEFAULT_RULES) {
  const ids = Object.keys(hands);
  const g = G.newGame(ids, Object.fromEntries(ids.map((i) => [i, i])), rules);
  // return dealt cards to the deck, then give the rigged hands
  for (const id of ids) g.draw.push(...g.hands[id]);
  g.draw.push(...g.discard);
  for (const id of ids) { g.hands[id] = [...hands[id]]; for (const c of hands[id]) g.draw.splice(g.draw.indexOf(c), 1); }
  g.draw.splice(g.draw.indexOf(topCard), 1);
  g.discard = [topCard]; g.color = G.colorOf(topCard); g.turn = 0; g.dir = 1;
  return g;
}
let g2 = rig({ a: ['rD', 'g1'], b: ['bD', 'y2'], c: ['W4', 'r3'], d: ['g5', 'g6'] }, 'r7');
assert(G.playCard(g2, 'a', 0) === null && g2.stack === 2 && G.current(g2) === 'b', '+2 starts a stack and passes turn');
assert(G.playCard(g2, 'b', 1) !== null, 'cannot play a normal card on a stack');
assert(G.playCard(g2, 'b', 0) === null && g2.stack === 4, '+2 on +2 stacks to 4');
assert(G.playCard(g2, 'c', 0, 'g') === null && g2.stack === 8, '+4 on +2 stacks to 8');
assert(G.drawOne(g2, 'd') === null && g2.hands.d.length === 10 && g2.stack === 0 && G.current(g2) === 'a', 'taking the stack draws 8 and loses the turn');
let g3 = rig({ a: ['bD', 'g1'], b: ['W4', 'rD'], c: ['g2', 'g3'] }, 'b7');
G.playCard(g3, 'a', 0); G.playCard(g3, 'b', 0, 'r');
assert(g3.stack === 6 && G.playCard(g3, 'c', 0) !== null, '+2 cannot go on a +4');
let g4 = rig({ a: ['r5', 'b5', 'g5', 'y9'], b: ['r1', 'g2'] }, 'r2');
assert(G.playCards(g4, 'a', [0, 1, 3]) !== null, 'mixed numbers rejected');
assert(G.playCards(g4, 'a', [1, 0]) !== null, 'first card must match');
assert(G.playCards(g4, 'a', [0, 2, 1]) === null && g4.hands.a.join() === 'y9' && g4.color === 'b' && G.top(g4) === 'b5', 'triple 5s, last sets color');
let g5 = rig({ a: ['r5', 'b5', 'y9'], b: ['r1'] }, 'r2', { stack: false, multi: false });
assert(G.playCards(g5, 'a', [0, 1]) !== null, 'multi off rejects doubles');
assert(G.playCard(g5, 'a', 0) === null, 'single still fine');
let g6 = rig({ a: ['rD', 'g1'], b: ['bD', 'y2'], c: ['g5'] }, 'r7', { stack: false, multi: false });
G.playCard(g6, 'a', 0);
assert(g6.hands.b.length === 4 && G.current(g6) === 'c' && g6.stack === 0, 'classic +2 when stacking off');
console.log({ games, moves, stuck, stackedTurns: stacked, multiPlays: multis, biggestStack: bigStack });
