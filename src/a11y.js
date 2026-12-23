// Helpers for people using a screen reader, a keyboard or voice control, shared by both screens.
import { Chess } from 'chess.js';
import { NAME, sideName } from './core.js';

const LETTER = { N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };
const MOVE = /\b(?:O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][18]=[QRBN]|[a-h][1-8](?=[+#]))[+#]?/g;

// Chess notation as words, for anything read aloud: "Nxf7+" becomes "knight takes f7, check".
export function spoken(text) {
  return String(text).replace(MOVE, (san) => {
    const end = san.endsWith('#') ? ', checkmate' : san.endsWith('+') ? ', check' : '';
    const s = san.replace(/[+#]$/, '');
    if (s === 'O-O') return 'castles kingside' + end;
    if (s === 'O-O-O') return 'castles queenside' + end;
    const [, piece, from, x, to, promo] = s.match(/^([KQRBN]?)([a-h]?[1-8]?)(x?)([a-h][1-8])(?:=([QRBN]))?$/);
    return [LETTER[piece], from && (piece ? `from ${from}` : from), x ? 'takes' : piece ? 'to' : '', to].filter(Boolean).join(' ')
      + (promo ? `, promoting to a ${LETTER[promo]}` : '') + end;
  });
}

const list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

// Where every piece stands, one sentence per side.
export function positionText(fen) {
  const g = new Chess(fen), all = g.board().flat().filter(Boolean);
  const side = (c) => ['k', 'q', 'r', 'b', 'n', 'p'].map((t) => {
    const at = all.filter((p) => p.color === c && p.type === t).map((p) => p.square).sort();
    return at.length ? `${NAME[t]}${at.length > 1 ? 's' : ''} ${list(at)}` : '';
  }).filter(Boolean).join('; ');
  const turn = sideName(g.turn());
  const state = g.isCheckmate() ? `${turn} is checkmated.` : g.isStalemate() ? 'Stalemate.' : `${turn} to move${g.inCheck() ? ', in check' : ''}.`;
  return { white: side('w'), black: side('b'), state };
}
export const positionHTML = (fen) => { const p = positionText(fen); return `<p>${p.state}</p><p><b>White:</b> ${p.white}.</p><p><b>Black:</b> ${p.black}.</p>`; };

// A typed or dictated move: "Nf3", "nf3", "knight takes f7", "g1f3", "castle kingside".
// Returns { from, to, promotion } or { error }.
export function readMove(chess, text) {
  let t = String(text).trim();
  if (!t) return { error: 'Type a move first, for example Nf3.' };
  if (/^(castles?\s*)?(queen\s*-?side|long)(\s*castles?)?$/i.test(t) || /^[o0]-?[o0]-?[o0]$/i.test(t)) t = 'O-O-O';
  else if (/^castles?\s*((king\s*-?side|short))?$/i.test(t) || /^(king\s*-?side|short)(\s*castles?)?$/i.test(t) || /^[o0]-?[o0]$/i.test(t)) t = 'O-O';
  else t = t.replace(/\b(knight|bishop|rook|queen|king)\b/gi, (w) => (w.toLowerCase() === 'knight' ? 'N' : w[0].toUpperCase())).replace(/\bpawn\b/gi, '').replace(/\b(takes|captures|to|from|check|checkmate|mate|promot\w*|equals|a)\b(?!\s*[1-8])/gi, '');
  const bare = (s) => s.replace(/[\s+#x=.,!?-]/gi, '');
  const typed = bare(t), all = chess.moves({ verbose: true });
  const forms = (m) => {
    const p = m.piece === 'p' ? '' : m.piece.toUpperCase(), up = m.promotion ? m.promotion.toUpperCase() : '';
    return [bare(m.san), m.from + m.to + up, p + m.from + m.to + up, p + m.to + up, p + m.to, m.from + m.to];
  };
  // Exact first: "bc4" is a pawn capture and "Bc4" a bishop move. Capitals are ignored only if nothing matches.
  const exact = all.filter((m) => bare(m.san) === typed);
  let hit = exact.length ? exact : all.filter((m) => forms(m).includes(typed));
  if (!hit.length) hit = all.filter((m) => forms(m).some((f) => f.toLowerCase() === typed.toLowerCase()));
  if (!hit.length) return { error: `“${String(text).trim()}” isn’t a legal move here. Try a form like Nf3, exd5 or g1f3.` };
  if (new Set(hit.map((m) => m.from + m.to)).size > 1) return { error: `More than one piece can do that: ${hit.map((m) => m.san).join(' or ')}.` };
  return { from: hit[0].from, to: hit[0].to, promotion: hit.length === 1 ? hit[0].promotion : undefined };
}

/* ------------------------------------------------------------ the page */
// Read a message aloud without moving focus. Emptied first, so the same words twice are still read twice.
let timer = 0;
export function say(text) {
  const el = document.querySelector('#live');
  el.textContent = '';
  clearTimeout(timer);
  timer = setTimeout(() => { el.textContent = spoken(text); }, 60);
}

// Redrawing part of the page removes the control someone is on. Remember it, then put them back on the
// same control, or on the section's heading when it's gone, so they never start again from the top.
const KEYS = ['ply', 'pv', 'li', 'side', 'one', 'train', 'report'];
export function redraw(el, html) {
  const at = document.activeElement, inside = at && at !== el && el.contains(at);
  let find = '';
  if (inside) {
    const k = KEYS.find((x) => at.dataset[x] !== undefined), box = at.closest('details[data-id]');
    if (at.id) find = `#${CSS.escape(at.id)}`;
    else if (k) find = `[data-${k}="${CSS.escape(at.dataset[k])}"]${k === 'pv' ? `,[data-li="${at.dataset[k]}"]` : ''}`;
    else if (box && at.matches('summary')) find = `details[data-id="${CSS.escape(box.dataset.id)}"]>summary`;
  }
  el.innerHTML = html;
  if (!inside) return;
  let to = find && el.querySelector(find);
  if (!to || to.disabled) { to = el.querySelector('h2,h3'); if (to) to.tabIndex = -1; }
  if (to) to.focus({ preventScroll: true });
}
const painted = new WeakMap();
// The same, but leaves the page alone when nothing changed, so a screen reader keeps its place.
export function paint(el, html) {
  if (painted.get(el) === html) return;
  painted.set(el, html);
  redraw(el, html);
}
