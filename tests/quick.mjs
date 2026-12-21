// Checks the Quick play rules in quick.js: table sizes, open rooms and kick votes.
import assert from 'node:assert/strict';
import { openForQuick, roomCap, startKick, voteKick, settleKick } from '../quick.js';

const room = (n, extra = {}) => ({
  public: true, status: 'lobby', size: 4, created: 0,
  players: Object.fromEntries(Array.from({ length: n }, (_, i) => ['p' + i, { name: 'P' + i, joined: i }])),
  presence: Object.fromEntries(Array.from({ length: n }, (_, i) => ['p' + i, true])),
  ...extra,
});
const on = (...ids) => new Set(ids);

// Table size
assert.equal(roomCap(room(1), 15), 4);
assert.equal(roomCap({}, 15), 15);
assert.equal(openForQuick(room(3), 15, 1e9), true, '3 of 4 seats: still open');
assert.equal(openForQuick(room(4), 15, 1e9), false, '4 of 4: full');
assert.equal(openForQuick(room(2, { status: 'playing' }), 15, 1e9), false, 'game started');
assert.equal(openForQuick(room(2, { public: false }), 15, 1e9), false, 'private room');
assert.equal(openForQuick(room(2, { presence: {} }), 15, 1e9), false, 'nobody connected');
assert.equal(openForQuick(room(1, { presence: {}, created: 1e9 - 5000 }), 15, 1e9), true, 'brand-new room counts as alive');

// Kick vote passes only when every online player except the target says yes
let r = room(4);
assert.equal(startKick(r, 'p0', 'p3', on('p0', 'p1', 'p2', 'p3')), 'P3 is back online.', 'cannot kick an online player');
assert.equal(startKick(r, 'p0', 'p0', on('p0')), 'Pick another player.');
assert.equal(startKick(r, 'p0', 'p3', on('p0', 'p1', 'p2')), null);
assert.equal(startKick(r, 'p1', 'p3', on('p0', 'p1', 'p2')), 'A vote is already running.');
assert.equal(settleKick(r, on('p0', 'p1', 'p2')), null, 'starter alone is not enough');
voteKick(r, 'p1', true);
assert.equal(settleKick(r, on('p0', 'p1', 'p2')), null, 'p2 has not voted');
voteKick(r, 'p2', true);
assert.equal(settleKick(r, on('p0', 'p1', 'p2')), 'p3', 'all yes: kick');
assert.equal(r.kick, undefined, 'vote cleared');

// One "no" ends it
r = room(4);
startKick(r, 'p0', 'p3', on('p0', 'p1', 'p2'));
voteKick(r, 'p1', false);
assert.equal(r.kick, undefined);

// Target comes back: vote cancelled
r = room(4);
startKick(r, 'p0', 'p3', on('p0', 'p1', 'p2'));
assert.equal(settleKick(r, on('p0', 'p1', 'p2', 'p3')), null);
assert.equal(r.kick, undefined);

// A voter who drops offline no longer blocks the vote
r = room(4);
startKick(r, 'p0', 'p3', on('p0', 'p1', 'p2'));
voteKick(r, 'p1', true);
assert.equal(settleKick(r, on('p0', 'p1')), 'p3');

// Private rooms: host kicks directly, no votes
assert.equal(startKick(room(3, { public: false }), 'p0', 'p2', on('p0')), 'Votes are only for Quick play rooms.');

console.log('quick play rules: all checks passed');
