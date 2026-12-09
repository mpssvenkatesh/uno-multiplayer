import * as G from '../game.js';
const assert = (c, m) => { if (!c) throw new Error(m); };

function total(g) {
  return g.draw.length + g.discard.length + Object.values(g.hands).reduce((s, h) => s + h.length, 0);
}

let games = 0, moves = 0, stuck = 0;
for (let n = 2; n <= 15; n++) {
  for (let t = 0; t < 300; t++) {
    const ids = Array.from({ length: n }, (_, i) => 'p' + i);
    let g = G.newGame(ids, Object.fromEntries(ids.map((i) => [i, i])));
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
      const err = m.type === 'play' ? G.playCard(g, id, m.index, m.color) : m.type === 'draw' ? G.drawOne(g, id) : G.pass(g, id);
      assert(err === null, `move error: ${err} (${m.type})`);
      assert(total(g) === expected, 'card conservation');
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
console.log({ games, moves, stuck });
