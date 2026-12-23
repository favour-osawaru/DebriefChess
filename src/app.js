import { Chess } from 'chess.js';
import { drawCard } from './card.js';

/* ------------------------------------------------------------------ data */
const SAMPLE = `[Event "Casual game"]
[White "You"]
[Black "Opponent"]
[WhiteElo "1140"]
[Result "1-0"]

1. d4 e6 2. Bf4 Nf6 3. e3 Bb4+ 4. Nd2 a5 5. Nf3 a4 6. a3 Be7 7. Bd3 b6 8. O-O Bb7 9. c3 h6 10. Qc2 g5 11. Bg3 Nh5 12. Ne4 Nxg3 13. Nxg3 Rg8 14. Bh7 Rg7 15. Nh5 Bf8 16. Nxg7+ Bxg7 17. Be4 d5 18. Bd3 Nd7 19. Rfe1 f5 20. Nd2 h5 21. c4 g4 22. cxd5 Bxd5 23. Bc4 h4 24. Bxd5 exd5 25. Qxf5 g3 26. fxg3 hxg3 27. h3 Qe7 28. Qxd5 Rb8 29. Rac1 Rc8 30. Rc6 Qf7 31. Qxf7+ Kxf7 32. Rf1+ Kg8 33. Re6 Nf6 34. Ne4 Kf7 35. Ng5+ Kg6 36. Ne4 Kf7 37. Ng5+ Kg6 38. h4 b5 39. e4 c5 40. e5 cxd4 41. exf6 Bxf6 42. Rexf6+ Kh5 43. Ne4 Kxh4 44. Rh6+ Kg4 45. Rg6+ Kh5 46. Rg5+ Kh6 47. Rf6+ Kh7 48. Rxg3 Rc1+ 49. Kh2 Rc8 50. Rf5 Rc6 51. Rh5+ Rh6 52. Nf6+ Kh8 53. Rxh6# 1-0`;

const VERSION = '1.0.0';
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const LABEL = { best: 'Best', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder', forced: 'Only move' };
const SYM = { inaccuracy: '?!', mistake: '?', blunder: '??', best: '✓' };
const NAG = { inaccuracy: '$6', mistake: '$2', blunder: '$4' };
const COLOR = { best: 'var(--best)', good: 'var(--good)', inaccuracy: 'var(--inacc)', mistake: 'var(--mist)', blunder: 'var(--blund)', forced: 'var(--forced)' };
const RULE = {
  hang: 'Before you let go of a piece, list every check and capture your opponent has next.',
  allowsMate: 'When your king has few escape squares, check every forcing move against it first.',
  missedWin: 'Start each turn by looking at checks and captures. Something was loose.',
  missedMate: 'When the enemy king is exposed, calculate every check before anything else.',
};

/* ----------------------------------------------------------------- state */
const S = {
  pgn: '', headers: {}, moves: [], fens: [], pos: [], grade: [],
  ply: 0, flip: false, side: 'w', showBest: false, depth: 16, gen: 0,
  line: null, // { base, sans, fens, moves, idx }
  engineError: false, analysing: false, isSample: false,
  checked: false, // true once the second pass has confirmed the grades
};

const $ = (s) => document.querySelector(s);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------------------------------------------------------- engine */
class Engine {
  constructor() {
    this.chain = Promise.resolve();
    this.cur = null;
    try {
      this.w = new Worker('stockfish.js');
    } catch (e) {
      this.fail(); return;
    }
    this.w.onerror = () => this.fail();
    this.w.onmessage = (e) => this.onLine(String(e.data));
    this.ready = new Promise((res) => { this.onReady = res; });
    this.w.postMessage('uci');
    this.w.postMessage('setoption name Hash value 32');
    this.w.postMessage('setoption name Contempt value 0');
    this.w.postMessage('setoption name UCI_AnalyseMode value true');
    this.w.postMessage('isready');
    this.timer = setTimeout(() => { if (!this.isReady) this.fail(); }, 20000);
  }
  fail() {
    S.engineError = true; S.analysing = false;
    if (this.cur) { this.cur.resolve(null); this.cur = null; }
    if (this.onReset) { this.onReset(); this.onReset = null; }
    renderAll();
  }
  onLine(line) {
    if (line === 'readyok') {
      if (!this.isReady) { this.isReady = true; clearTimeout(this.timer); this.onReady(); }
      else if (this.onReset) { const done = this.onReset; this.onReset = null; done(); }
      return;
    }
    const c = this.cur;
    if (!c) return;
    if (line.startsWith('info') && line.includes(' pv ') && !line.includes('bound')) {
      const t = line.split(' ');
      const i = t.indexOf('score');
      if (i < 0) return;
      const info = { pv: t.slice(t.indexOf('pv') + 1).filter((u) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u)) };
      if (t[i + 1] === 'cp') info.cp = +t[i + 2]; else info.mate = +t[i + 2];
      c.info = info;
    } else if (line.startsWith('bestmove')) {
      const best = line.split(' ')[1];
      const r = c.info || {};
      this.cur = null;
      c.resolve({ ...r, best: best && best !== '(none)' ? best : null });
    }
  }
  // Wipe the engine's memory (hash table and move-ordering history) so a game's grades never
  // depend on what was analysed before it (DEF-12). Queued like a search, so it never cuts one off.
  reset() {
    const job = () => new Promise((resolve) => {
      if (S.engineError) return resolve();
      this.onReset = resolve;
      this.w.postMessage('ucinewgame');
      this.w.postMessage('setoption name Clear Hash');
      this.w.postMessage('isready');
    });
    this.chain = this.chain.then(() => this.ready).then(job);
    return this.chain;
  }
  analyse(fen, depth) {
    const job = () => new Promise((resolve) => {
      if (S.engineError) return resolve(null);
      this.cur = { resolve, info: null };
      this.w.postMessage('position fen ' + fen);
      this.w.postMessage('go depth ' + depth);
    });
    this.chain = this.chain.then(() => this.ready).then(job);
    return this.chain;
  }
  stop() { if (this.cur && this.w) this.w.postMessage('stop'); }
}
let engine = null;
if (typeof QA !== 'undefined' && QA) window.__S = S;

/* --------------------------------------------------------------- helpers */
const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const uciOf = (m) => m.from + m.to + (m.promotion || '');
const sideName = (c) => (c === 'w' ? 'White' : 'Black');
const moveNum = (i) => Math.ceil((i + S.firstColorOffset) / 2) + S.startMove - 1;
const moveLabel = (i) => { const m = S.moves[i - 1]; const n = moveNum(i); return `${n}${m.color === 'w' ? '.' : '…'} ${m.san}`; };

function material(fen) {
  let w = 0, b = 0;
  for (const ch of fen.split(' ')[0]) {
    const l = ch.toLowerCase();
    if (VAL[l] === undefined) continue;
    if (ch === l) b += VAL[l]; else w += VAL[l];
  }
  return { w, b };
}
const matFor = (fen, c) => { const m = material(fen); return c === 'w' ? m.w - m.b : m.b - m.w; };

// Play a UCI line; returns SANs, fens and the material (for side c) once the captures settle.
function playLine(fen, ucis, c, max = 10, settle = true) {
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
const sanOf = (fen, u) => (u ? playLine(fen, [u], 'w', 1).sans[0] || u : '');
function amount(v) {
  const opts = [[1, 'a pawn'], [2, 'two pawns'], [3, 'a piece'], [5, 'a rook'], [9, 'a queen']];
  return opts.reduce((a, o) => (Math.abs(o[0] - v) < Math.abs(a[0] - v) ? o : a))[1];
}
function evalText(p, short) {
  if (!p) return '—';
  if (p.over) return p.over;
  if (p.mate != null) return (p.mate > 0 ? '' : '−') + '#' + Math.abs(p.mate);
  const v = p.cp / 100;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(short ? 1 : 2).replace(/\.?0+$/, (x) => (short ? x : '')) ;
}
function standing(winW) {
  const lead = winW >= 50 ? 'White' : 'Black';
  const w = Math.max(winW, 100 - winW);
  if (w >= 92) return `${lead} is winning`;
  if (w >= 72) return `${lead} is clearly better`;
  if (w >= 55) return `${lead} is slightly better`;
  return 'The position is roughly equal';
}

/* ---------------------------------------------------------------- loading */
// A new game starts at any tag line that follows move text, or at "1." after a result and a blank line.
// Brace comments are skipped so a "[%clk …]" inside { } never splits a game.
function splitGames(text) {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n');
  const tag = /^\s*\[[A-Za-z0-9_]+\s+"/;
  const games = [];
  let cur = [], inMoves = false, depth = 0, endedWithResult = false, blank = false;
  const flush = () => { const g = cur.join('\n').trim(); if (g) games.push(g); cur = []; inMoves = false; endedWithResult = false; };
  for (const line of lines) {
    const t = line.trim();
    if (depth === 0 && inMoves && (tag.test(line) || (endedWithResult && blank && /^1\.(?!\.)/.test(t)))) flush();
    if (!t) { blank = true; cur.push(line); continue; }
    blank = false;
    cur.push(line);
    if (depth === 0 && tag.test(line)) continue;
    inMoves = true;
    for (const ch of line) { if (ch === '{') depth++; else if (ch === '}') depth = Math.max(0, depth - 1); }
    if (depth === 0) endedWithResult = /(?:1-0|0-1|1\/2-1\/2|\*)$/.test(t);
  }
  flush();
  return games.length ? games : [text.trim()];
}

function parse(pgn) {
  const g = new Chess();
  g.loadPgn(pgn, { strict: false });
  const moves = g.history({ verbose: true });
  if (!moves.length) throw new Error('No moves found in this PGN.');
  const headers = g.getHeaders ? g.getHeaders() : g.header();
  return { moves, headers };
}

function loadGame(pgn, { sample = false, keepSide = false } = {}) {
  const { moves, headers } = parse(pgn);
  S.gen++;
  if (engine) engine.stop();
  S.pgn = pgn; S.headers = headers; S.moves = moves; S.isSample = sample;
  S.fens = [moves[0].before, ...moves.map((m) => m.after)];
  S.startMove = +S.fens[0].split(' ')[5] || 1;
  S.firstColorOffset = moves[0].color === 'b' ? 1 : 0;
  S.pos = new Array(S.fens.length).fill(null);
  S.grade = new Array(S.fens.length).fill(null);
  S.line = null; S.ply = 0; S.checked = false;
  if (!keepSide) {
    const me = store.get('cl:me');
    const meL = me ? String(me).toLowerCase() : '', wL = String(headers.White || '').toLowerCase(), bL = String(headers.Black || '').toLowerCase();
    S.side = meL && bL === meL ? 'b' : 'w';
    S.sideKnown = sample || (!!meL && (wL === meL || bL === meL));
  }
  S.flip = S.side === 'b';
  store.set('cl:last', { pgn, sample });
  renderAll();
  analyse(S.gen);
}

/* -------------------------------------------------------------- analysis */
function terminal(fen) {
  const g = new Chess(fen);
  if (g.isCheckmate()) return { winW: g.turn() === 'w' ? 0 : 100, over: g.turn() === 'w' ? '0-1' : '1-0', pv: [] };
  if (g.isStalemate() || g.isInsufficientMaterial()) return { winW: 50, cp: 0, over: '½-½', pv: [] };
  return null;
}

async function analyse(gen) {
  const key = 'cl:i:' + S.depth + ':' + hash(S.fens.join('|'));
  const cached = store.get(key);
  if (cached && cached.length === S.fens.length) {
    S.pos = cached; S.analysing = false; S.checked = true; grade(); renderAll(); return;
  }
  if (!engine) engine = new Engine();
  if (S.engineError) { renderAll(); return; }
  S.analysing = true; renderAll();
  await engine.reset();
  if (gen !== S.gen) return;
  for (let i = 0; i < S.fens.length; i++) {
    if (gen !== S.gen) return;
    const fen = S.fens[i];
    let p = terminal(fen);
    if (!p) {
      const r = await engine.analyse(fen, S.depth);
      if (gen !== S.gen) return;
      if (!r) { S.analysing = false; renderAll(); return; }
      p = toWhite(r, fen);
    }
    S.pos[i] = p;
    grade();
    schedule();
  }
  S.analysing = false;
  renderAll();
  await deepen(gen);
  if (gen !== S.gen) return;
  S.checked = true;
  store.set(key, S.pos);
  renderAll();
}

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

function grade() {
  for (let i = 1; i < S.fens.length; i++) {
    if (S.grade[i] || !S.pos[i - 1] || !S.pos[i]) continue;
    const P = S.pos[i - 1], A = S.pos[i], m = S.moves[i - 1], me = m.color;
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
    S.grade[i] = { k, drop, acc, wb, wa, ...explain(i, k, P, A, m, wb, wa) };
  }
}

// Every sentence here is derived from the engine's own lines. No invented reasons.
function explain(i, k, P, A, m, wb, wa) {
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


/* -------------------------------------------- plain-English "why" coach */
const other = (c) => (c === 'w' ? 'b' : 'w');
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const isMe = (c) => S.sideKnown && c === S.side;
const who = (c) => (isMe(c) ? 'you' : sideName(c));
const whose = (c) => (isMe(c) ? 'your' : sideName(c) + '’s');
const vb = (c, third, base) => (isMe(c) ? base : third);

// What one side gains along a line, with even trades cancelled out.
function tally(fen, ucis, mover, max = 6) {
  const line = playLine(fen, ucis, mover, max);
  const mine = [], theirs = [];
  line.moves.forEach((m) => { if (m.captured) (m.color === mover ? mine : theirs).push({ t: m.captured, sq: m.to, v: VAL[m.captured] }); });
  for (const a of [...mine]) { const j = theirs.findIndex((b) => b.v === a.v); if (j >= 0) { theirs.splice(j, 1); mine.splice(mine.indexOf(a), 1); } }
  return { line, won: mine.sort((a, b) => b.v - a.v), lost: theirs.sort((a, b) => b.v - a.v), net: line.mat - matFor(fen, mover) };
}
function pieces(list, owner) {
  if (!list.length) return 'material';
  const big = list.find((x) => x.t !== 'p');
  if (big) return `${owner} ${NAME[big.t]} on ${big.sq}`;
  return list.length === 1 ? 'a pawn' : `${list.length} pawns`;
}
function names(list) {
  const by = {};
  list.forEach((x) => { by[x.t] = (by[x.t] || 0) + 1; });
  const w = ['', 'a', 'two', 'three', 'four'];
  const parts = Object.entries(by).sort((a, b) => VAL[b[0]] - VAL[a[0]]).map(([t, n]) => (n === 1 ? `${w[1]} ${NAME[t]}` : `${w[n] || n} ${NAME[t]}s`));
  return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0];
}
// "wins Black's knight on h5" or, when it's a trade, "wins a knight and a bishop for a rook"
function gain(t, owner) {
  if (t.lost && t.lost.length) return `material, coming out ${amount(t.net)} ahead`;
  return pieces(t.won, owner);
}
function adv(cp, mate) {
  if (mate != null) return mate > 0 ? 'on track for a forced mate' : 'facing a forced mate';
  const p = Math.round(Math.abs(cp) / 50) / 2;
  if (p < 0.5) return 'about level';
  const n = p === 0.5 ? 'half a pawn' : p === 1 ? 'a pawn' : `${String(Math.floor(p))}${p % 1 ? '½' : ''} pawns`;
  return `about ${n} ${cp > 0 ? 'ahead' : 'behind'}`;
}
const povCp = (p, c) => (p.cp != null ? (c === 'w' ? p.cp : -p.cp) : 0);
const povMate = (p, c) => (p.mate != null ? (c === 'w' ? p.mate : -p.mate) : null);

// What a single move does on the board, in words: captures, checks, forks, attacks.
function effect(fen, san, mover) {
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

// Engine "threat": let the mover go again and see what they would win.
function nullFen(fen) { const f = fen.split(' '); f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-'; return f.join(' '); }
async function threatOf(fen, mover, gen) {
  if (new Chess(fen).inCheck() || new Chess(fen).isGameOver()) return { none: true };
  const nf = nullFen(fen);
  try { new Chess(nf); } catch { return { none: true }; }
  const r = await engine.analyse(nf, 12);
  if (!r || gen !== S.gen || !r.best) return { none: true };
  const san = sanOf(nf, r.best);
  if (r.mate != null && r.mate > 0) return { san, mate: r.mate };
  const t = tally(nf, r.pv || [r.best], mover, 5);
  const kingOut = t.line.moves.some((x) => x.piece === 'k' && x.color !== mover);
  const eff = effect(nf, san, mover);
  if (eff && /forking|hitting/.test(eff)) return { san, eff };
  if (!t.line.done) return { none: true };
  if (t.net >= 0.9) return { san, net: t.net, won: t.won.map((x) => ({ ...x })), lost: t.lost.map((x) => ({ ...x })), kingOut };
  return { none: true };
}
function toWhite(r, fen) {
  const sign = fen.split(' ')[1] === 'w' ? 1 : -1;
  const p = { best: r.best, pv: r.pv || [] };
  if (r.mate != null) { p.mate = r.mate * sign; p.winW = p.mate > 0 ? 100 : 0; } else { p.cp = (r.cp || 0) * sign; p.winW = winPct(p.cp); }
  return p;
}
async function deepen(gen) {
  // Pass 1: compare like with like. Search the position after the engine's move at the same depth
  // as the position after the played move, so side-to-move bias can't create false flags.
  const check = [];
  S.grade.forEach((g, i) => { if (g && ['inaccuracy', 'mistake', 'blunder'].includes(g.k)) check.push(i); });
  for (const i of check) {
    if (gen !== S.gen) return;
    const P = S.pos[i - 1], m = S.moves[i - 1];
    if (P.afterBest || !P.best) continue;
    const g = new Chess(m.before);
    try { g.move({ from: P.best.slice(0, 2), to: P.best.slice(2, 4), promotion: P.best[4] }); } catch { continue; }
    const fen = g.fen();
    const t = terminal(fen);
    if (t) P.afterBest = t;
    else { const r = await engine.analyse(fen, S.depth); if (!r || gen !== S.gen) return; P.afterBest = toWhite(r, fen); }
    S.grade[i] = null; grade(); schedule();
  }
  const todo = [];
  S.grade.forEach((g, i) => { if (g && ['inaccuracy', 'mistake', 'blunder'].includes(g.k)) todo.push(i); });
  for (const i of todo) {
    if (gen !== S.gen) return;
    const P = S.pos[i - 1], A = S.pos[i], m = S.moves[i - 1];
    if (P.best && !P.bestThreat) {
      const g = new Chess(m.before); let after = null;
      try { g.move({ from: P.best.slice(0, 2), to: P.best.slice(2, 4), promotion: P.best[4] }); after = g.fen(); } catch { /* ignore */ }
      P.bestThreat = after ? await threatOf(after, m.color, gen) : { none: true };
    }
    if (!A.playedThreat) A.playedThreat = await threatOf(m.after, m.color, gen);
    S.deepDone = todo.indexOf(i) + 1; S.deepTotal = todo.length;
    schedule();
  }
}

// The card: verdict, score in pawns, then the reasons.
function coach(i) {
  const g = S.grade[i], m = S.moves[i - 1], P = S.pos[i - 1], A = S.pos[i];
  const me = m.color, opp = other(me);
  const flagged = ['inaccuracy', 'mistake', 'blunder'].includes(g.k);
  if (!flagged) return { lead: g.text, why: [] };
  const best = sanOf(m.before, P.best);
  const reply = A.pv && A.pv[0] ? sanOf(m.after, A.pv[0]) : '';
  const why = [];

  const R = P.afterBest || P;
  const withBest = best.endsWith('#') ? `${best} was checkmate.` : `With ${best}, ${who(me)} ${vb(me, 'stays', 'stay')} ${adv(povCp(R, me), povMate(R, me))}.`;
  const score = `${withBest} After ${m.san}, ${who(me)} ${vb(me, 'is', 'are')} ${adv(povCp(A, me), povMate(A, me))}.`;

  // 1. What the played move allowed
  const played = tally(m.before, [uciOf(m), ...(A.pv || [])], me, 10);
  const am = povMate(A, me);
  const replyEff = reply ? effect(m.after, reply, opp) : '';
  if (am != null && am < 0 && !(povMate(P, me) < 0)) {
    why.push(`${m.san} lets ${who(opp)} force checkmate in ${-am}, starting with ${reply}.`);
  } else if (/forking|hitting/.test(replyEff)) {
    // A fork or a check that also hits a piece: name the tactic. Counting material along the
    // engine line can stop before the second piece falls and understate the loss (DEF-01).
    why.push(`After ${m.san}, ${who(opp)} ${vb(opp, 'plays', 'play')} ${reply}, ${replyEff}.`);
  } else if (g.reason === 'hang' && played.line.done && played.lost.length) {
    why.push(`After ${m.san}, ${who(opp)} ${vb(opp, 'plays', 'play')} ${reply} and ${vb(opp, 'wins', 'win')} ${played.won.length ? `material, coming out ${amount(-played.net)} ahead` : pieces(played.lost, whose(me))}.`);
  } else if (reply) {
    const eff = replyEff;
    const bt0 = P.bestThreat;
    const quiet = A.playedThreat && A.playedThreat.none && bt0 && (bt0.won || bt0.mate || bt0.eff);
    why.push(quiet ? `${m.san} doesn’t threaten anything, so ${who(opp)} ${vb(opp, 'gets', 'get')} a free move: ${reply}${eff ? ', ' + eff : ''}.` : `After ${m.san}, ${who(opp)} ${vb(opp, 'plays', 'play')} ${reply}${eff ? ', ' + eff : ''}.`);
  }

  // 2. What the better move would have done
  const pm = povMate(P, me);
  const bt = P.bestThreat;
  const bestT = tally(m.before, P.pv || [], me);
  if (pm != null && pm > 0) {
    why.push(`${best} starts a forced checkmate in ${pm}: ${playLine(m.before, P.pv, me, 6, false).sans.join(' ')}.`);
  } else if (bestT.line.done && bestT.net >= 0.9 && bestT.won.length) {
    why.push(bestT.lost.length
      ? `${best} wins material by force (${bestT.line.sans.slice(0, 3).join(' ')}), leaving ${who(me)} ${amount(bestT.net)} up.`
      : (() => { let k = 0; bestT.line.moves.slice(0, 5).forEach((x, j) => { if (x.captured) k = j; }); const ln = bestT.line.sans.slice(0, k + 1); return `${best} wins ${pieces(bestT.won, whose(opp))}${ln.length > 1 ? ` by force: ${ln.join(' ')}` : ''}.`; })());
  } else if (bt && bt.mate) {
    why.push(`${best} threatens checkmate with ${bt.san}.`);
  } else if (bt && (bt.won || bt.eff)) {
    why.push(bt.eff ? `${best} threatens ${bt.san}, ${bt.eff}.` : `${best} threatens ${bt.san}, which wins ${gain({ won: bt.won, lost: bt.lost || [], net: bt.net || 1 }, whose(opp))}${bt.kingOut ? ` and drags ${whose(opp)} king into the open` : ''}.`);
  } else {
    const eff = effect(m.before, best, me);
    if (eff) why.push(`${best} is stronger, ${eff}.`);
    // A forced mate on either side is never "about position".
    else if (![P, A, R].some((p) => p.mate != null) && !why.some((w) => /, (taking|attacking|with|castling|pulling)| wins? /.test(w))) why.push('The difference is about position, not a tactic. Tap the moves below to see the engine’s plan.');
  }
  if (bt && (bt.won || bt.mate || bt.eff) && !(bestT.net >= 0.9 && bestT.won.length) && !(pm != null && pm > 0)) {
    const ans = P.pv && P.pv[1] ? playLine(m.before, P.pv.slice(0, 2), me, 2, false).sans[1] : '';
    if (ans) { const e2 = effect(playLine(m.before, [P.best], me, 1, false).fens[0], ans, opp); why.push(`${cap1(whose(opp))} best answer is ${ans}${e2 ? ', ' + e2 : ''}${(() => { const r = P.afterBest || P; const up = povMate(r, me) > 0 || povCp(r, me) >= 50; const level = Math.abs(povCp(r, me)) < 50 && r.mate == null; return up ? `, so ${who(me)} ${vb(me, 'keeps', 'keep')} the upper hand` : level ? `, and the game stays level` : `, which limits the damage`; })()}.`); }
  }
  if (!bt && !S.engineError) why.push('Working out the threats…');
  return { lead: `${best} was better.`, score, why };
}

/* --------------------------------------------------------------- render */
let raf = 0;
function schedule() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; renderAll(); }); }

function renderAll() {
  if (!S.fens.length) return;
  renderMeta(); renderBoard(); renderPlayers(); renderNow(); renderSummary(); renderMoments(); renderCardButton(); renderMoves(); drawGraph();
}

function curFen() { return S.line ? S.line.fens[S.line.idx] : S.fens[S.ply]; }

function renderMeta() {
  const h = S.headers;
  const parts = [`${h.White || 'White'} vs ${h.Black || 'Black'}`];
  if (h.Result && h.Result !== '*') parts.push(h.Result.replace('1/2-1/2', '½–½'));
  if (h.Event && h.Event !== '?') parts.push(h.Event);
  $('#meta').textContent = parts.join(' · ');
}

const PIECES = (() => {
  const W = '#fff', B = '#1a1a1a', K = '#000', L = '#f2f2f2';
  const g = (fill, inner, body) => `<g fill="${fill}" stroke="${K}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body(inner)}</g>`;
  const p = (f) => `<path d="M22.5 9c-2.21 0-4 1.79-4 4 0 .89.29 1.71.78 2.38C17.33 16.5 16 18.59 16 21c0 2.03.94 3.84 2.41 5.03C15.41 27.09 11 31.58 11 39.5h23c0-7.92-4.41-12.41-7.41-13.47 1.47-1.19 2.41-3 2.41-5.03 0-2.41-1.33-4.5-3.28-5.62.49-.67.78-1.49.78-2.38 0-2.21-1.79-4-4-4z" fill="${f}" stroke="${K}" stroke-width="1.5"/>`;
  const rW = g(W, K, () => `<path d="M9 39h27v-3H9v3zM12 36v-4h21v4H12zM11 14V9h4v2h5V9h5v2h5V9h4v5" stroke-linecap="butt"/><path d="M34 14l-3 3H14l-3-3"/><path d="M31 17v12.5H14V17" stroke-linecap="butt" stroke-linejoin="miter"/><path d="M31 29.5l1.5 2.5h-20l1.5-2.5"/><path d="M11 14h23" fill="none" stroke-linejoin="miter"/>`);
  const rB = g(B, L, (i) => `<path d="M9 39h27v-3H9v3zM12.5 32l1.5-2.5h17l1.5 2.5h-20zM12 36v-4h21v4H12z" stroke-linecap="butt"/><path d="M14 29.5v-13h17v13H14z" stroke-linecap="butt" stroke-linejoin="miter"/><path d="M14 16.5L11 14h23l-3 2.5H14zM11 14V9h4v2h5V9h5v2h5V9h4v5H11z" stroke-linecap="butt"/><path d="M12 35.5h21M13 31.5h19M14 29.5h17M14 16.5h17M11 14h23" fill="none" stroke="${i}" stroke-width="1" stroke-linejoin="miter"/>`);
  const n = (f, i, black) => `<g fill="none" stroke="${K}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21" fill="${f}"/><path d="M24 18c.38 2.91-5.55 7.37-8 9-3 2-2.82 4.34-5 4-1.042-.94 1.41-3.04 0-3-1 0 .19 1.23-1 2-1 0-4.003 1-4-4 0-2 6-12 6-12s1.89-1.9 2-3.5c-.73-.994-.5-2-.5-3 1-1 3 2.5 3 2.5h2s.78-1.992 2.5-3c1 0 1 3 1 3" fill="${f}"/><path d="M9.5 25.5a.5.5 0 1 1-1 0 .5.5 0 1 1 1 0zm5.433-9.75a.5 1.5 30 1 1-.866-.5.5 1.5 30 1 1 .866.5z" fill="${i}" stroke="${i}"/>${black ? `<path d="M24.55 10.4l-.45 1.45.5.15c3.15 1 5.65 2.49 7.9 6.75S35.75 29.06 35.25 39l-.05.5h2.25l.05-.5c.5-10.06-.88-16.85-3.25-21.34-2.37-4.49-5.79-6.64-9.19-7.16l-.51-.1z" fill="${i}" stroke="none"/>` : ''}</g>`;
  const b = (f, i) => `<g fill="none" stroke="${K}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><g fill="${f}" stroke-linecap="butt"><path d="M9 36c3.39-.97 10.11.43 13.5-2 3.39 2.43 10.11 1.03 13.5 2 0 0 1.65.54 3 2-.68.97-1.65.99-3 .5-3.39-.97-10.11.46-13.5-1-3.39 1.46-10.11.03-13.5 1-1.354.49-2.323.47-3-.5 1.354-1.94 3-2 3-2z"/><path d="M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z"/><path d="M25 8a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z"/></g><path d="M17.5 26h10M15 30h15m-7.5-14.5v5M20 18h5" stroke="${i}" stroke-linejoin="miter"/></g>`;
  const q = (f, i) => `<g fill="${f}" stroke="${K}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0zM24.5 7.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0zM41 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0zM16 8.5a2 2 0 1 1-4 0 2 2 0 1 1 4 0zM33 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0z"/><path d="M9 26c8.5-1.5 21-1.5 27 0l2-12-7 11V11l-5.5 13.5-3-15-3 15-5.5-14V25L7 14l2 12zM9 26c0 2 1.5 2 2.5 4 1 1.5 1 1 .5 3.5-1.5 1-1.5 2.5-1.5 2.5-1.5 1.5.5 2.5.5 2.5 6.5 1 16.5 1 23 0 0 0 1.5-1 0-2.5 0 0 .5-1.5-1-2.5-.5-2.5-.5-2 .5-3.5 1-2 2.5-2 2.5-4-8.5-1.5-18.5-1.5-27 0z" stroke-linecap="butt"/><path d="M11.5 30c3.5-1 18.5-1 22 0M12 33.5c6-1 15-1 21 0" fill="none" stroke="${i}"/></g>`;
  const k = (f, i, black) => `<g fill="none" stroke="${K}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22.5 11.63V6M20 8h5" stroke-linejoin="miter"/><path d="M22.5 25s4.5-7.5 3-10.5c0 0-1-2.5-3-2.5s-3 2.5-3 2.5c-1.5 3 3 10.5 3 10.5" fill="${f}" stroke-linecap="butt" stroke-linejoin="miter"/><path d="M11.5 37c5.5 3.5 15.5 3.5 21 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-3.5-7.5-13-10.5-16-4-3 6 5 10 5 10V37z" fill="${f}"/>${black ? `<path d="M32 29.5s8.5-4 6.03-9.65C34.15 14 25 18 22.5 24.5l.01 2.1-.01-2.1C20 18 9.906 14 6.997 19.85c-2.497 5.65 4.853 9 4.853 9" stroke="${i}"/>` : ''}<path d="M11.5 30c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0m-21 3.5c5.5-3 15.5-3 21 0" stroke="${i}"/></g>`;
  const sym = (id, body) => `<symbol id="${id}" viewBox="0 0 45 45">${body}</symbol>`;
  return sym('wp', p(W)) + sym('bp', p(B)) + sym('wr', rW) + sym('br', rB) + sym('wn', n(W, K)) + sym('bn', n(B, L, true)) +
    sym('wb', b(W, K)) + sym('bb', b(B, L)) + sym('wq', q(W, K)) + sym('bq', q(B, L)) + sym('wk', k(W, K)) + sym('bk', k(B, L, true));
})();

function xy(sq, flip = S.flip) {
  const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
  const col = flip ? 7 - f : f, row = flip ? r : 7 - r;
  return { x: col * 100, y: row * 100 };
}
function arrow(from, to, color, opacity = 0.85, flip = S.flip) {
  const a = xy(from, flip), b = xy(to, flip);
  const ax = a.x + 50, ay = a.y + 50, bx = b.x + 50, by = b.y + 50;
  const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
  if (L < 1) return '';
  const ux = dx / L, uy = dy / L, px = -uy, py = ux;
  const sw = 7.5, hw = 21, hl = 34;
  const tx = bx - ux * 6, ty = by - uy * 6, bxx = tx - ux * hl, byy = ty - uy * hl;
  const sx = ax + ux * 18, sy = ay + uy * 18;
  const pts = [[sx + px * sw, sy + py * sw], [bxx + px * sw, byy + py * sw], [bxx + px * hw, byy + py * hw], [tx, ty], [bxx - px * hw, byy - py * hw], [bxx - px * sw, byy - py * sw], [sx - px * sw, sy - py * sw]];
  return `<polygon points="${pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')}" fill="${color}" opacity="${opacity}"/>`;
}

function renderBoard() {
  const fen = curFen();
  const g = new Chess(fen);
  const board = g.board();
  let sq = '', pcs = '', hl = '', arr = '', marks = '';
  let last = null, gr = null, bestU = null;
  if (S.line) {
    last = S.line.idx > 0 ? S.line.moves[S.line.idx - 1] : null;
  } else if (S.ply > 0) {
    last = S.moves[S.ply - 1]; gr = S.grade[S.ply];
    const P = S.pos[S.ply - 1];
    if (P && P.best && gr && ['inaccuracy', 'mistake', 'blunder'].includes(gr.k)) bestU = P.best;
  }
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const name = String.fromCharCode(97 + f) + (8 - r);
    const { x, y } = xy(name);
    const light = (r + f) % 2 === 0;
    sq += `<rect x="${x}" y="${y}" width="100" height="100" fill="var(${light ? '--sqL' : '--sqD'})"/>`;
    const p = board[r][f];
    if (p) pcs += `<use href="#${p.color}${p.type}" x="${x + 3}" y="${y + 3}" width="94" height="94"/>`;
    if ((S.flip ? f === 7 : f === 0)) sq += `<text x="${x + 6}" y="${y + 20}" font-size="17" font-weight="600" fill="var(${light ? '--coordL' : '--coordD'})">${8 - r}</text>`;
    if ((S.flip ? r === 0 : r === 7)) sq += `<text x="${x + 92}" y="${y + 94}" font-size="17" font-weight="600" text-anchor="end" fill="var(${light ? '--coordL' : '--coordD'})">${name[0]}</text>`;
  }
  if (last) {
    const c = S.line ? 'var(--best)' : gr && gr.k !== 'good' && gr.k !== 'forced' ? COLOR[gr.k] : '#f5c542';
    for (const s of [last.from, last.to]) { const { x, y } = xy(s); hl += `<rect x="${x}" y="${y}" width="100" height="100" fill="${c}" opacity="${s === last.to ? 0.5 : 0.32}"/>`; }
    if (gr && SYM[gr.k] && !S.line) {
      const { x, y } = xy(last.to);
      const cx = Math.min(x + 88, 776), cy = Math.max(y + 12, 24);
      marks += `<g><circle cx="${cx}" cy="${cy}" r="21" fill="${COLOR[gr.k]}" stroke="#fff" stroke-width="3"/><text x="${cx}" y="${cy + 7}" text-anchor="middle" font-size="${gr.k === 'best' ? 21 : 19}" font-weight="800" fill="${gr.k === 'inaccuracy' ? '#241a00' : '#fff'}">${SYM[gr.k]}</text></g>`;
    }
  }
  if (g.inCheck()) {
    const kingSq = findKing(board, g.turn());
    if (kingSq) { const { x, y } = xy(kingSq); hl += `<circle cx="${x + 50}" cy="${y + 50}" r="48" fill="url(#chk)"/>`; }
  }
  if (bestU) arr += arrow(bestU.slice(0, 2), bestU.slice(2, 4), 'var(--best)', 0.8);
  if (!S.line && S.showBest && S.pos[S.ply] && S.pos[S.ply].best) {
    const nb = S.pos[S.ply].best; arr += arrow(nb.slice(0, 2), nb.slice(2, 4), '#2f7fd8', 0.7);
  }
  $('#board').innerHTML = `<defs>${PIECES}<radialGradient id="chk"><stop offset="0" stop-color="#ff3b30" stop-opacity=".9"/><stop offset="1" stop-color="#ff3b30" stop-opacity="0"/></radialGradient></defs>${sq}${hl}${pcs}${arr}${marks}`;
  $('#board').setAttribute('aria-label', S.line ? `Engine line, position after ${S.line.sans.slice(0, S.line.idx).join(' ') || 'start'}` : S.ply ? `Board after ${moveLabel(S.ply)}` : 'Starting position');
  $('#stage').classList.toggle('flipped', S.flip);

  const p = S.line ? null : S.pos[S.ply];
  $('#evalFill').style.height = (p ? p.winW : 50) + '%';
  $('#evalText').innerHTML = p ? `Eval <b>${evalText(p)}</b> · ${p.over ? 'game over' : standing(p.winW).replace('The position is roughly equal', 'equal')}` : S.line ? 'Engine line' : S.engineError ? 'Engine unavailable' : 'Eval — analysing';
  $('#plyText').textContent = S.line ? `line ${S.line.idx} / ${S.line.sans.length}` : S.ply ? `move ${moveNum(S.ply)} of ${moveNum(S.moves.length)}` : 'start';
  $('#bFirst').disabled = $('#bPrev').disabled = !S.line && S.ply === 0;
  $('#bNext').disabled = $('#bLast').disabled = S.line ? S.line.idx >= S.line.sans.length : S.ply >= S.moves.length;
}
function findKing(board, c) {
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) { const p = board[r][f]; if (p && p.type === 'k' && p.color === c) return String.fromCharCode(97 + f) + (8 - r); }
  return null;
}

function sideAcc(c) {
  const a = [];
  S.grade.forEach((g, i) => { if (g && S.moves[i - 1].color === c) a.push(g.acc); });
  return a.length ? Math.round(a.reduce((s, v) => s + v, 0) / a.length) : null;
}
const done = () => !S.analysing && S.pos.every(Boolean);

function renderPlayers() {
  const fen = curFen(), m = material(fen);
  const one = (c) => {
    const name = S.headers[c === 'w' ? 'White' : 'Black'] || sideName(c);
    const elo = S.headers[c === 'w' ? 'WhiteElo' : 'BlackElo'];
    const diff = c === 'w' ? m.w - m.b : m.b - m.w;
    const acc = done() ? sideAcc(c) : null;
    return `<span class="dot" style="background:${c === 'w' ? '#fff' : '#1a1a1a'}"></span><span class="name">${esc(name)}</span>${elo && elo !== '?' ? `<span class="elo">${esc(elo)}</span>` : ''}${isMe(c) && name !== 'You' ? '<span class="you">You</span>' : ''}${diff > 0 ? `<span class="mat">+${diff}</span>` : ''}${acc != null ? `<span class="acc">${acc} accuracy</span>` : ''}`;
  };
  $('#pTop').innerHTML = one(S.flip ? 'w' : 'b');
  $('#pBot').innerHTML = one(S.flip ? 'b' : 'w');
}

function sidePrompt() {
  if (S.sideKnown || !S.fens.length) return '';
  const h = S.headers;
  return `<div class="ask"><b>Which side were you?</b><span>So the coaching talks to you, not your opponent.</span>
    <div class="row"><button class="btn" data-side="w"><span class="dot" style="background:#fff"></span>${esc(h.White || 'White')}</button>
    <button class="btn" data-side="b"><span class="dot" style="background:#1a1a1a"></span>${esc(h.Black || 'Black')}</button></div></div>`;
}
function renderNow() {
  const el = $('#now');
  renderNowInner(el);
  // Ask first on the start screen; on a move, the explanation comes before the question.
  if (!S.sideKnown && !S.line) el.insertAdjacentHTML(S.ply ? 'beforeend' : 'afterbegin', sidePrompt());
}
function renderNowInner(el) {
  const total = S.fens.length, n = S.pos.filter(Boolean).length;
  const prog = S.analysing ? `<div class="progress" aria-hidden="true"><i style="width:${(n / total * 100).toFixed(1)}%"></i></div><div class="status">Analysing with Stockfish · ${n} of ${total} positions</div>` : '';
  if (S.engineError) {
    el.innerHTML = `<h2>Engine unavailable</h2><p>This browser couldn't start the analysis engine. You can still step through the game; move grades need the engine.</p>`;
    return;
  }
  if (S.line) {
    const L = S.line;
    el.innerHTML = `<h2>${esc(L.title)} <span class="badge line">Engine line</span></h2>
      <p>${L.idx ? `After ${esc(L.sans.slice(0, L.idx).join(' '))}.` : 'Step through the engine’s line with the arrows.'}</p>
      <div class="better"><div class="pv">${L.sans.map((s, j) => `<button data-li="${j + 1}" class="${j + 1 === L.idx ? 'on' : ''}">${esc(s)}</button>`).join('')}</div>
      <div><button class="btn" id="backGame">Back to the game</button></div></div>`;
    return;
  }
  if (S.ply === 0) {
    const h = S.headers;
    el.innerHTML = `<h2>${esc(h.White || 'White')} vs ${esc(h.Black || 'Black')}</h2>
      <p>${S.analysing ? 'Stockfish is grading every move. You can start stepping through now — grades appear as each position finishes.' : `${S.moves.length} moves analysed. Start with the key moments, or step through with the arrows.`}</p>
      ${S.isSample ? '<p class="samplenote">Sample: your London System game from earlier.</p>' : ''}${prog}`;
    return;
  }
  const g = S.grade[S.ply];
  const m = S.moves[S.ply - 1];
  if (!g) {
    el.innerHTML = `<h2>${esc(moveLabel(S.ply))} <span class="badge pending">Analysing…</span></h2><p>${sideName(m.color)} plays ${NAME[m.piece]} ${m.from}–${m.to}${m.captured ? `, taking the ${NAME[m.captured]}` : ''}.</p>${prog}`;
    return;
  }
  const P = S.pos[S.ply - 1];
  const flagged = ['inaccuracy', 'mistake', 'blunder'].includes(g.k);
  let better = '';
  if (P && P.pv && P.pv.length && g.k !== 'best' && g.k !== 'forced' && !new Chess(m.after).isCheckmate()) {
    const line = playLine(m.before, P.pv, m.color, 8, false);
    better = `<div class="better"><span class="lbl">${flagged ? 'Better was' : 'Engine line'}</span><div class="pv">${line.sans.map((s, j) => `<button data-pv="${j + 1}">${esc(s)}</button>`).join('')}</div></div>`;
  }
  const c = coach(S.ply);
  el.innerHTML = `<h2>${esc(moveLabel(S.ply))} <span class="badge ${g.k}">${LABEL[g.k]}${SYM[g.k] && g.k !== 'best' ? ' ' + SYM[g.k] : ''}</span></h2>
    <p class="lead">${esc(c.lead)}</p>
    ${c.why.length ? `<h4>Why</h4><ul class="why">${c.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    ${c.score ? `<p class="score">${esc(c.score)}</p>` : ''}
    ${flagged && RULE[g.reason] ? `<p class="rule">${RULE[g.reason]}</p>` : ''}${flagged && S.api && S.api.feedback ? reportButton(S.ply) : ''}${better}${prog}`;
}

function counts(c) {
  const o = { inaccuracy: 0, mistake: 0, blunder: 0, best: 0 };
  S.grade.forEach((g, i) => { if (g && S.moves[i - 1].color === c && o[g.k] != null) o[g.k]++; });
  return o;
}
function focus(c) {
  const errs = S.grade.filter((g, i) => g && S.moves[i - 1].color === c && ['inaccuracy', 'mistake', 'blunder'].includes(g.k));
  if (!errs.length) return { t: 'Clean game', d: 'No inaccuracies or worse. Look at the engine line on your "Good" moves to find small improvements.' };
  const by = {};
  errs.forEach((g) => { by[g.reason] = (by[g.reason] || 0) + 1; });
  const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0];
  const n = top[1], tot = errs.length;
  const of = n === tot ? (tot === 1 ? 'Your one' : `All ${tot} of your`) : `${n} of your ${tot}`;
  const map = {
    hang: ['Blunder check', `${of} ${pl(tot, 'error')} gave away material. Before each move, ask what your opponent can capture or check next.`],
    allowsMate: ['King safety', `${of} ${pl(tot, 'error')} allowed a forced mate. Count the defenders around your king before you move them away.`],
    missedWin: ['Tactics', `${n === 1 ? 'Once' : n + ' times'} you missed a move that won material. Look at checks and captures first on every turn.`],
    missedMate: ['Finishing', `You missed a forced mate ${n === 1 ? 'once' : n + ' times'}. When the enemy king is exposed, calculate every check.`],
    positional: ['Quiet moves', `${n === tot ? 'All' : 'Most'} of your errors (${n} of ${tot}) came from slow moves, not tactics. Compare your move with the engine's in the key moments.`],
  };
  const [t, d] = map[top[0]] || map.positional;
  return { t, d };
}

const pl = (n, one, many) => (n === 1 ? one : many || one + 's');
function renderSummary() {
  const el = $('#summary');
  if (S.engineError) { el.innerHTML = '<h3>Summary</h3><p class="status">Needs the engine.</p>'; return; }
  if (!done()) {
    const n = S.pos.filter(Boolean).length;
    el.innerHTML = `<h3>Summary</h3><p class="status" style="margin:0">Ready when the analysis finishes (${Math.round(n / S.fens.length * 100)}%).</p>`;
    return;
  }
  const block = (c) => {
    const k = counts(c);
    const name = S.headers[c === 'w' ? 'White' : 'Black'] || sideName(c);
    return `<div class="acc"><div class="who">${esc(name)}${isMe(c) && name !== 'You' ? ' (you)' : ''} · ${sideName(c)}</div><div class="big">${sideAcc(c) ?? '—'}</div>
      <div class="counts"><span><b>${k.blunder}</b> ${pl(k.blunder, 'blunder')}</span><span><b>${k.mistake}</b> ${pl(k.mistake, 'mistake')}</span><span><b>${k.inaccuracy}</b> ${pl(k.inaccuracy, 'inaccuracy', 'inaccuracies')}</span></div></div>`;
  };
  const f = focus(S.side);
  el.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:12px"><h3 style="margin:0">Accuracy</h3>
    <div class="row" role="group" aria-label="Which side were you?"><span class="status" style="margin:0">You played</span>
    <button class="btn" data-side="w" aria-pressed="${S.side === 'w'}" style="min-height:36px;${S.side === 'w' ? 'background:var(--ink);color:var(--bg)' : ''}">White</button>
    <button class="btn" data-side="b" aria-pressed="${S.side === 'b'}" style="min-height:36px;${S.side === 'b' ? 'background:var(--ink);color:var(--bg)' : ''}">Black</button></div></div>
    <div class="sumhead">${block(S.side)}${block(S.side === 'w' ? 'b' : 'w')}</div>
    ${S.sideKnown ? `<div class="tip"><b>Work on: ${esc(f.t)}</b>${esc(f.d)}</div>` : ''}`;
}

function renderMoments() {
  const el = $('#moments');
  const list = [];
  S.grade.forEach((g, i) => { if (g && ['mistake', 'blunder'].includes(g.k)) list.push(i); });
  if (list.length < 3) S.grade.forEach((g, i) => { if (g && g.k === 'inaccuracy' && S.moves[i - 1].color === S.side) list.push(i); });
  const top = list.sort((a, b) => S.grade[b].drop - S.grade[a].drop).slice(0, 6).sort((a, b) => a - b);
  if (!top.length) { el.innerHTML = `<p class="status" style="margin:0">${done() ? 'No big swings in this game.' : 'Appears as the analysis runs.'}</p>`; return; }
  el.innerHTML = top.map((i) => {
    const g = S.grade[i], c = S.moves[i - 1].color, me = isMe(c);
    return `<button class="moment" data-ply="${i}"><span class="mark ${g.k}">${SYM[g.k]}</span><span><span class="mv">${esc(moveLabel(i))}</span> <span class="why">${S.sideKnown ? (me ? 'You' : 'Opponent') : sideName(c)} · ${LABEL[g.k].toLowerCase()}</span></span><span class="d ${g.k}">−${Math.round(g.drop)}%</span></button>`;
  }).join('');
}

function renderMoves() {
  const el = $('#moves');
  let h = '';
  const off = S.firstColorOffset;
  const rows = Math.ceil((S.moves.length + off) / 2);
  for (let r = 0; r < rows; r++) {
    h += `<span class="num">${r + S.startMove}.</span>`;
    for (let c = 0; c < 2; c++) {
      const i = r * 2 + c + 1 - off;
      if (i < 1 || i > S.moves.length) { h += '<span style="border-top:1px solid var(--line)"></span>'; continue; }
      const g = S.grade[i];
      const gl = g && SYM[g.k] && g.k !== 'best' ? `<span class="g ${g.k}">${SYM[g.k]}</span>` : '';
      h += `<button data-ply="${i}" class="${i === S.ply && !S.line ? 'on' : ''}" aria-label="${esc(moveLabel(i))}${g ? ', ' + LABEL[g.k] : ''}">${esc(S.moves[i - 1].san)}${gl}</button>`;
    }
  }
  el.innerHTML = h;
  const on = el.querySelector('.on');
  if (on) {
    const top = on.offsetTop - el.offsetTop, bot = top + on.offsetHeight;
    if (top < el.scrollTop) el.scrollTop = top - 8; else if (bot > el.scrollTop + el.clientHeight) el.scrollTop = bot - el.clientHeight + 8;
  }
}

function drawGraph() {
  const box = $('#graph'), s = box.querySelector('svg');
  const W = box.clientWidth, H = box.clientHeight;
  if (!W || !H) return;
  const n = S.fens.length - 1 || 1;
  const X = (i) => (i / n) * W, Y = (w) => H - (w / 100) * H;
  let pts = [];
  S.pos.forEach((p, i) => { if (p) pts.push([X(i), Y(p.winW)]); });
  const area = pts.length ? `M${pts[0][0]},${H} ` + pts.map((p) => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') + ` L${pts[pts.length - 1][0].toFixed(1)},${H} Z` : '';
  let dots = '';
  S.grade.forEach((g, i) => { if (g && ['mistake', 'blunder'].includes(g.k)) dots += `<circle cx="${X(i).toFixed(1)}" cy="${Y(S.pos[i].winW).toFixed(1)}" r="4.5" fill="${COLOR[g.k]}" stroke="var(--card)" stroke-width="2"/>`; });
  const cx = X(S.ply);
  s.setAttribute('viewBox', `0 0 ${W} ${H}`);
  s.innerHTML = `<rect width="${W}" height="${H}" fill="var(--bfill)"/>${area ? `<path d="${area}" fill="var(--wfill)"/>` : ''}<line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#888" stroke-opacity=".5" stroke-dasharray="3 4"/>${dots}<line x1="${cx}" x2="${cx}" y1="0" y2="${H}" stroke="var(--best)" stroke-width="2"/>`;
  box.setAttribute('aria-valuemax', String(S.moves.length));
  box.setAttribute('aria-valuenow', String(S.ply));
  box.setAttribute('aria-valuetext', S.ply ? moveLabel(S.ply) : 'Start');
}

/* ------------------------------------------------------------ navigation */
function go(ply) {
  S.line = null;
  S.ply = Math.max(0, Math.min(S.moves.length, ply));
  renderAll();
  const g = S.grade[S.ply];
  $('#live').textContent = S.ply ? `${moveLabel(S.ply)}${g ? '. ' + LABEL[g.k] + '. ' + coach(S.ply).lead : ''}` : 'Starting position';
}
function step(d) {
  if (S.line) { S.line.idx = Math.max(0, Math.min(S.line.sans.length, S.line.idx + d)); renderAll(); return; }
  go(S.ply + d);
}
function openLine(idx) {
  const m = S.moves[S.ply - 1], P = S.pos[S.ply - 1];
  const L = playLine(m.before, P.pv, m.color, 8, false);
  S.line = { title: `Instead of ${m.san}`, sans: L.sans, fens: [m.before, ...L.fens], moves: L.moves, idx, base: S.ply };
  renderAll();
}

function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 2200); }

function annotatedPgn() {
  const h = S.headers;
  let out = Object.entries(h).filter(([, v]) => v != null).map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`).join('\n');
  out += `\n[Annotator "Debrief Chess · Stockfish 11 depth ${S.depth}"]\n\n`;
  const off = S.firstColorOffset;
  S.moves.forEach((m, j) => {
    const i = j + 1, g = S.grade[i];
    const num = moveNum(i);
    if (m.color === 'w') out += `${num}. `; else if (j === 0) out += `${num}... `;
    out += m.san;
    if (g && NAG[g.k]) { const c = coach(i); out += ` ${NAG[g.k]} {${[c.lead, c.score, ...c.why.filter((w) => !w.endsWith('…'))].filter(Boolean).join(' ').replace(/[{}]/g, '')}}`; }
    out += ' ';
  });
  return out + (h.Result || '*');
}

/* ----------------------------------------------------------------- sheet */
let pending = [];
function openSheet() { $('#sheet').classList.add('open'); $('#err').textContent = ''; hidePicker(); setTimeout(() => (S.api && S.api.import ? $('#uname') : $('#pgnIn')).focus(), 30); }
function closeSheet() { $('#sheet').classList.remove('open'); hidePicker(); $('#newBtn').focus(); }
// Choosing a game is its own step: the list takes over the sheet instead of sharing it with the import form.
let found = null; // the username lookup behind the list: { site, user, label, count }
function showPicker(title, note, rows) {
  $('#sheet').classList.add('picking');
  $('#sheetTitle').textContent = title;
  $('#gamesNote').textContent = note;
  $('#games').innerHTML = rows.map((r, i) => `<button data-game="${i}">${r.side ? `<span class="dot ${r.side}"></span>` : ''}<span class="g-main"><span class="g-name">${esc(r.name)}</span><span class="g-sub">${esc(r.sub.filter(Boolean).join(' · '))}</span></span><span class="g-res">${esc(r.result)}</span></button>`).join('');
  $('#picker').hidden = false;
  $('#perPage').hidden = $('#moreRow').hidden = !found;
  $('#gameScroll').scrollTop = 0;
  $('#sheetTitle').focus();
}
function hidePicker() {
  found = null;
  $('#sheet').classList.remove('picking');
  $('#sheetTitle').textContent = 'Review a game';
  $('#picker').hidden = true; $('#games').innerHTML = '';
}
function gameRow(g, me) {
  const side = String(g.black || '').toLowerCase() === String(me).toLowerCase() ? 'b' : 'w';
  const win = side === 'w' ? '1-0' : '0-1', loss = side === 'w' ? '0-1' : '1-0';
  const d = g.date ? new Date(g.date) : null;
  return {
    side, name: side === 'w' ? g.black : g.white,
    sub: [`As ${sideName(side)}`, cap1(g.speed || ''), d && !isNaN(d) ? d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''],
    result: g.result === win ? 'Won' : g.result === loss ? 'Lost' : g.result === '½-½' ? 'Draw' : '',
  };
}
function submit(text) {
  text = (text || '').trim();
  if (!text) { $('#err').textContent = 'Paste a PGN or choose a file first.'; return; }
  const games = splitGames(text);
  $('#err').textContent = '';
  if (games.length > 1) {
    pending = games;
    showPicker('Pick a game', `This file has ${games.length} games.`, games.map((g) => {
      const tag = (re) => (g.match(re) || [])[1] || '';
      return {
        name: `${tag(/\[White "([^"]*)"/) || 'White'} vs ${tag(/\[Black "([^"]*)"/) || 'Black'}`,
        sub: [tag(/\[(?:UTC)?Date "([^"]*)"/).replace(/[.?]+$/, '')],
        result: tag(/\[Result "([^"]*)"/).replace('1/2-1/2', '½-½').replace('*', ''),
      };
    }));
    return;
  }
  tryLoad(games[0]);
}
function tryLoad(pgn, sample = false) {
  try { loadGame(pgn, { sample }); closeSheet(); toast(sample ? 'Sample game loaded' : 'Game loaded — analysing'); }
  catch (e) { $('#err').textContent = 'Couldn’t read that PGN. ' + (e && e.message ? e.message.replace(/^Error:\s*/, '') : ''); }
}
async function readFile(f) { if (!f) return; const t = await f.text(); $('#pgnIn').value = t; submit(t); }


/* ---------------------------------------------------------- blunder card */
// The player's own blunders and mistakes, costliest first. None on the sample: that isn't the visitor's game.
function cardMoves() {
  if (!S.sideKnown || S.isSample || !S.checked) return [];
  const list = [];
  S.grade.forEach((g, i) => { if (g && ['mistake', 'blunder'].includes(g.k) && S.moves[i - 1].color === S.side) list.push(i); });
  return list.sort((a, b) => S.grade[b].drop - S.grade[a].drop);
}
function renderCardButton() {
  const list = cardMoves();
  $('#cardBtn').hidden = !list.length;
  if (list.length) $('#cardBtn').textContent = `Make a card of my worst ${S.grade[list[0]].k}`;
}
// Whoever sees the card didn't play the game, so its reason names White and Black instead of "you".
function cardReason(i) {
  const known = S.sideKnown;
  S.sideKnown = false;
  try { return coach(i).why[0] || ''; } finally { S.sideKnown = known; }
}
function cardData(i, worst) {
  const g = S.grade[i], m = S.moves[i - 1], P = S.pos[i - 1], flip = m.color === 'b';
  const board = [];
  new Chess(m.after).board().flat().forEach((p) => { if (p) board.push({ id: p.color + p.type, ...xy(p.square, flip) }); });
  return {
    kind: g.k, title: `My ${worst ? 'worst ' : ''}${g.k}, move ${moveNum(i)}`, move: m.san, symbol: SYM[g.k],
    before: Math.round(g.wb), after: Math.round(g.wa), better: `${sanOf(m.before, P.best)} was better`, why: cardReason(i),
    board, pieces: PIECES, arrow: arrow(P.best.slice(0, 2), P.best.slice(2, 4), '#2e9a5b', 0.85, flip), from: xy(m.from, flip), to: xy(m.to, flip),
  };
}
let card = null; // { file, url } of the picture on show
let cardRun = 0;
async function showCard(i) {
  const run = ++cardRun, list = cardMoves(), d = cardData(i, i === list[0]);
  const say = $('#cardNote'), img = $('#cardImg');
  // The picture has to exist before the tap: phones only open the share sheet straight from one.
  $('#cardShare').disabled = $('#cardSave').disabled = true;
  try {
    const blob = await drawCard(d);
    if (run !== cardRun) return;
    if (card) URL.revokeObjectURL(card.url);
    const name = `debrief-chess-${d.kind}-${moveNum(i)}-${S.moves[i - 1].san.replace(/[^\w-]/g, '')}.png`;
    card = { file: new File([blob], name, { type: 'image/png' }), url: URL.createObjectURL(blob) };
    img.src = card.url;
    img.alt = `${d.title}: ${d.move}${d.symbol}. My winning chances fell from ${d.before}% to ${d.after}%. ${d.better}. ${d.why}`;
    say.textContent = 'Sized for a full-screen TikTok post. No player names on it.';
    const canShare = !!(navigator.canShare && navigator.canShare({ files: [card.file] }));
    $('#cardShare').hidden = !canShare;
    $('#cardSave').classList.toggle('primary', !canShare);
    $('#cardShare').disabled = $('#cardSave').disabled = false;
  } catch {
    if (run === cardRun) say.textContent = 'This browser couldn’t draw the card. Try another browser.';
  }
}
function openCard() {
  const list = cardMoves();
  if (!list.length) return;
  $('#cardPick').innerHTML = list.map((i) => `<option value="${i}">${esc(moveLabel(i))} · ${LABEL[S.grade[i].k].toLowerCase()}, −${Math.round(S.grade[i].drop)}%</option>`).join('');
  $('#cardPick').hidden = list.length < 2;
  $('#cardImg').removeAttribute('src'); $('#cardImg').alt = '';
  $('#cardNote').textContent = 'Drawing the card…';
  $('#cardSheet').showModal();
  showCard(list[0]);
}
async function shareCard() {
  try { await navigator.share({ files: [card.file] }); }
  catch (e) { if (e.name !== 'AbortError') $('#cardNote').textContent = 'Sharing didn’t open. Save the image and post it from your photos.'; }
}
function saveCard() {
  const a = document.createElement('a');
  a.href = card.url; a.download = card.file.name;
  document.body.append(a); a.click(); a.remove();
  $('#cardNote').textContent = 'Image saved.';
}

/* ------------------------------------------------- hosted-site features */
// The username import and the "wrong explanation" reports need the site's own /api functions.
// Where they don't exist (claude.ai preview, a plain file server), both stay hidden.
S.api = null;
S.reported = new Set();
const gameKey = () => hash(S.fens.join('|'));
function reportButton(ply) {
  const done = S.reported.has(gameKey() + ':' + ply);
  return `<button class="report" data-report="${ply}" ${done ? 'disabled' : ''}>${done ? 'Reported. Thank you.' : 'This explanation is wrong'}</button>`;
}
async function sendReport(ply) {
  const g = S.grade[ply], m = S.moves[ply - 1], P = S.pos[ply - 1];
  if (!g || !m) return;
  const c = coach(ply);
  const body = {
    v: VERSION, game: gameKey(), ply, move: moveLabel(ply), uci: uciOf(m), fen: m.before, grade: g.k,
    drop: Math.round(g.drop * 10) / 10, depth: S.depth, best: P && P.best, pv: P && (P.pv || []).slice(0, 8),
    text: [c.lead, c.score, ...c.why].filter(Boolean).join(' | '),
  };
  S.reported.add(gameKey() + ':' + ply);
  renderNow();
  try {
    const r = await fetch('/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error();
    toast('Thanks. We use these reports to fix the coaching.');
  } catch {
    S.reported.delete(gameKey() + ':' + ply);
    renderNow();
    toast('Couldn’t send the report. Try again later.');
  }
}
async function detectApi() {
  try {
    const r = await fetch('/api/health', { headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    if (!j || j.ok !== true) return;
    S.api = j.features || {};
    $('#importUser').hidden = !S.api.import;
    const last = store.get('cl:user');
    if (last && last.user) { $('#uname').value = last.user; $('#site').value = last.site === 'lichess' ? 'lichess' : 'chesscom'; }
    renderAll();
  } catch { /* no API on this host */ }
}
const MAX_LOAD = 100; // same cap as /api/games
async function fetchGames({ site, user, label, count }) {
  const r = await fetch(`/api/games?site=${site}&user=${encodeURIComponent(user)}&max=${count}`, { headers: { accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (r.status === 404) throw new Error(`No ${label} player called ${user}. Check the spelling.`);
  if (!r.ok) throw new Error(j.message || `Couldn’t reach ${label} right now. Try again, or paste a PGN instead.`);
  return j;
}
function listFound(j) {
  const me = j.user || found.user, n = j.games.length;
  pending = j.games.map((g) => g.pgn);
  showPicker('Pick a game', `${me}’s last ${n === 1 ? 'game' : n + ' games'} on ${found.label}`, j.games.map((g) => gameRow(g, me)));
  const full = found.count >= MAX_LOAD;
  $('#loadMore').hidden = !j.more || full;
  $('#loadMore').textContent = `Load ${Math.min(+$('#perPage').value, MAX_LOAD - found.count)} more`;
  $('#listEnd').textContent = !j.more ? 'No older games found.' : full ? `That’s the most this list can load. For an older game, go back and paste its PGN.` : '';
}
// Reload the open list with a new total. "more" keeps your place; a new amount starts again from the top.
async function reload(count, more) {
  const look = found, before = $('#games').children.length, top = $('#gameScroll').scrollTop;
  const btn = $('#loadMore'), sel = $('#perPage'), label = btn.textContent;
  $('#err').textContent = '';
  btn.disabled = sel.disabled = true; btn.textContent = 'Loading…';
  try {
    const j = await fetchGames({ ...look, count });
    if (found !== look) return; // went back, closed, or picked a game meanwhile
    look.count = count;
    listFound(j);
    if (more) { $('#gameScroll').scrollTop = top; const next = $('#games').children[before]; if (next) next.focus({ preventScroll: true }); }
  } catch (e) {
    if (found !== look) return;
    btn.textContent = label;
    $('#err').textContent = e.message || 'Something went wrong.';
  } finally {
    btn.disabled = sel.disabled = false;
  }
}
async function findGames() {
  const site = $('#site').value === 'lichess' ? 'lichess' : 'chesscom';
  const user = $('#uname').value.trim();
  const label = site === 'lichess' ? 'Lichess' : 'Chess.com';
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(user)) { $('#err').textContent = 'Enter your username: letters, numbers, hyphens and underscores only.'; return; }
  const btn = $('#findBtn');
  $('#err').textContent = '';
  btn.disabled = true; btn.textContent = 'Finding…';
  try {
    const look = { site, user, label, count: +$('#perPage').value };
    const j = await fetchGames(look);
    store.set('cl:user', { site, user });
    if (!j.games || !j.games.length) { $('#err').textContent = `No recent standard games found for ${user} on ${label}.`; return; }
    store.set('cl:me', j.user || user);
    if (!$('#sheet').classList.contains('open')) return; // closed while the lookup was running
    found = look;
    listFound(j);
  } catch (e) {
    $('#err').textContent = e.message || 'Something went wrong.';
  } finally {
    btn.disabled = false; btn.textContent = 'Find my games';
  }
}
// Tapping a move lower on the page leaves the board or its explanation off screen; bring both back (DEF-06).
function revealMove() {
  const rect = (el) => el.getBoundingClientRect();
  const gap = 12, top = rect($('.top')).bottom + gap;
  const text = rect($('#now .why') || $('#now .lead') || $('#now h2'));
  const board = rect($('#boardwrap'));
  const stacked = innerWidth <= 900;
  const bottom = (stacked ? rect($('.controls')).top : innerHeight) - gap;
  let by;
  if (stacked) {
    if (board.top >= top && text.bottom <= bottom) return;
    // Start at the player's name, then scroll on until the reasons fit, but never past the top of the board.
    by = Math.min(Math.max(rect($('#pTop')).top - top, text.bottom - bottom), board.top - top);
  } else {
    // The board is sticky here, so only the card has to move.
    if (rect($('#now')).top >= top && text.bottom <= bottom) return;
    by = rect($('#now')).top - top;
  }
  scrollBy({ top: by, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/* ---------------------------------------------------------------- events */
{
  $('#bFirst').onclick = () => (S.line ? (S.line.idx = 0, renderAll()) : go(0));
  $('#bPrev').onclick = () => step(-1);
  $('#bNext').onclick = () => step(1);
  $('#bLast').onclick = () => (S.line ? (S.line.idx = S.line.sans.length, renderAll()) : go(S.moves.length));
  $('#bFlip').onclick = () => { S.flip = !S.flip; renderAll(); };
  $('#bestToggle').onclick = (e) => { S.showBest = !S.showBest; e.currentTarget.setAttribute('aria-pressed', S.showBest); e.currentTarget.textContent = S.showBest ? 'Hide engine move' : 'Show engine move'; renderBoard(); };
  $('#depthSel').onchange = (e) => { S.depth = +e.target.value; store.set('cl:depth', S.depth); loadGame(S.pgn, { sample: S.isSample, keepSide: true }); };
  $('#copyBtn').onclick = async () => {
    if (!done()) { toast('Wait for the analysis to finish'); return; }
    try { await navigator.clipboard.writeText(annotatedPgn()); toast('Annotated PGN copied'); } catch { toast('Copy isn’t allowed here'); }
  };
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-ply],[data-pv],[data-li],[data-side],[data-game],[data-report],#backGame');
    if (!t) return;
    if (t.id === 'backGame') { const b = S.line.base; go(b); return; }
    if (t.dataset.report) { sendReport(+t.dataset.report); return; }
    // Check where the tap came from before go() redraws the list and detaches this button.
    if (t.dataset.ply) { const fromList = !!t.closest('#moments, #moves'); go(+t.dataset.ply); if (fromList) revealMove(); }
    else if (t.dataset.pv) openLine(+t.dataset.pv);
    else if (t.dataset.li) { S.line.idx = +t.dataset.li; renderAll(); }
    else if (t.dataset.side) { S.side = t.dataset.side; S.sideKnown = true; S.flip = S.side === 'b'; store.set('cl:me', S.headers[S.side === 'w' ? 'White' : 'Black'] || null); renderAll(); }
    else if (t.dataset.game) tryLoad(pending[+t.dataset.game]);
  });
  document.addEventListener('keydown', (e) => {
    if ($('#cardSheet').open) return; // the dialog handles its own keys
    if ($('#sheet').classList.contains('open')) {
      if (e.key === 'Escape') closeSheet();
      if (e.key === 'Tab') { const f = [...$('#sheet').querySelectorAll('button,textarea,input,select,label.drop')].filter((x) => !x.hidden && x.offsetParent); const a = f[0], z = f[f.length - 1]; if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); } }
      return;
    }
    if (e.target.matches('textarea,input,select')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(S.moves.length);
    else if (e.key === 'Escape' && S.line) go(S.line.base);
    else if (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey) $('#bFlip').click();
    else if (e.key.toLowerCase() === 'b' && !e.metaKey && !e.ctrlKey) $('#bestToggle').click();
  });

  // swipe on the board
  let sx = null, sy = null;
  const bw = $('#boardwrap');
  bw.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; });
  bw.addEventListener('pointerup', (e) => {
    if (sx == null) return;
    const dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.4) step(dx < 0 ? 1 : -1);
  });

  // scrub the graph
  const gr = $('#graph');
  const scrub = (e) => { const r = gr.getBoundingClientRect(); go(Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * S.moves.length)); };
  gr.addEventListener('pointerdown', (e) => { gr.setPointerCapture(e.pointerId); scrub(e); });
  gr.addEventListener('pointermove', (e) => { if (gr.hasPointerCapture(e.pointerId)) scrub(e); });
  gr.addEventListener('keydown', (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp' ? 1 : -1); } });
  const ro = new ResizeObserver(() => drawGraph()); ro.observe(gr);

  // sheet
  $('#newBtn').onclick = openSheet;
  $('#findBtn').onclick = findGames;
  $('#uname').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); findGames(); } });
  $('#closeSheet').onclick = closeSheet;
  const per = store.get('cl:per'); if ([20, 25, 50].includes(per)) $('#perPage').value = String(per);
  $('#perPage').onchange = (e) => { store.set('cl:per', +e.target.value); reload(+e.target.value, false); };
  $('#loadMore').onclick = () => reload(Math.min(MAX_LOAD, found.count + +$('#perPage').value), true);
  $('#pickBack').onclick = () => { $('#err').textContent = ''; hidePicker(); (S.api && S.api.import ? $('#uname') : $('#pgnIn')).focus(); };
  $('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
  $('#goBtn').onclick = () => submit($('#pgnIn').value);
  $('#sampleBtn').onclick = () => tryLoad(SAMPLE, true);
  $('#file').onchange = (e) => readFile(e.target.files[0]);
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => readFile(e.dataTransfer.files[0]));
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#file').click(); } });
  drop.tabIndex = 0;

  // blunder card
  $('#cardBtn').onclick = openCard;
  $('#cardPick').onchange = (e) => showCard(+e.target.value);
  $('#cardShare').onclick = shareCard;
  $('#cardSave').onclick = saveCard;
  $('#cardClose').onclick = () => $('#cardSheet').close();
  $('#cardSheet').addEventListener('click', (e) => { if (e.target.id === 'cardSheet') e.target.close(); });

  // start
  detectApi();
  const d = store.get('cl:depth'); if ([12, 16, 20].includes(d)) { S.depth = d; $('#depthSel').value = String(d); }
  const last = store.get('cl:last');
  try { if (last && last.pgn) loadGame(last.pgn, { sample: last.sample }); else loadGame(SAMPLE, { sample: true }); }
  catch { loadGame(SAMPLE, { sample: true }); }
}
