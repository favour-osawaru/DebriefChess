import { Chess } from 'chess.js';
import { NAME, RULE, uciOf, sideName, material, playLine, sanOf, amount, standing, parse, terminal, hash, gradeMove, other, cap1, tally, pieces, adv, povCp, povMate, effect as effectOn, toWhite } from './core.js';
import { Engine } from './engine.js';
import { initTraining } from './training.js';
import { PIECES, xy as boardXY, arrow as boardArrow } from './board.js';
import { drawCard } from './card.js';
import { initUsage } from './usage.js';
import { spoken, positionHTML, say, paint } from './a11y.js';

/* ------------------------------------------------------------------ data */
const SAMPLE = `[Event "Casual game"]
[White "You"]
[Black "Opponent"]
[WhiteElo "1140"]
[Result "1-0"]

1. d4 e6 2. Bf4 Nf6 3. e3 Bb4+ 4. Nd2 a5 5. Nf3 a4 6. a3 Be7 7. Bd3 b6 8. O-O Bb7 9. c3 h6 10. Qc2 g5 11. Bg3 Nh5 12. Ne4 Nxg3 13. Nxg3 Rg8 14. Bh7 Rg7 15. Nh5 Bf8 16. Nxg7+ Bxg7 17. Be4 d5 18. Bd3 Nd7 19. Rfe1 f5 20. Nd2 h5 21. c4 g4 22. cxd5 Bxd5 23. Bc4 h4 24. Bxd5 exd5 25. Qxf5 g3 26. fxg3 hxg3 27. h3 Qe7 28. Qxd5 Rb8 29. Rac1 Rc8 30. Rc6 Qf7 31. Qxf7+ Kxf7 32. Rf1+ Kg8 33. Re6 Nf6 34. Ne4 Kf7 35. Ng5+ Kg6 36. Ne4 Kf7 37. Ng5+ Kg6 38. h4 b5 39. e4 c5 40. e5 cxd4 41. exf6 Bxf6 42. Rexf6+ Kh5 43. Ne4 Kxh4 44. Rh6+ Kg4 45. Rg6+ Kh5 46. Rg5+ Kh6 47. Rf6+ Kh7 48. Rxg3 Rc1+ 49. Kh2 Rc8 50. Rf5 Rc6 51. Rh5+ Rh6 52. Nf6+ Kh8 53. Rxh6# 1-0`;

const VERSION = '1.0.0';
const LABEL = { best: 'Best', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder', forced: 'Only move' };
const SYM = { inaccuracy: '?!', mistake: '?', blunder: '??', best: '✓' };
const NAG = { inaccuracy: '$6', mistake: '$2', blunder: '$4' };
const COLOR = { best: 'var(--best)', good: 'var(--good)', inaccuracy: 'var(--inacc)', mistake: 'var(--mist)', blunder: 'var(--blund)', forced: 'var(--forced)' };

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

/* ----------------------------------------------------------------- usage */
const usage = initUsage({
  store,
  today: () => new Date().toLocaleDateString('en-CA'),
  send(event) {
    fetch('/api/usage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event }), keepalive: true }).catch(() => { /* a missed count is fine */ });
  },
});
if (!navigator.webdriver) {
  for (const t of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(t, (e) => { if (e.isTrusted) usage.active(); }, { capture: true, passive: true });
}

/* ---------------------------------------------------------------- engine */
let engine = null;
function engineFailed() { S.engineError = true; S.analysing = false; renderAll(); }
if (typeof QA !== 'undefined' && QA) window.__S = S;

/* --------------------------------------------------------------- helpers */
const moveNum = (i) => Math.ceil((i + S.firstColorOffset) / 2) + S.startMove - 1;
// A move as it's read aloud: "Move 5, White, knight to f3".
const moveWords = (i) => { const m = S.moves[i - 1]; return `Move ${moveNum(i)}, ${sideName(m.color)}, ${spoken(m.san)}`; };
const moveLabel = (i) => { const m = S.moves[i - 1]; const n = moveNum(i); return `${n}${m.color === 'w' ? '.' : '…'} ${m.san}`; };

function evalText(p, short) {
  if (!p) return '—';
  if (p.over) return p.over;
  if (p.mate != null) return (p.mate > 0 ? '' : '−') + '#' + Math.abs(p.mate);
  const v = p.cp / 100;
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(short ? 1 : 2).replace(/\.?0+$/, (x) => (short ? x : '')) ;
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

function loadGame(pgn, { sample = false, keepSide = false, restored = false } = {}) {
  const { moves, headers } = parse(pgn);
  S.gen++;
  if (engine) engine.stop();
  S.pgn = pgn; S.headers = headers; S.moves = moves; S.isSample = sample; S.restored = restored;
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
  if (!sample) usage.game(gameKey(), restored);
  renderAll();
  analyse(S.gen);
}

/* -------------------------------------------------------------- analysis */
async function analyse(gen) {
  const key = 'cl:i:' + S.depth + ':' + hash(S.fens.join('|'));
  const cached = store.get(key);
  if (cached && cached.length === S.fens.length) {
    S.pos = cached; S.analysing = false; S.checked = true; countReview(S.restored); grade(); renderAll(); return;
  }
  if (!engine) engine = new Engine(engineFailed);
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
  countReview();
  store.set(key, S.pos);
  renderAll();
  if (!onTraining()) { const n = keyMoments().length; say(`Analysis finished. ${n ? `${n} key ${pl(n, 'moment')} found.` : 'No big swings in this game.'}`); }
}

function countReview(quiet) { if (!S.isSample) usage.review(gameKey(), quiet); }

function grade() {
  for (let i = 1; i < S.fens.length; i++) {
    if (S.grade[i] || !S.pos[i - 1] || !S.pos[i]) continue;
    S.grade[i] = gradeMove(S.pos[i - 1], S.pos[i], S.moves[i - 1], i);
  }
}


/* -------------------------------------------- plain-English "why" coach */
const isMe = (c) => S.sideKnown && c === S.side;
const who = (c) => (isMe(c) ? 'you' : sideName(c));
const whose = (c) => (isMe(c) ? 'your' : sideName(c) + '’s');
const vb = (c, third, base) => (isMe(c) ? base : third);

// "wins Black's knight on h5" or, when it's a trade, "wins a knight and a bishop for a rook"
function gain(t, owner) {
  if (t.lost && t.lost.length) return `material, coming out ${amount(t.net)} ahead`;
  return pieces(t.won, owner);
}
const effect = (fen, san, mover) => effectOn(fen, san, mover, whose);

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
  renderMeta(); renderBoard(); renderPlayers(); renderNow(); renderSummary(); renderMoments(); renderCardButton(); renderMoves(); renderPosition(); drawGraph();
  if (S.unread === S.ply && S.grade[S.ply] && !S.line) { S.unread = 0; say(verdict(S.ply)); } // graded while they were waiting on it
}

function curFen() { return S.line ? S.line.fens[S.line.idx] : S.fens[S.ply]; }

function renderMeta() {
  const h = S.headers;
  const parts = [`${h.White || 'White'} vs ${h.Black || 'Black'}`];
  if (h.Result && h.Result !== '*') parts.push(h.Result.replace('1/2-1/2', '½–½'));
  if (h.Event && h.Event !== '?') parts.push(h.Event);
  $('#meta').textContent = parts.join(' · ');
}

const xy = (sq, flip = S.flip) => boardXY(sq, flip);
const arrow = (from, to, color, opacity = 0.85, flip = S.flip) => boardArrow(from, to, color, opacity, flip);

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
  $('#board').setAttribute('aria-label', S.line ? `Board, engine line after ${spoken(S.line.sans.slice(0, S.line.idx).join(', ')) || 'the start'}` : S.ply ? `Board after ${moveWords(S.ply)}` : 'Board, starting position');
  $('#stage').classList.toggle('flipped', S.flip);

  const p = S.line ? null : S.pos[S.ply];
  $('#evalFill').style.height = (p ? p.winW : 50) + '%';
  $('#evalText').innerHTML = p ? `Eval <b>${evalText(p)}</b> · ${p.over ? 'game over' : standing(p.winW).replace('The position is roughly equal', 'equal')}` : S.line ? 'Engine line' : S.engineError ? 'Engine unavailable' : 'Eval — analysing';
  $('#plyText').textContent = S.line ? `line ${S.line.idx} / ${S.line.sans.length}` : S.ply ? `move ${moveNum(S.ply)} of ${moveNum(S.moves.length)}` : 'start';
  // Marked, not disabled: disabling the button someone is on would throw their keyboard back to the top of the page.
  const off = (ids, on) => ids.forEach((id) => $(id).setAttribute('aria-disabled', on));
  off(['#bFirst', '#bPrev'], !S.line && S.ply === 0);
  off(['#bNext', '#bLast'], S.line ? S.line.idx >= S.line.sans.length : S.ply >= S.moves.length);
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
  const ask = S.line ? '' : sidePrompt(), html = nowHTML();
  // Ask first on the start screen; on a move, the explanation comes before the question.
  paint($('#nowBody'), S.ply ? html + ask : ask + html);
  // Kept apart from the explanation, so progress ticks never redraw what someone is reading.
  paint($('#nowProgress'), progressHTML());
}
function progressHTML() {
  if (!S.analysing || S.line || S.engineError) return '';
  const total = S.fens.length, n = S.pos.filter(Boolean).length;
  return `<div class="progress" aria-hidden="true"><i style="width:${(n / total * 100).toFixed(1)}%"></i></div><div class="status">Analysing with Stockfish · ${n} of ${total} positions</div>`;
}
function nowHTML() {
  if (S.engineError) {
    return `<h2>Engine unavailable</h2><p>This browser couldn't start the analysis engine. You can still step through the game; move grades need the engine.</p>`;
  }
  if (S.line) {
    const L = S.line;
    return `<h2>${esc(L.title)} <span class="badge line">Engine line</span></h2>
      <p>${L.idx ? `After ${esc(L.sans.slice(0, L.idx).join(' '))}.` : 'Step through the engine’s line with the arrows.'}</p>
      <div class="better"><div class="pv">${L.sans.map((s, j) => `<button data-li="${j + 1}" class="${j + 1 === L.idx ? 'on' : ''}"${j + 1 === L.idx ? ' aria-current="true"' : ''}>${esc(s)}</button>`).join('')}</div>
      <div><button class="btn" id="backGame">Back to the game</button></div></div>`;
  }
  if (S.ply === 0) {
    const h = S.headers;
    return `<h2>${esc(h.White || 'White')} vs ${esc(h.Black || 'Black')}</h2>
      <p>${S.analysing ? 'Stockfish is grading every move. You can start stepping through now — grades appear as each position finishes.' : `${S.moves.length} moves analysed. Start with the key moments, or step through with the arrows.`}</p>
      ${S.isSample ? '<p class="samplenote">Sample: your London System game from earlier.</p>' : ''}`;
  }
  const g = S.grade[S.ply];
  const m = S.moves[S.ply - 1];
  if (!g) {
    return `<h2>${esc(moveLabel(S.ply))} <span class="badge pending">Analysing…</span></h2><p>${sideName(m.color)} plays ${NAME[m.piece]} ${m.from}–${m.to}${m.captured ? `, taking the ${NAME[m.captured]}` : ''}.</p>`;
  }
  const P = S.pos[S.ply - 1];
  const flagged = ['inaccuracy', 'mistake', 'blunder'].includes(g.k);
  let better = '';
  if (P && P.pv && P.pv.length && g.k !== 'best' && g.k !== 'forced' && !new Chess(m.after).isCheckmate()) {
    const line = playLine(m.before, P.pv, m.color, 8, false);
    better = `<div class="better"><span class="lbl">${flagged ? 'Better was' : 'Engine line'}</span><div class="pv">${line.sans.map((s, j) => `<button data-pv="${j + 1}">${esc(s)}</button>`).join('')}</div></div>`;
  }
  const c = coach(S.ply);
  return `<h2>${esc(moveLabel(S.ply))} <span class="badge ${g.k}">${LABEL[g.k]}${SYM[g.k] && g.k !== 'best' ? ` <span aria-hidden="true">${SYM[g.k]}</span>` : ''}</span></h2>
    <p class="lead">${esc(c.lead)}</p>
    ${c.why.length ? `<h3>Why</h3><ul class="why">${c.why.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    ${c.score ? `<p class="score">${esc(c.score)}</p>` : ''}
    ${flagged && RULE[g.reason] ? `<p class="rule">${RULE[g.reason]}</p>` : ''}${flagged && S.api && S.api.feedback ? reportButton(S.ply) : ''}${better}`;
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
  if (S.engineError) { paint(el, '<h3>Summary</h3><p class="status">Needs the engine.</p>'); return; }
  if (!done()) {
    const n = S.pos.filter(Boolean).length;
    paint(el, `<h3>Summary</h3><p class="status" style="margin:0">Ready when the analysis finishes (${Math.round(n / S.fens.length * 100)}%).</p>`);
    return;
  }
  const block = (c) => {
    const k = counts(c);
    const name = S.headers[c === 'w' ? 'White' : 'Black'] || sideName(c);
    return `<div class="acc"><div class="who">${esc(name)}${isMe(c) && name !== 'You' ? ' (you)' : ''} · ${sideName(c)}</div><div class="big">${sideAcc(c) ?? '—'}</div>
      <div class="counts"><span><b>${k.blunder}</b> ${pl(k.blunder, 'blunder')}</span><span><b>${k.mistake}</b> ${pl(k.mistake, 'mistake')}</span><span><b>${k.inaccuracy}</b> ${pl(k.inaccuracy, 'inaccuracy', 'inaccuracies')}</span></div></div>`;
  };
  const f = focus(S.side);
  paint(el, `<div class="row" style="justify-content:space-between;margin-bottom:12px"><h3 style="margin:0">Accuracy</h3>
    <div class="row" role="group" aria-label="Which side were you?"><span class="status" style="margin:0">You played</span>
    <button class="btn" data-side="w" aria-pressed="${S.side === 'w'}" style="min-height:36px;${S.side === 'w' ? 'background:var(--ink);color:var(--bg)' : ''}">White</button>
    <button class="btn" data-side="b" aria-pressed="${S.side === 'b'}" style="min-height:36px;${S.side === 'b' ? 'background:var(--ink);color:var(--bg)' : ''}">Black</button></div></div>
    <div class="sumhead">${block(S.side)}${block(S.side === 'w' ? 'b' : 'w')}</div>
    ${S.sideKnown ? `<div class="tip"><b>Work on: ${esc(f.t)}</b>${esc(f.d)}</div>` : ''}`);
}

function keyMoments() {
  const list = [];
  S.grade.forEach((g, i) => { if (g && ['mistake', 'blunder'].includes(g.k)) list.push(i); });
  if (list.length < 3) S.grade.forEach((g, i) => { if (g && g.k === 'inaccuracy' && S.moves[i - 1].color === S.side) list.push(i); });
  return list.sort((a, b) => S.grade[b].drop - S.grade[a].drop).slice(0, 6).sort((a, b) => a - b);
}
function renderMoments() {
  const el = $('#moments'), top = keyMoments();
  if (!top.length) { paint(el, `<p class="status" style="margin:0">${done() ? 'No big swings in this game.' : 'Appears as the analysis runs.'}</p>`); return; }
  paint(el, top.map((i) => {
    const g = S.grade[i], c = S.moves[i - 1].color, me = isMe(c);
    return `<button class="moment" data-ply="${i}"><span class="mark ${g.k}" aria-hidden="true">${SYM[g.k]}</span><span><span class="mv">${esc(moveLabel(i))}</span> <span class="why">${S.sideKnown ? (me ? 'You' : 'Opponent') : sideName(c)} · ${LABEL[g.k].toLowerCase()}</span></span><span class="d ${g.k}"><span aria-hidden="true">−${Math.round(g.drop)}%</span><span class="sr">, winning chances down ${Math.round(g.drop)}%</span></span></button>`;
  }).join(''));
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
      h += `<button data-ply="${i}" class="${i === S.ply && !S.line ? 'on' : ''}" tabindex="${i === (S.ply || 1) ? 0 : -1}"${i === S.ply && !S.line ? ' aria-current="true"' : ''} aria-label="${esc(moveLabel(i))}, ${sideName(S.moves[i - 1].color)}, ${esc(spoken(S.moves[i - 1].san))}${g ? ', ' + LABEL[g.k] : ''}">${esc(S.moves[i - 1].san)}${gl}</button>`;
    }
  }
  paint(el, h);
  const on = el.querySelector('.on');
  if (on) {
    const top = on.offsetTop - el.offsetTop, bot = top + on.offsetHeight;
    if (top < el.scrollTop) el.scrollTop = top - 8; else if (bot > el.scrollTop + el.clientHeight) el.scrollTop = bot - el.clientHeight + 8;
  }
}

function renderPosition() { paint($('#position'), positionHTML(curFen())); }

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
  S.grade.forEach((g, i) => { if (g && ['mistake', 'blunder'].includes(g.k)) {
    // Round for a mistake, diamond for a blunder, so the two don't depend on telling orange from red.
    const x = X(i), y = Y(S.pos[i].winW), look = `fill="${COLOR[g.k]}" stroke="var(--card)" stroke-width="2"`;
    dots += g.k === 'mistake' ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" ${look}/>` : `<path d="M${x.toFixed(1)} ${(y - 7).toFixed(1)}l7 7-7 7-7-7z" ${look}/>`;
  } });
  const cx = X(S.ply);
  s.setAttribute('viewBox', `0 0 ${W} ${H}`);
  s.innerHTML = `<rect width="${W}" height="${H}" fill="var(--bfill)"/>${area ? `<path d="${area}" fill="var(--wfill)"/>` : ''}<line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#888" stroke-opacity=".5" stroke-dasharray="3 4"/>${dots}<line x1="${cx}" x2="${cx}" y1="0" y2="${H}" stroke="var(--best)" stroke-width="2"/>`;
  box.setAttribute('aria-valuemax', String(S.moves.length));
  box.setAttribute('aria-valuenow', String(S.ply));
  box.setAttribute('aria-valuetext', (S.ply ? moveWords(S.ply) : 'Start') + (S.pos[S.ply] ? `. White’s winning chances ${Math.round(S.pos[S.ply].winW)}%` : ''));
}

/* ------------------------------------------------------------ navigation */
function go(ply) {
  S.line = null;
  S.ply = Math.max(0, Math.min(S.moves.length, ply));
  renderAll();
  S.unread = S.ply && !S.grade[S.ply] ? S.ply : 0;
  say(S.ply ? `${moveWords(S.ply)}.${S.unread ? '' : ' ' + verdict(S.ply)}` : 'Starting position.');
}
// The grade and the main reason, for reading aloud.
function verdict(i) {
  const c = coach(i), why = c.why.find((w) => !w.endsWith('…'));
  return [LABEL[S.grade[i].k] + '.', c.lead, why].filter(Boolean).join(' ');
}
function sayLine() {
  const L = S.line, p = L.idx ? spoken(L.sans[L.idx - 1]) : 'start';
  say(`Engine line, ${L.idx ? `move ${L.idx} of ${L.sans.length}, ${sideName(L.moves[L.idx - 1].color)}, ${p}` : p}.`);
}
function step(d) {
  if (S.line) { S.line.idx = Math.max(0, Math.min(S.line.sans.length, S.line.idx + d)); renderAll(); sayLine(); return; }
  go(S.ply + d);
}
function openLine(idx) {
  const m = S.moves[S.ply - 1], P = S.pos[S.ply - 1];
  const L = playLine(m.before, P.pv, m.color, 8, false);
  S.line = { title: `Instead of ${m.san}`, sans: L.sans, fens: [m.before, ...L.fens], moves: L.moves, idx, base: S.ply };
  renderAll(); sayLine();
  if ($('#nowBody').contains(document.activeElement)) document.activeElement.scrollIntoView({ block: 'nearest' }); // the card just changed height under the pinned controls
}

function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 5000); }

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
const behindSheet = (on) => document.querySelectorAll('.top, main, .foot, .skips').forEach((el) => { el.inert = on; });
function openSheet() { $('#sheet').classList.add('open'); behindSheet(true); $('#err').textContent = ''; hidePicker(); setTimeout(() => (S.api && S.api.import ? $('#uname') : $('#pgnIn')).focus(), 30); }
function closeSheet() { $('#sheet').classList.remove('open'); behindSheet(false); hidePicker(); $('#newBtn').focus(); }
// Choosing a game is its own step: the list takes over the sheet instead of sharing it with the import form.
let found = null; // the username lookup behind the list: { site, user, label, count }
function showPicker(title, note, rows) {
  $('#sheet').classList.add('picking');
  $('#sheetTitle').textContent = title;
  $('#gamesNote').textContent = note;
  $('#games').innerHTML = rows.map((r, i) => `<button data-game="${i}">${r.side ? `<span class="dot ${r.side}" aria-hidden="true"></span>` : ''}<span class="g-main"><span class="g-name">${esc(r.name)}</span><span class="sr">, </span><span class="g-sub">${esc(r.sub.filter(Boolean).join(' · '))}</span></span><span class="sr">, </span><span class="g-res">${esc(r.result)}</span></button>`).join('');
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
  $('#pgnIn').removeAttribute('aria-invalid');
  if (!text) { fieldError('#pgnIn', 'Paste a PGN or choose a file first.'); return; }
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
  try { loadGame(pgn, { sample }); closeSheet(); showReview(); toast(sample ? 'Sample game loaded' : 'Game loaded — analysing'); }
  catch (e) { fieldError('#pgnIn', 'Couldn’t read that PGN. ' + (e && e.message ? e.message.replace(/^Error:\s*/, '') : '')); }
}
// Say what's wrong and put the person on the field to fix.
function fieldError(field, text) {
  $('#err').textContent = text;
  const el = $(field);
  if (!el.offsetParent) return;
  el.setAttribute('aria-invalid', 'true'); el.focus();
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
  } catch { /* no API on this host */ } finally { training.refresh(); }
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
    if (document.activeElement === document.body && $('#sheet').classList.contains('open')) (more && !btn.hidden ? btn : $('#sheetTitle')).focus();
  }
}
async function findGames() {
  const site = $('#site').value === 'lichess' ? 'lichess' : 'chesscom';
  const user = $('#uname').value.trim();
  const label = site === 'lichess' ? 'Lichess' : 'Chess.com';
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(user)) { fieldError('#uname', 'Enter your username: letters, numbers, hyphens and underscores only.'); return; }
  const btn = $('#findBtn');
  $('#err').textContent = ''; $('#uname').removeAttribute('aria-invalid');
  btn.disabled = true; btn.textContent = 'Finding…'; say('Finding your games.');
  try {
    const look = { site, user, label, count: +$('#perPage').value };
    const j = await fetchGames(look);
    store.set('cl:user', { site, user });
    if (!j.games || !j.games.length) { fieldError('#uname', `No recent standard games found for ${user} on ${label}.`); return; }
    store.set('cl:me', j.user || user);
    if (!$('#sheet').classList.contains('open')) return; // closed while the lookup was running
    found = look;
    listFound(j);
  } catch (e) {
    fieldError('#uname', e.message || 'Something went wrong.');
  } finally {
    btn.disabled = false; btn.textContent = 'Find my games';
  }
}
// Tapping a move lower on the page leaves the board or its explanation off screen; bring both back (DEF-06).
function revealMove() {
  const rect = (el) => el.getBoundingClientRect();
  const pinned = (el) => ['fixed', 'sticky'].includes(getComputedStyle(el).position); // neither is, on short or zoomed-in screens
  const gap = 12, top = (pinned($('.top')) ? rect($('.top')).bottom : 0) + gap;
  const text = rect($('#now .why') || $('#now .lead') || $('#now h2'));
  const board = rect($('#boardwrap'));
  const stacked = innerWidth <= 900;
  const bottom = (stacked && pinned($('.controls')) ? rect($('.controls')).top : innerHeight) - gap;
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

/* ----------------------------------------------------------------- views */
// The address decides the screen, so links and the back button work: #training, #solve, anything else is the review.
const onTraining = () => ['#training', '#solve'].includes(location.hash);
function route() {
  const t = onTraining();
  $('.app').hidden = $('#meta').hidden = t; $('#trainView').hidden = !t;
  document.title = t ? 'Debrief Chess — Training' : 'Debrief Chess — Game Review';
  document.querySelectorAll('.tabs a').forEach((a) => { if ((a.hash === '#training') === t) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  $('#skip').setAttribute('href', t ? '#trainView' : '#main');
  if (t) training.show(location.hash); else renderAll();
}
function showReview() { if (onTraining()) location.hash = '#review'; }
const training = initTraining({
  store, esc, toast, say, fetchGames, maxLoad: MAX_LOAD,
  hasImport: () => S.api === null || !!S.api.import,
  openReview(pgn, ply, me) { store.set('cl:me', me); loadGame(pgn); go(ply); location.hash = '#review'; scrollTo(0, 0); },
});

/* ---------------------------------------------------------------- events */
{
  $('#bFirst').onclick = () => (S.line ? (S.line.idx = 0, renderAll(), sayLine()) : go(0));
  $('#bPrev').onclick = () => step(-1);
  $('#bNext').onclick = () => step(1);
  $('#bLast').onclick = () => (S.line ? (S.line.idx = S.line.sans.length, renderAll(), sayLine()) : go(S.moves.length));
  $('#bFlip').onclick = () => { S.flip = !S.flip; renderAll(); say(`${S.flip ? 'Black' : 'White'} at the bottom.`); };
  $('#bestToggle').onclick = (e) => { S.showBest = !S.showBest; e.currentTarget.textContent = S.showBest ? 'Hide engine move' : 'Show engine move'; renderBoard(); const p = S.pos[S.ply]; say(!S.showBest ? 'Engine move hidden.' : p && p.best && !S.line ? `The engine’s move here is ${sanOf(S.fens[S.ply], p.best)}.` : 'No engine move for this position yet.'); };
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
    else if (t.dataset.li) { S.line.idx = +t.dataset.li; renderAll(); sayLine(); }
    else if (t.dataset.side) { S.side = t.dataset.side; S.sideKnown = true; S.flip = S.side === 'b'; store.set('cl:me', S.headers[S.side === 'w' ? 'White' : 'Black'] || null); renderAll(); }
    else if (t.dataset.game) tryLoad(pending[+t.dataset.game]);
  });
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return; // dialogs handle their own keys
    if ($('#sheet').classList.contains('open')) {
      if (e.key === 'Escape') closeSheet();
      if (e.key === 'Tab') { const f = [...$('#sheet').querySelectorAll('button,textarea,input,select')].filter((x) => !x.hidden && x.offsetParent); const a = f[0], z = f[f.length - 1]; if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); } }
      return;
    }
    if (onTraining() || e.target.matches('textarea,input,select')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return; // Alt+← is the browser's Back
    const inMoves = !!e.target.closest('#moves');
    if (inMoves && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); if (!S.line) go(Math.max(1, S.ply + (e.key === 'ArrowUp' ? -2 : 2))); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(S.moves.length);
    else if (e.key === 'Escape' && S.line) go(S.line.base);
    else if (store.get('cl:keys') === false) return; // single letters can clash with voice control, so they can be turned off
    else if (e.key.toLowerCase() === 'f') $('#bFlip').click();
    else if (e.key.toLowerCase() === 'b') $('#bestToggle').click();
    else if (e.key.toLowerCase() === 'p') { $('#positionCard').open = true; $('#position').focus(); return; }
    // The move list is one Tab stop; the arrows move through it and take the focus along.
    if (inMoves) { const on = $('#moves .on') || $('#moves button'); if (on) on.focus({ preventScroll: true }); }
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

  // blunder card
  $('#cardBtn').onclick = openCard;
  $('#cardPick').onchange = (e) => showCard(+e.target.value);
  $('#cardShare').onclick = shareCard;
  $('#cardSave').onclick = saveCard;
  $('#cardClose').onclick = () => $('#cardSheet').close();
  $('#cardSheet').addEventListener('click', (e) => { if (e.target.id === 'cardSheet') e.target.close(); });

  // accessibility settings
  const root = document.documentElement, openA11y = () => $('#a11ySheet').showModal();
  document.querySelectorAll('[data-a11y]').forEach((b) => { b.onclick = openA11y; });
  $('#skip').onclick = (e) => { e.preventDefault(); $('main:not([hidden])').focus(); };
  $('#a11yClose').onclick = () => $('#a11ySheet').close();
  $('#a11ySheet').addEventListener('click', (e) => { if (e.target.id === 'a11ySheet') e.target.close(); });
  $('#themeSel').value = root.dataset.theme || '';
  $('#themeSel').onchange = (e) => { const v = e.target.value; store.set('cl:theme', v); if (v) root.dataset.theme = v; else delete root.dataset.theme; };
  $('#contrastBox').checked = root.dataset.contrast === 'more';
  $('#contrastBox').onchange = (e) => { store.set('cl:contrast', e.target.checked); if (e.target.checked) root.dataset.contrast = 'more'; else delete root.dataset.contrast; };
  $('#keysBox').checked = store.get('cl:keys') !== false;
  $('#keysBox').onchange = (e) => store.set('cl:keys', e.target.checked);

  // start
  addEventListener('hashchange', route);
  route();
  detectApi();
  const d = store.get('cl:depth'); if ([12, 16, 20].includes(d)) { S.depth = d; $('#depthSel').value = String(d); }
  const last = store.get('cl:last');
  try { if (last && last.pgn) loadGame(last.pgn, { sample: last.sample, restored: true }); else loadGame(SAMPLE, { sample: true }); }
  catch { loadGame(SAMPLE, { sample: true }); }
}
