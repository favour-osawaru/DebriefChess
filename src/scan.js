// Reads a batch of games with Stockfish in the background, saving each one as it finishes.
import { Chess } from 'chess.js';
import { Engine } from './engine.js';
import { parse, terminal, toWhite, gradeMove, hash } from './core.js';
import { buildRecord } from './patterns.js';

export const SCAN_DEPTH = 12; // fixed, so weeks can be compared with each other

export async function analyseForRecord(engine, game, user, onPos = () => {}, stopped = () => false) {
  const parsed = parse(game.pgn), { moves, headers } = parsed;
  const me = String(user).toLowerCase();
  const side = String(headers.Black || '').toLowerCase() === me ? 'b' : 'w';
  await engine.reset();
  const look = async (fen) => {
    const t = terminal(fen);
    if (t) return t;
    const r = await engine.analyse(fen, SCAN_DEPTH);
    if (!r) throw new Error('engine');
    return toWhite(r, fen);
  };
  const pos = [];
  const fens = [moves[0].before, ...moves.map((m) => m.after)];
  for (const [i, fen] of fens.entries()) {
    if (stopped()) return null;
    pos.push(await look(fen));
    onPos((i + 1) / fens.length);
  }
  // Same check as the review screen: compare with the engine's own move searched equally deep.
  for (const [j, m] of moves.entries()) {
    const P = pos[j];
    if (stopped()) return null;
    if (m.color !== side || !P.best || !['mistake', 'blunder'].includes(gradeMove(P, pos[j + 1], m, j + 1).k)) continue;
    const g = new Chess(m.before);
    try { g.move({ from: P.best.slice(0, 2), to: P.best.slice(2, 4), promotion: P.best[4] }); } catch { continue; }
    P.afterBest = await look(g.fen());
  }
  return buildRecord({ id: gameId(game), date: game.date || null, speed: game.speed || '', side, opp: (side === 'w' ? game.black : game.white) || 'Opponent' }, parsed, pos);
}
export const gameId = (g) => hash(String(g.id || g.pgn));

export class Scan {
  constructor(games, user, { onGame, onSkip = () => {}, onProgress, onEnd }) {
    Object.assign(this, { queue: [...games], total: games.length, user, onGame, onSkip, onProgress, onEnd, done: 0, part: new Map(), stopped: false, skipped: 0 });
    const cores = navigator.hardwareConcurrency || 2;
    this.engines = Array.from({ length: Math.min(cores >= 8 ? 3 : cores >= 4 ? 2 : 1, games.length) }, () => new Engine());
    Promise.all(this.engines.map((e) => this.work(e))).then(() => {
      const failed = !this.stopped && this.engines.every((e) => e.failed);
      this.close(); this.onEnd({ failed, stopped: this.stopped, skipped: this.skipped });
    });
  }
  async work(engine) {
    for (let game; !this.stopped && !engine.failed && (game = this.queue.shift());) {
      let rec = null;
      try { rec = await analyseForRecord(engine, game, this.user, (f) => { this.part.set(engine, f); this.onProgress(this); }, () => this.stopped); }
      catch { if (engine.failed) { this.queue.unshift(game); break; } this.skipped++; this.onSkip(game); } // one unreadable game shouldn't end the scan
      this.part.delete(engine);
      if (this.stopped) return;
      this.done++;
      if (rec) this.onGame(rec);
      this.onProgress(this);
    }
  }
  get fraction() { return (this.done + [...this.part.values()].reduce((a, b) => a + b, 0)) / this.total; }
  stop() { this.stopped = true; this.engines.forEach((e) => e.stop()); }
  close() { this.engines.forEach((e) => e.w && e.w.terminate()); }
}
