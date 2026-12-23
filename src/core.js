// Chess logic shared by the review and training screens. Nothing here touches the page.
import { Chess } from 'chess.js';

export const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
export const RULE = {
  hang: 'Before you let go of a piece, list every check and capture your opponent has next.',
  allowsMate: 'When your king has few escape squares, check every forcing move against it first.',
  missedWin: 'Start each turn by looking at checks and captures. Something was loose.',
  missedMate: 'When the enemy king is exposed, calculate every check before anything else.',
};
export const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
export const uciOf = (m) => m.from + m.to + (m.promotion || '');
export const sideName = (c) => (c === 'w' ? 'White' : 'Black');
export function material(fen) {
  let w = 0, b = 0;
  for (const ch of fen.split(' ')[0]) {
    const l = ch.toLowerCase();
    if (VAL[l] === undefined) continue;
    if (ch === l) b += VAL[l]; else w += VAL[l];
  }
  return { w, b };
}
export const matFor = (fen, c) => { const m = material(fen); return c === 'w' ? m.w - m.b : m.b - m.w; };

// Play a UCI line; returns SANs, fens and the material (for side c) once the captures settle.
export function playLine(fen, ucis, c, max = 10, settle = true) {
  const g = new Chess(fen);
  const sans = [], fens = [], moves = [];
  let quiet = 0, settled = matFor(fen, c), done = ucis.length <= max;
  for (const u of ucis.slice(0, max)) {
    let m;
    try { m = g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    if (!m) break;
    sans.push(m.san); fens.push(g.fen()); moves.push(m);
    if (m.captured || m.promotion || m.san.includes('+')) quiet = 0; else quiet++;
    if (settle && sans.length >= 2 && quiet >= 2) { settled = matFor(g.fen(), c); done = true; break; }
    settled = matFor(g.fen(), c);
  }
  return { sans, fens, moves, mat: settled, done };
}
export const sanOf = (fen, u) => (u ? playLine(fen, [u], 'w', 1).sans[0] || u : '');
export function amount(v) {
  const opts = [[1, 'a pawn'], [2, 'two pawns'], [3, 'a piece'], [5, 'a rook'], [9, 'a queen']];
  return opts.reduce((a, o) => (Math.abs(o[0] - v) < Math.abs(a[0] - v) ? o : a))[1];
}
export function standing(winW) {
  const lead = winW >= 50 ? 'White' : 'Black';
  const w = Math.max(winW, 100 - winW);
  if (w >= 92) return `${lead} is winning`;
  if (w >= 72) return `${lead} is clearly better`;
  if (w >= 55) return `${lead} is slightly better`;
  return 'The position is roughly equal';
}

export function parse(pgn) {
  const g = new Chess();
  g.loadPgn(pgn, { strict: false });
  const moves = g.history({ verbose: true });
  if (!moves.length) throw new Error('No moves found in this PGN.');
  const headers = g.getHeaders ? g.getHeaders() : g.header();
  return { moves, headers, comments: g.getComments() };
}

export function terminal(fen) {
  const g = new Chess(fen);
  if (g.isCheckmate()) return { winW: g.turn() === 'w' ? 0 : 100, over: g.turn() === 'w' ? '0-1' : '1-0', pv: [] };
  if (g.isStalemate() || g.isInsufficientMaterial()) return { winW: 50, cp: 0, over: '½-½', pv: [] };
  return null;
}

export function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
// Grade one move from the analysis of the position before it (P) and after it (A).
// i is the move's half-move number in the game, counting from 1.
export function gradeMove(P, A, m, i) {
  const me = m.color;
  const ref = P.afterBest || P;
  const wb = me === 'w' ? ref.winW : 100 - ref.winW;
  const wa = me === 'w' ? A.winW : 100 - A.winW;
  const drop = Math.max(0, wb - wa);
  const acc = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669));
  const legal = new Chess(m.before).moves().length;
  let k;
  if (legal === 1) k = 'forced';
  else if (P.best && P.best === uciOf(m)) k = 'best';
  else if (drop >= 15) k = 'blunder';
  else if (i <= 8) k = 'good'; // engine scores swing too much in the first moves to grade small differences
  else if (drop >= 10) k = 'mistake';
  else if (drop >= 5) k = 'inaccuracy';
  else k = 'good';
  return { k, drop, acc, wb, wa, ...explain(i, k, P, A, m, wb, wa) };
}

// Every sentence here is derived from the engine's own lines. No invented reasons.
export function explain(i, k, P, A, m, wb, wa) {
  const me = m.color, opp = me === 'w' ? 'b' : 'w';
  const bestSan = sanOf(m.before, P.best);
  const after = new Chess(m.after);
  if (after.isCheckmate()) return { text: 'Checkmate.', reason: 'mate' };
  if (k === 'forced') return { text: 'The only legal move.', reason: 'forced' };
  const myMate = (p) => p.mate != null && (me === 'w' ? p.mate > 0 : p.mate < 0);
  const theirMate = (p) => p.mate != null && (me === 'w' ? p.mate < 0 : p.mate > 0);
  if (k === 'best' || k === 'good') {
    let text = k === 'best' ? 'The engine’s top choice.' : `A solid move. The engine slightly preferred ${bestSan}.`;
    if (myMate(A)) text += ` ${sideName(me)} has mate in ${Math.abs(A.mate)}.`;
    else if (A.over) text = 'Game over.';
    else text += ` ${standing(A.winW)}.`;
    return { text, reason: k };
  }
  const reply = A.pv && A.pv[0] ? sanOf(m.after, A.pv[0]) : '';
  const before = matFor(m.before, me);
  const played = playLine(m.before, [uciOf(m), ...(A.pv || [])], me);
  const best = playLine(m.before, P.pv || [], me);
  const gPlayed = played.mat - before, gBest = best.mat - before;
  const chance = `${sideName(me)}’s winning chances go from ${Math.round(wb)}% to ${Math.round(wa)}%.`;
  if (theirMate(A) && !theirMate(P)) {
    return { reason: 'allowsMate', text: `This allows mate in ${Math.abs(A.mate)}${reply ? `, starting with ${reply}` : ''}.` };
  }
  if (myMate(P) && !myMate(A)) {
    return { reason: 'missedMate', text: `${bestSan} forced mate in ${Math.abs(P.mate)}. ${chance}` };
  }
  if (gPlayed <= -0.9 && gBest - gPlayed >= 0.9) {
    return { reason: 'hang', text: `After ${reply || 'the best reply'}, ${sideName(opp)} wins ${amount(-gPlayed)}. ${chance}` };
  }
  if (gBest >= 0.9 && gBest - gPlayed >= 0.9) {
    return { reason: 'missedWin', text: `${bestSan} would have won ${amount(gBest)}. ${chance}` };
  }
  return { reason: 'positional', text: `${chance} ${bestSan} kept more of the advantage.` };
}

export const other = (c) => (c === 'w' ? 'b' : 'w');
export const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// What one side gains along a line, with even trades cancelled out.
export function tally(fen, ucis, mover, max = 6) {
  const line = playLine(fen, ucis, mover, max);
  const mine = [], theirs = [];
  line.moves.forEach((m) => { if (m.captured) (m.color === mover ? mine : theirs).push({ t: m.captured, sq: m.to, v: VAL[m.captured] }); });
  for (const a of [...mine]) { const j = theirs.findIndex((b) => b.v === a.v); if (j >= 0) { theirs.splice(j, 1); mine.splice(mine.indexOf(a), 1); } }
  return { line, won: mine.sort((a, b) => b.v - a.v), lost: theirs.sort((a, b) => b.v - a.v), net: line.mat - matFor(fen, mover) };
}
export function pieces(list, owner) {
  if (!list.length) return 'material';
  const big = list.find((x) => x.t !== 'p');
  if (big) return `${owner} ${NAME[big.t]} on ${big.sq}`;
  return list.length === 1 ? 'a pawn' : `${list.length} pawns`;
}
export function names(list) {
  const by = {};
  list.forEach((x) => { by[x.t] = (by[x.t] || 0) + 1; });
  const w = ['', 'a', 'two', 'three', 'four'];
  const parts = Object.entries(by).sort((a, b) => VAL[b[0]] - VAL[a[0]]).map(([t, n]) => (n === 1 ? `${w[1]} ${NAME[t]}` : `${w[n] || n} ${NAME[t]}s`));
  return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0];
}
export function adv(cp, mate) {
  if (mate != null) return mate > 0 ? 'on track for a forced mate' : 'facing a forced mate';
  const p = Math.round(Math.abs(cp) / 50) / 2;
  if (p < 0.5) return 'about level';
  const n = p === 0.5 ? 'half a pawn' : p === 1 ? 'a pawn' : `${String(Math.floor(p))}${p % 1 ? '½' : ''} pawns`;
  return `about ${n} ${cp > 0 ? 'ahead' : 'behind'}`;
}
export const povCp = (p, c) => (p.cp != null ? (c === 'w' ? p.cp : -p.cp) : 0);
export const povMate = (p, c) => (p.mate != null ? (c === 'w' ? p.mate : -p.mate) : null);

// What a single move does on the board, in words: captures, checks, forks, attacks.
// `whose` turns a colour into a possessive ("your", "White’s").
export function effect(fen, san, mover, whose = (c) => sideName(c) + '’s') {
  const g = new Chess(fen);
  let m;
  try { m = g.move(san); } catch { return ''; }
  const opp = other(mover), parts = [];
  if (m.captured) parts.push(`taking ${whose(opp)} ${NAME[m.captured]} on ${m.to}`);
  const targets = [];
  for (const row of g.board()) for (const p of row) {
    if (!p || p.color !== opp || p.type === 'k' || p.type === 'p') continue;
    if (g.attackers(p.square, mover).includes(m.to) && (VAL[p.type] > VAL[m.piece] || g.attackers(p.square, opp).length === 0)) targets.push(p);
  }
  targets.sort((a, b) => VAL[b.type] - VAL[a.type]);
  const t = (p) => `${NAME[p.type]} on ${p.square}`;
  if (g.inCheck() && targets.length) parts.push(`checking the king and hitting ${whose(opp)} ${t(targets[0])} at the same time`);
  else if (g.inCheck()) parts.push('with check');
  else if (targets.length >= 2) parts.push(`forking ${whose(opp)} ${t(targets[0])} and ${t(targets[1])}`);
  else if (targets.length) parts.push(`attacking ${whose(opp)} ${t(targets[0])}`);
  if (parts.length) return parts.join(' and ');
  if (m.flags.includes('k') || m.flags.includes('q')) return 'castling the king to safety';
  if (m.piece === 'p' && ['d4', 'e4', 'd5', 'e5'].includes(m.to)) return 'taking the center';
  const back = mover === 'w' ? +m.to[1] < +m.from[1] : +m.to[1] > +m.from[1];
  if (back && m.piece !== 'p') return `pulling the ${NAME[m.piece]} back`;
  return '';
}

export function toWhite(r, fen) {
  const sign = fen.split(' ')[1] === 'w' ? 1 : -1;
  const p = { best: r.best, pv: r.pv || [] };
  if (r.mate != null) { p.mate = r.mate * sign; p.winW = p.mate > 0 ? 100 : 0; } else { p.cp = (r.cp || 0) * sign; p.winW = winPct(p.cp); }
  return p;
}
