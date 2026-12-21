// Quick play rules (no Firebase, no DOM) so they can be tested in Node.
export const QUICK_SIZES = [4, 5, 10, 15];

// Seats in a room: the chosen table size for Quick play rooms, else the game maximum.
export const roomCap = (r, max) => r?.size || max;

// A public room is offered while it waits in the lobby, has a free seat and someone is still connected
// (a brand-new room counts as alive for 15 s, before its creator's presence lands).
export const openForQuick = (r, max, now = Date.now()) =>
  !!r?.public && r.status === 'lobby' && Object.keys(r.players || {}).length < roomCap(r, max) &&
  (Object.keys(r.presence || {}).length > 0 || now - (r.created || 0) < 15000);

// Kick votes live in r.kick = { target, by, yes: { id: true } }; `online` is the Set of connected ids.
export function startKick(r, me, target, online) {
  if (!r.public) return 'Votes are only for Quick play rooms.';
  if (r.kick) return 'A vote is already running.';
  if (!r.players[target] || target === me) return 'Pick another player.';
  if (online.has(target)) return `${r.players[target].name} is back online.`;
  r.kick = { target, by: me, yes: { [me]: true } };
  return null;
}

export function voteKick(r, me, yes) {
  if (!r.kick) return 'That vote has ended.';
  if (me === r.kick.target) return "You can't vote on yourself.";
  if (yes) r.kick.yes[me] = true;
  else delete r.kick; // one "no" ends the vote
  return null;
}

// Ends the vote when it is decided: returns the id to remove if every online player (except the target) said yes.
// Cancels it if the target came back or already left.
export function settleKick(r, online) {
  const k = r.kick;
  if (!k) return null;
  if (!r.players[k.target] || online.has(k.target)) { delete r.kick; return null; }
  const voters = Object.keys(r.players).filter((id) => id !== k.target && online.has(id));
  if (voters.length && voters.every((id) => k.yes?.[id])) { delete r.kick; return k.target; }
  return null;
}
