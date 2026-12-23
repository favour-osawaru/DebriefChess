// Finds what a player keeps getting wrong across many analysed games. Pure logic, no page access.
// Every sentence is built from counts of the player's own moves, and a pattern needs several examples to appear.
import { uciOf, playLine, matFor, gradeMove, sanOf, effect, other } from './core.js';

const SERIOUS = ['mistake', 'blunder'];

/* ------------------------------------------------- one game, boiled down */

// What is left on the board, once pawns and kings are set aside.
export function endgameType(fen) {
  const side = { w: '', b: '' };
  for (const ch of fen.split(' ')[0]) if (/[nbrq]/i.test(ch)) side[ch === ch.toLowerCase() ? 'b' : 'w'] += ch.toLowerCase();
  const all = side.w + side.b;
  if (!all) return 'pawn';
  if (/^r+$/.test(all) && side.w && side.b) return 'rook';
  if (/^q+$/.test(all) && side.w && side.b) return 'queen';
  if (/^[nb]+$/.test(all) && all.length <= 4) return 'minor piece';
  return null;
}
export function phaseOf(fen, moveNo) {
  const val = { n: 3, b: 3, r: 5, q: 9 }, left = { w: 0, b: 0 };
  for (const ch of fen.split(' ')[0]) if (/[nbrq]/i.test(ch)) left[ch === ch.toLowerCase() ? 'b' : 'w'] += val[ch.toLowerCase()];
  if (left.w <= 13 && left.b <= 13) return 'endgame';
  return moveNo <= 10 ? 'opening' : 'middlegame';
}

export function openingOf(headers) {
  let name = headers.Opening && headers.Opening !== '?' ? headers.Opening.split(/[:,]/)[0] : '';
  if (!name && headers.ECOUrl) {
    const words = decodeURIComponent(headers.ECOUrl.split('/').pop()).split(/-(?=\d)|\.\.\./)[0].split('-');
    const end = words.findIndex((w) => /^(Defense|Opening|Game|Gambit|Attack|System)$/.test(w));
    name = (end > 0 ? words.slice(0, end + 1) : words.slice(0, 3)).join(' ');
  }
  return name.trim();
}

function clocks(comments, headers) {
  const base = /^(\d+)(?:\+\d+)?$/.exec(headers.TimeControl || '');
  if (!base) return null; // correspondence, or no time control given
  const at = new Map();
  for (const { fen, comment } of comments || []) {
    const m = /\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/.exec(comment);
    if (m) at.set(fen, +m[1] * 3600 + +m[2] * 60 + +m[3]);
  }
  return at.size ? { at, low: Math.max(10, +base[1] * 0.1) } : null;
}

const slim = (p) => ({ best: p.best, pv: (p.pv || []).slice(0, 10), winW: Math.round(p.winW * 10) / 10, ...(p.cp != null && { cp: p.cp }), ...(p.mate != null && { mate: p.mate }), ...(p.over && { over: p.over }) });

export const kindOf = (e) => (e.fork && !['allowsMate', 'missedMate'].includes(e.why) ? 'fork' : e.why);

// meta: { id, date, speed, side, opp }. pos: one engine result per position, from White's side.
export function buildRecord(meta, { moves, headers, comments }, pos) {
  const me = meta.side, clk = clocks(comments, headers);
  const rec = {
    ...meta, res: resultFor(headers.Result, me), open: openingOf(headers),
    pgn: slimPgn(headers, moves), n: 0, acc: 0, peak: 0, w10: null, ends: {}, errs: [],
    x: { castled: 0, uncastled: 0, low: 0, timed: 0, opening: 0, middlegame: 0, endgame: 0 },
  };
  let castled = false, run = null;
  moves.forEach((m, j) => {
    const i = j + 1, A = pos[i], P = pos[j];
    const winA = me === 'w' ? A.winW : 100 - A.winW;
    const type = endgameType(m.after);
    run = type ? (run && run.type === type ? { ...run, len: run.len + 1 } : { type, len: 1, win: winA }) : null;
    if (run && run.len === 6 && !(type in rec.ends)) rec.ends[type] = Math.round(run.win); // six half-moves in, so a trade in progress doesn't count
    if (m.color !== me) return;
    const moveNo = +m.before.split(' ')[5], ph = phaseOf(m.before, moveNo);
    const left = clk && j >= 2 ? clk.at.get(moves[j - 2].after) : undefined;
    const low = left === undefined ? null : left <= clk.low;
    rec.n++; rec.x[ph]++; rec.x[castled ? 'castled' : 'uncastled']++;
    if (low !== null) { rec.x.timed++; if (low) rec.x.low++; }
    const g = gradeMove(P, A, m, i);
    rec.acc += g.acc;
    if (j < moves.length - 1 || !A.over) rec.peak = Math.max(rec.peak, winA);
    if (moveNo === 10) rec.w10 = Math.round(winA);
    if (SERIOUS.includes(g.k) && P.best) {
      const before = matFor(m.before, me);
      const reply = A.pv && A.pv[0] ? sanOf(m.after, A.pv[0]) : '';
      rec.errs.push({
        ply: i, no: moveNo, k: g.k, why: g.reason, drop: Math.round(g.drop * 10) / 10, wb: Math.round(g.wb), wa: Math.round(g.wa),
        loss: before - playLine(m.before, [uciOf(m), ...(A.pv || [])], me).mat,
        fork: !!reply && /forking|hitting/.test(effect(m.after, reply, other(me))),
        fen: m.before, uci: uciOf(m), san: m.san, prev: j ? uciOf(moves[j - 1]) : null, ph, cas: castled, low,
        P: slim(P), R: slim(P.afterBest || P), A: slim(A),
      });
    }
    if (/[kq]/.test(m.flags)) castled = true;
  });
  rec.acc = rec.n ? Math.round(rec.acc / rec.n) : null;
  rec.peak = Math.round(rec.peak);
  return rec;
}
function resultFor(r, me) { return r === '1-0' ? (me === 'w' ? 'w' : 'l') : r === '0-1' ? (me === 'b' ? 'w' : 'l') : r === '1/2-1/2' ? 'd' : null; }
function slimPgn(h, moves) {
  const keep = ['Event', 'Site', 'Date', 'White', 'Black', 'Result', 'WhiteElo', 'BlackElo', 'SetUp', 'FEN'];
  const tags = keep.filter((k) => h[k]).map((k) => `[${k} "${String(h[k]).replace(/["\\]/g, "'")}"]`).join('\n');
  let t = '';
  moves.forEach((m, j) => { const n = m.before.split(' ')[5]; t += (m.color === 'w' ? n + '. ' : j ? '' : n + '... ') + m.san + ' '; });
  return `${tags}\n\n${t}${h.Result || '*'}`;
}

/* --------------------------------------------------------------- patterns */

const MIN = 3; // examples needed before anything is called a pattern
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const ratioText = (r) => (r >= 2.75 ? `about ${Math.round(r)} times as often` : r >= 1.75 ? 'about twice as often' : 'about one and a half times as often');

// Is there a situation where these errors happen clearly more often per move than elsewhere?
function situation(items, records) {
  const sum = (k) => records.reduce((s, r) => s + r.x[k], 0);
  const total = records.reduce((s, r) => s + r.n, 0);
  const tests = [
    { short: ' after castling', long: 'after you castle as before', hit: (e) => e.cas, moves: sum('castled') },
    { short: ' before you castle', long: 'before you castle as after', hit: (e) => !e.cas, moves: sum('uncastled') },
    { short: ' in the opening', long: 'in the first ten moves as later', hit: (e) => e.ph === 'opening', moves: sum('opening') },
    { short: ' in the endgame', long: 'in endgames as earlier in the game', hit: (e) => e.ph === 'endgame', moves: sum('endgame') },
  ];
  let best = null;
  for (const t of tests) {
    const rest = total - t.moves, n = items.filter((x) => t.hit(x.e)).length, m = items.length - n;
    if (n < 4 || t.moves < 40 || rest < 40) continue;
    const expected = items.length * (t.moves / total);
    const ratio = (n / t.moves) / (Math.max(m, 0.5) / rest);
    if (ratio < 1.5 || (n - expected) / Math.sqrt(expected) < 1.3) continue;
    if (!best || ratio > best.ratio) best = { ...t, ratio, n };
  }
  return best;
}

const KINDS = {
  hang: {
    title: (items) => (items.filter((x) => x.e.loss >= 1.9).length * 2 >= items.length ? 'You keep hanging pieces' : 'You keep giving away pawns'),
    what: 'you made a move that let your opponent win material',
    habit: 'Before you let go of a piece, list every check and capture your opponent has next.',
  },
  fork: { title: () => 'You keep walking into double attacks', what: 'your move let one enemy piece hit two targets at once', habit: 'Before each move, look for squares where an enemy knight, queen or pawn could hit two of your pieces.' },
  allowsMate: { title: () => 'You leave your king open to checkmate', what: 'your move allowed a forced checkmate', habit: 'When your king has few escape squares, check every forcing move against it first.' },
  missedMate: { title: () => 'You miss forced checkmates', what: 'you had a forced checkmate and played something else', habit: 'When the enemy king is exposed, calculate every check before anything else.' },
  missedWin: { title: () => 'You miss chances to win material', what: 'you could have won material and played something else', habit: 'Start each turn by looking at checks and captures. Something may be loose.' },
  positional: { title: () => 'Your quiet moves lose ground', what: 'a move that lost no material right away still cost you a large share of your winning chances', habit: 'When nothing is hanging, find your least active piece and improve it.' },
};

export function findPatterns(records) {
  const N = records.length;
  const all = records.flatMap((g) => g.errs.map((e) => ({ g, e })));
  const gamesIn = (items) => new Set(items.map((x) => x.g.id)).size;
  const cost = (items) => items.reduce((s, x) => s + x.e.drop / 100, 0);
  const worst = (items) => [...items].sort((a, b) => b.e.drop - a.e.drop);
  const out = [];

  const by = {};
  all.forEach((x) => { (by[kindOf(x.e)] ||= []).push(x); });
  if (by.fork && by.fork.length < MIN) { // too few to stand alone: count them under what they led to
    by.fork.forEach((x) => { (by[x.e.why] ||= []).push(x); });
    delete by.fork;
  }
  for (const [id, k] of Object.entries(KINDS)) {
    const items = by[id] || [];
    if (items.length < MIN || gamesIn(items) < 2) continue;
    const s = situation(items, records);
    out.push({
      id, title: k.title(items) + (s ? s.short : ''),
      detail: `In ${gamesIn(items)} of ${N} games, ${times(items.length)} in all, ${k.what}.${s ? ` Move for move, it happens ${ratioText(s.ratio)} ${s.long}.` : ''}`,
      count: items.length, habit: k.habit, items: worst(items), cost: cost(items) * (id === 'positional' ? 0.35 : 1), // harder to act on, so rarely the headline
    });
  }

  // Mistakes with the clock running down
  const timed = records.reduce((s, r) => s + r.x.timed, 0), lowMoves = records.reduce((s, r) => s + r.x.low, 0);
  const lowErr = all.filter((x) => x.e.low === true), okErr = all.filter((x) => x.e.low === false);
  if (lowErr.length >= 4 && lowMoves >= 30 && timed - lowMoves >= 30) {
    const ratio = (lowErr.length / lowMoves) / (Math.max(okErr.length, 0.5) / (timed - lowMoves));
    if (ratio >= 1.5) out.push({
      id: 'clock', title: 'Your moves fall apart in time trouble',
      detail: `With under a tenth of your time left, you make serious mistakes ${ratioText(ratio)} as you do with time in hand: ${lowErr.length} in ${lowMoves} moves.`,
      count: lowErr.length, habit: 'Decide sooner in quiet positions, so you still have time when the pieces start to clash.', items: worst(lowErr), cost: cost(lowErr) * 0.7,
    });
  }

  // Winning positions that weren't won
  const won = records.filter((r) => r.res && r.peak >= 85), slipped = won.filter((r) => r.res !== 'w');
  if (slipped.length >= MIN && slipped.length / won.length >= 0.25) {
    const items = slipped.map((g) => { const e = g.errs.filter((x) => x.wb >= 65).sort((a, b) => b.drop - a.drop)[0]; return e && { g, e }; }).filter(Boolean);
    out.push({
      id: 'slip', title: 'You let winning games slip away',
      detail: `You reached a winning position in ${won.length} games and didn’t win ${slipped.length} of them.`,
      count: slipped.length, unit: 'game', habit: 'When you’re ahead, slow down: ask what your opponent wants, and trade pieces when it’s safe.', items: worst(items), cost: slipped.length * 0.45,
    });
  }

  // Endgames by what's left on the board
  for (const type of ['rook', 'pawn', 'minor piece', 'queen']) {
    const played = records.filter((r) => r.res && type in r.ends), lost = played.filter((r) => r.res === 'l');
    const fair = played.filter((r) => r.ends[type] >= 40), fairLost = fair.filter((r) => r.res === 'l');
    if (lost.length < MIN || lost.length * 2 <= played.length || !fairLost.length) continue; // losing ones you entered lost isn't an endgame problem
    const items = played.flatMap((g) => g.errs.filter((e) => e.ph === 'endgame').map((e) => ({ g, e })));
    out.push({
      id: 'end-' + type.split(' ')[0], title: `You lose most ${type} endgames`,
      detail: `You lost ${lost.length} of the ${played.length} ${type} endgames you reached. ${fairLost.length} of those losses started from a position that was level or better, or close to it.`,
      count: lost.length, unit: 'game', habit: type === 'pawn' ? 'With only pawns left, bring the king toward the center first and count the pawn races.' : type === 'rook' ? 'Keep your rook active: behind a passed pawn, or cutting off the enemy king.' : 'Activate your king as soon as the big threats are gone.',
      items: worst(items), cost: fairLost.length * 0.6,
    });
  }

  // Openings that go wrong before move ten
  const groups = {};
  records.forEach((r) => { if (r.open && r.res && r.w10 != null) (groups[r.side + r.open] ||= []).push(r); });
  for (const [key, list] of Object.entries(groups)) {
    const lost = list.filter((r) => r.res === 'l').length, avg = list.reduce((s, r) => s + r.w10, 0) / list.length;
    if (list.length < 4 || lost * 2 <= list.length || avg > 42) continue;
    out.push({
      id: 'open-' + key.replace(/[^A-Za-z]/g, ''), title: `The ${list[0].open} is costing you games as ${list[0].side === 'w' ? 'White' : 'Black'}`,
      detail: `You lost ${lost} of ${list.length}. By move 10 your winning chances average ${Math.round(avg)}%, so the trouble starts early.`,
      count: lost, unit: 'game', habit: 'Replay these games to move ten and learn one better reply to what keeps coming up.',
      items: worst(list.flatMap((g) => g.errs.filter((e) => e.no <= 12).map((e) => ({ g, e })))), cost: lost * 0.3,
    });
  }
  return out.sort((a, b) => b.cost - a.cost);
}

/* --------------------------------------------------------------- progress */

const DAY = 864e5;
export function weekStart(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
  return d;
}
export const FAIR_WEEK = 3; // fewer games than this in a week says little

// The last `max` calendar weeks up to the newest game, including weeks without games.
export function weekly(records, max = 8) {
  const dated = records.filter((r) => r.date);
  if (!dated.length) return [];
  const by = new Map();
  dated.forEach((r) => { const k = weekStart(r.date).getTime(); by.set(k, [...(by.get(k) || []), r]); });
  const keys = [...by.keys()].sort((a, b) => a - b), out = [];
  for (let d = new Date(keys[keys.length - 1]); out.length < max && d.getTime() >= keys[0]; d = weekStart(d.getTime() - 3 * DAY)) {
    const games = by.get(d.getTime()) || [];
    out.unshift({ start: new Date(d), games: games.length, errs: games.reduce((s, r) => s + r.errs.length, 0), records: games });
  }
  return out;
}
// Latest week with enough games against everything before it. `count` says how much one game contributes.
export function trend(records, count = (r) => r.errs.length) {
  const weeks = weekly(records, 520);
  const last = weeks.filter((w) => w.games >= FAIR_WEEK).pop();
  if (!last) return null;
  const before = records.filter((r) => r.date && new Date(r.date) < last.start);
  if (before.length < FAIR_WEEK) return null;
  const avg = (list) => list.reduce((s, r) => s + count(r), 0) / list.length;
  const was = avg(before), now = avg(last.records);
  const dir = Math.abs(was - now) < Math.max(0.15, was * 0.1) ? 'level' : now < was ? 'down' : 'up';
  return { was, now, dir, start: last.start, games: last.games, before: before.length };
}
export function patternTrend(records, p) {
  const ids = new Map();
  p.items.forEach(({ g, e }) => { ids.set(g.id, (ids.get(g.id) || new Set()).add(e.ply)); });
  return trend(records, (r) => (ids.get(r.id) ? ids.get(r.id).size : 0));
}

/* ---------------------------------------------------------------- puzzles */

export const puzzleId = (g, e) => g.id + '#' + e.ply;
const REST = [1, 3, 7, 21, 60]; // days until a puzzle comes back, by how many times in a row it was solved

// A position works as a puzzle when there was something concrete to find.
export const isPuzzle = (e) => e.P.best && e.P.best !== e.uci && (e.why !== 'positional' || e.drop >= 15) && e.wb >= 10;
export const puzzlesOf = (p) => p.items.filter((x) => isPuzzle(x.e));

export function recordTry(state, id, ok, now = Date.now()) {
  const s = state[id] || { box: 0, tries: 0, ok: 0 };
  const box = ok ? Math.min(s.box + 1, REST.length - 1) : 0;
  state[id] = { box, tries: s.tries + 1, ok: s.ok + (ok ? 1 : 0), last: now, due: now + REST[box] * DAY };
  return state[id];
}

// Puzzles whose rest is over come first, then new ones, drawn mostly from the costliest patterns.
export function todaysSet(patterns, state, size = 6, now = Date.now()) {
  const seen = new Set(), due = [], fresh = [];
  const id = (x) => puzzleId(x.g, x.e);
  const queues = patterns.slice(0, 3).map((p) => puzzlesOf(p).filter((x) => !state[id(x)]));
  patterns.forEach((p) => puzzlesOf(p).forEach((x) => {
    const s = state[id(x)];
    if (s && s.due <= now && !seen.has(id(x))) { seen.add(id(x)); due.push(x); }
  }));
  due.sort((a, b) => state[id(a)].due - state[id(b)].due);
  const turns = [0, 0, 1, 0, 1, 2];
  for (let t = 0; queues.some((q) => q.length) && fresh.length < size; t++) {
    const q = queues[turns[t % turns.length]];
    const x = q && q.shift();
    if (x && !seen.has(id(x))) { seen.add(id(x)); fresh.push(x); }
  }
  return [...due, ...fresh].slice(0, size);
}

// Five sharp positions from the weak spots. One the player already solved comes first when there is one.
export function warmupSet(patterns, state, size = 5) {
  const seen = new Set(), pool = [];
  const id = (x) => puzzleId(x.g, x.e);
  const lists = patterns.slice(0, 4).map((p) => puzzlesOf(p).filter((x) => x.e.why !== 'positional')
    .sort((a, b) => rank(a) - rank(b) || (state[id(a)]?.last || 0) - (state[id(b)]?.last || 0)));
  function rank(x) { const s = state[id(x)]; return !s ? 1 : s.box === 0 ? 0 : 2; } // missed before, then new, then solved
  const solved = lists.flat().filter((x) => rank(x) === 2)[0];
  if (solved) { seen.add(id(solved)); pool.push(solved); }
  for (let k = 0; pool.length < size && lists.some((l) => l.length); k++) {
    const x = lists[k % lists.length].shift();
    if (x && !seen.has(id(x))) { seen.add(id(x)); pool.push(x); }
  }
  return pool;
}
