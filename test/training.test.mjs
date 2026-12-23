import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/core.js';
import { buildRecord, findPatterns, endgameType, openingOf, weekly, trend, patternTrend, recordTry, todaysSet, warmupSet, puzzleId, isPuzzle } from '../src/patterns.js';

const DAY = 864e5;
const err = (o = {}) => ({ ply: 21, no: 11, k: 'blunder', why: 'hang', drop: 30, wb: 60, wa: 30, loss: 3, fork: false, fen: 'x', uci: 'a2a3', san: 'a3', ph: 'middlegame', cas: true, low: false, P: { best: 'b2b3', pv: [] }, R: {}, A: { pv: [] }, ...o });
const game = (id, errs = [], o = {}) => ({ id: String(id), date: '2026-12-16T12:00:00Z', side: 'w', opp: 'x', res: 'w', open: '', n: 40, acc: 80, peak: 60, w10: 50, ends: {}, errs, x: { castled: 25, uncastled: 15, low: 0, timed: 0, opening: 10, middlegame: 20, endgame: 10 }, ...o });
const ids = (list) => list.map((p) => p.id);

test('a pattern needs three examples from at least two games', () => {
  assert.deepEqual(findPatterns([game(1, [err()]), game(2, [err()])]), []);
  assert.deepEqual(findPatterns([game(1, [err(), err({ ply: 23 }), err({ ply: 25 })])]), []);
  const [p] = findPatterns([game(1, [err(), err({ ply: 23 })]), game(2, [err()]), game(3)]);
  assert.equal(p.id, 'hang');
  assert.match(p.detail, /^In 2 of 3 games, 3 times in all,/);
});

test('"after castling" is only claimed when the rate per move is really higher', () => {
  const lots = (cas) => Array.from({ length: 8 }, (_, i) => game(i, [err({ cas })]));
  assert.equal(findPatterns(lots(true))[0].title, 'You keep hanging pieces after castling');
  const even = Array.from({ length: 8 }, (_, i) => game(i, [err({ cas: i < 5 })])); // 5 of 8 mistakes in 25 of 40 moves: no difference
  assert.equal(findPatterns(even)[0].title, 'You keep hanging pieces');
});

test('small losses are called pawns, not pieces', () => {
  assert.equal(findPatterns([1, 2, 3].map((i) => game(i, [err({ loss: 1, cas: i > 1 })])))[0].title, 'You keep giving away pawns');
});

test('double attacks stand alone with enough examples, otherwise count under what they cost', () => {
  assert.deepEqual(ids(findPatterns([1, 2, 3].map((i) => game(i, [err({ fork: true })])))), ['fork']);
  const few = findPatterns([game(1, [err({ fork: true })]), game(2, [err()]), game(3, [err()])]);
  assert.deepEqual(few.map((p) => [p.id, p.count]), [['hang', 3]]);
});

test('rook endgames: most lost, and at least one from a fair position', () => {
  const g = (id, res, win) => game(id, [], { res, ends: { rook: win } });
  const [p] = findPatterns([g(1, 'l', 50), g(2, 'l', 55), g(3, 'l', 10), g(4, 'w', 60)]);
  assert.equal(p.title, 'You lose most rook endgames');
  assert.match(p.detail, /You lost 3 of the 4 rook endgames you reached\. 2 of those/);
  assert.deepEqual(findPatterns([g(1, 'l', 5), g(2, 'l', 8), g(3, 'l', 10)]), [], 'already lost on arrival');
  assert.deepEqual(findPatterns([g(1, 'l', 50), g(2, 'l', 55), g(3, 'l', 50), g(4, 'w', 60), g(5, 'w', 60), g(6, 'd', 60)]), [], 'half is not most');
});

test('winning positions that slipped, time trouble, and costly openings', () => {
  const slip = [1, 2, 3].map((i) => game(i, [err({ ply: i, wb: 90, why: 'positional' })], { peak: 95, res: 'l' })).concat(game(4, [], { peak: 99 }));
  assert.match(findPatterns(slip).find((p) => p.id === 'slip').detail, /winning position in 4 games and didn’t win 3/);
  const clock = [1, 2, 3, 4].map((i) => game(i, [err({ low: true })], { x: { ...game(0).x, timed: 40, low: 10 } }));
  assert.ok(ids(findPatterns(clock)).includes('clock'));
  const op = (w10) => [1, 2, 3, 4].map((i) => game(i, [], { side: 'b', open: 'Caro-Kann Defense', res: 'l', w10 }));
  assert.equal(findPatterns(op(30))[0].title, 'The Caro-Kann Defense is costing you games as Black');
  assert.deepEqual(findPatterns(op(52)), [], 'lost later, so not the opening’s fault');
});

test('endgame types and opening names', () => {
  assert.equal(endgameType('4k3/r4p2/8/8/8/8/R4P2/4K3 w - - 0 1'), 'rook');
  assert.equal(endgameType('4k3/5p2/8/8/8/8/R4P2/4K3 w - - 0 1'), null, 'a rook against nothing is not a rook endgame');
  assert.equal(endgameType('4k3/5p2/8/8/8/8/5P2/4K3 w - - 0 1'), 'pawn');
  assert.equal(openingOf({ Opening: 'Sicilian Defense: Alapin Variation' }), 'Sicilian Defense');
  assert.equal(openingOf({ ECOUrl: 'https://www.chess.com/openings/Four-Knights-Game-Glek-Variation-4...Bc5-5.Bg2' }), 'Four Knights Game');
});

test('a record keeps the player’s own serious mistakes, clocks and result', () => {
  const pgn = '[White "me"]\n[Black "opp"]\n[Result "0-1"]\n[TimeControl "60"]\n\n1. f3 {[%clk 0:00:05]} e5 {[%clk 0:00:59]} 2. g4 {[%clk 0:00:03]} Qh4# {[%clk 0:00:58]} 0-1';
  const parsed = parse(pgn), p = (winW, best, pv = [best]) => ({ winW, best, pv, cp: 0 });
  const pos = [p(50, 'e2e4'), p(42, 'e7e5'), p(40, 'd2d4'), { winW: 0, mate: -1, best: 'd8h4', pv: ['d8h4'] }, { winW: 0, over: '0-1', pv: [] }];
  const r = buildRecord({ id: 'g', date: null, side: 'w', opp: 'opp' }, parsed, pos);
  assert.equal(r.res, 'l'); assert.equal(r.n, 2);
  assert.deepEqual(r.errs.map((e) => [e.san, e.why, e.low]), [['g4', 'allowsMate', true]]);
  assert.equal(parse(r.pgn).moves.length, 4, 'the kept PGN loads again');
});

test('weeks start on Monday, keep empty weeks, and trends need enough games', () => {
  const at = (id, date, n) => game(id, Array.from({ length: n }, (_, i) => err({ ply: i })), { date });
  const early = [1, 2, 3].map((i) => at(i, '2026-12-02T12:00:00', 4)), late = [4, 5, 6].map((i) => at(i, '2026-12-16T12:00:00', 1));
  const w = weekly([...late, ...early]);
  assert.deepEqual(w.map((x) => [x.start.getDate(), x.games, x.errs]), [[30, 3, 12], [7, 0, 0], [14, 3, 3]]);
  assert.deepEqual([trend([...late, ...early])].map((t) => [t.was, t.now, t.dir])[0], [4, 1, 'down']);
  assert.equal(trend(late), null);
  const all = [...late, ...early];
  assert.equal(patternTrend(all, findPatterns(all)[0]).dir, 'down');
});

test('puzzles rest longer each time they are solved, and start over when missed', () => {
  const s = {}, now = Date.now();
  assert.equal(recordTry(s, 'a', true, now).due, now + 3 * DAY);
  assert.equal(recordTry(s, 'a', true, now).due, now + 7 * DAY);
  assert.equal(recordTry(s, 'a', false, now).due, now + 1 * DAY);
});

test('today’s set puts due puzzles first, never repeats one, and skips resting ones', () => {
  const games = Array.from({ length: 6 }, (_, i) => game(i, [err(), err({ ply: 31, why: 'missedWin' })]));
  const pats = findPatterns(games), state = {}, now = Date.now();
  const key = (x) => puzzleId(x.g, x.e);
  recordTry(state, '3#21', false, now - 2 * DAY); recordTry(state, '4#21', true, now);
  const set = todaysSet(pats, state, 6, now).map(key);
  assert.equal(set[0], '3#21'); assert.equal(new Set(set).size, 6); assert.ok(!set.includes('4#21'));
  const warm = warmupSet(pats, state).map(key);
  assert.equal(warm.length, 5); assert.equal(warm[0], '4#21', 'opens with one already solved');
  assert.equal(new Set(warm).size, 5);
  assert.equal(isPuzzle(err({ why: 'positional', drop: 11 })), false);
});
