const SAFE = [0, 8, 13, 21, 26, 34, 39, 47];
const track = (seat, s) => (seat * 13 + s) % 52;

function newGame(seats) {
  const tokens = [0, 1, 2, 3].map(() => [-1, -1, -1, -1]);
  return { seats, tokens, turn: seats[0], roll: null, moves: [], sixes: 0, done: [], over: false };
}
function target(g, i, roll) {
  const s = g.tokens[g.turn][i];
  if (s < 0) return roll === 6 ? 0 : null;
  return s + roll <= 56 ? s + roll : null;
}
function next(g) {
  Object.assign(g, { roll: null, moves: [], sixes: 0 });
  do g.turn = (g.turn + 1) % 4; while (!g.seats.includes(g.turn) || g.done.includes(g.turn));
}
// dice is supplied by the server, never by a client
function roll(g, dice) {
  if (g.over || g.roll !== null) return false;
  g.last = dice;
  g.sixes = dice === 6 ? g.sixes + 1 : 0;
  if (g.sixes === 3) { next(g); return true; }
  g.roll = dice;
  g.moves = [0, 1, 2, 3].filter(i => target(g, i, dice) !== null);
  if (!g.moves.length) { if (dice === 6) g.roll = null; else next(g); }
  return true;
}
function captures(g, s) {
  if (s > 50 || SAFE.includes(track(g.turn, s))) return [];
  const at = track(g.turn, s), hit = [];
  for (const q of g.seats) if (q !== g.turn)
    g.tokens[q].forEach((v, j) => { if (v >= 0 && v <= 50 && track(q, v) === at) hit.push([q, j]); });
  return hit;
}
function move(g, i) {
  if (g.over || !g.moves.includes(i)) return false;
  const t = target(g, i, g.roll), hit = captures(g, t), again = g.roll === 6 || hit.length > 0 || t === 56;
  g.tokens[g.turn][i] = t;
  hit.forEach(([q, j]) => (g.tokens[q][j] = -1));
  g.roll = null; g.moves = [];
  if (g.tokens[g.turn].every(v => v === 56)) {
    g.done.push(g.turn);
    const left = g.seats.filter(p => !g.done.includes(p));
    if (left.length < 2) { g.done.push(...left); g.over = true; } else next(g);
  } else if (!again) next(g);
  return true;
}
module.exports = { newGame, roll, move, SAFE };
