// The shareable "my worst blunder" picture: 1080 × 1920, drawn on a canvas in the browser.
// TikTok covers the edges of a full-screen post, so everything that matters stays between
// y 240 and 1540, and left of x 880 from y 780 down, where the like and comment buttons sit.
// The bar on the right repeats the winning chances in the headline, so those buttons may cover it.
const W = 1080, H = 1920;
const X = 65, FULL = 950, BOARD = 800, TOP = 588;
const C = { bg: '#111213', ink: '#f1f1ef', muted: '#a2a3a9', bar: '#2b2c30', sqL: '#ecdfc7', sqD: '#a8815d', green: '#2e9a5b', greenText: '#5fd08d', blunder: '#d23b2f', blunderText: '#ff8f85', mistake: '#e2701d', mistakeText: '#f5a066' };
const FACE = 'Geist, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const font = (weight, size) => `${weight} ${size}px ${FACE}`;

function wrap(ctx, text, width) {
  const lines = [''];
  for (const word of text.split(' ')) {
    const next = lines[lines.length - 1] ? `${lines[lines.length - 1]} ${word}` : word;
    if (ctx.measureText(next).width <= width || !lines[lines.length - 1]) lines[lines.length - 1] = next;
    else lines.push(word);
  }
  return lines;
}
// Largest size, up to `size`, at which the text fits the width.
function fit(ctx, text, weight, size, width) {
  ctx.font = font(weight, size);
  const w = ctx.measureText(text).width;
  if (w > width) ctx.font = font(weight, Math.floor(size * width / w));
}
async function picture(svg) {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await img.decode();
  return img;
}

// d: { kind, title, move, symbol, before, after, better, why, board, pieces, arrow, from, to, badge }
//   board: [{ id, x, y }] and from/to/badge: { x, y } in the 800-unit board space, already turned to the player's side.
export async function drawCard(d) {
  if (document.fonts) await Promise.all([400, 600, 700].map((w) => document.fonts.load(`${w} 40px Geist`))).catch(() => {});
  const red = C[d.kind], redText = C[d.kind + 'Text'];
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = 'alphabetic';
  const say = (text, x, y, color) => { ctx.fillStyle = color; ctx.fillText(text, x, y); };

  // brand
  ctx.fillStyle = C.ink; ctx.beginPath(); ctx.roundRect(X, 244, 40, 40, 11); ctx.fill();
  ctx.fillStyle = C.bg; ctx.fillRect(X + 8, 252, 12, 12); ctx.fillRect(X + 20, 264, 12, 12);
  ctx.font = font(600, 34); say('debriefchess.com', X + 54, 276, C.ink);

  // the move, and what it cost
  ctx.font = font(600, 50); say(d.title, X, 354, C.muted);
  fit(ctx, d.move + d.symbol, 700, 144, FULL);
  say(d.move, X, 488, C.ink); say(d.symbol, X + ctx.measureText(d.move).width, 488, redText);
  fit(ctx, `My winning chances fell from ${d.before}% to ${d.after}%`, 600, 42, FULL);
  say(`My winning chances fell from ${d.before}% to ${d.after}%`, X, 556, C.ink);

  // board
  const squares = [];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) squares.push(`<rect x="${f * 100}" y="${r * 100}" width="100" height="100" fill="${(r + f) % 2 ? C.sqD : C.sqL}"/>`);
  const mark = (s, o) => `<rect x="${s.x}" y="${s.y}" width="100" height="100" fill="${red}" opacity="${o}"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${BOARD}" height="${BOARD}" viewBox="0 0 800 800"><defs>${d.pieces}</defs>${squares.join('')}${mark(d.from, 0.4)}${mark(d.to, 0.6)}${d.board.map((p) => `<use href="#${p.id}" x="${p.x + 3}" y="${p.y + 3}" width="94" height="94"/>`).join('')}${d.arrow}</svg>`;
  const img = await picture(svg);
  ctx.save(); ctx.beginPath(); ctx.roundRect(X, TOP, BOARD, BOARD, 14); ctx.clip(); ctx.drawImage(img, X, TOP, BOARD, BOARD); ctx.restore();
  const k = BOARD / 800, bx = X + Math.min(d.to.x + 88, 768) * k, by = TOP + Math.max(d.to.y + 12, 32) * k;
  ctx.beginPath(); ctx.arc(bx, by, 29, 0, 7); ctx.fillStyle = red; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.stroke();
  ctx.font = font(700, 30); ctx.textAlign = 'center'; say(d.symbol, bx, by + 11, '#fff'); ctx.textAlign = 'left';

  // the site's winning-chances bar, with the part this move threw away in red
  const barX = X + BOARD + 34, barW = 66, level = (p) => TOP + BOARD * (1 - p / 100);
  ctx.save(); ctx.beginPath(); ctx.roundRect(barX, TOP, barW, BOARD, 14); ctx.clip();
  ctx.fillStyle = C.bar; ctx.fillRect(barX, TOP, barW, BOARD);
  ctx.fillStyle = red; ctx.fillRect(barX, level(d.before), barW, level(d.after) - level(d.before));
  ctx.fillStyle = C.ink; ctx.fillRect(barX, level(d.after), barW, TOP + BOARD - level(d.after));
  ctx.restore();

  // the better move, then one reason
  ctx.font = font(700, 44); say(d.better, X, 1450, C.greenText);
  if (d.why) {
    let size = 34, lines;
    do { ctx.font = font(400, size); lines = wrap(ctx, d.why, BOARD); } while (lines.length > 2 && --size >= 28);
    // Even out the lines so the last one isn't a single word.
    for (let w = BOARD - 20; w > BOARD / 2; w -= 20) { const l = wrap(ctx, d.why, w); if (l.length > lines.length) break; lines = l; }
    lines.forEach((l, i) => say(l, X, 1500 + i * Math.round(size * 1.28), C.ink));
  }
  ctx.font = font(400, 22); say('Chess pieces by Colin M.L. Burnett, CC BY-SA 3.0', X, 1884, C.muted);
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('No picture'))), 'image/png'));
}
