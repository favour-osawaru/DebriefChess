// Fake Chess.com / Lichess responses and an in-memory KV namespace, shaped like the real APIs.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const PGN_A = '[Event "Live Chess"]\n[Site "Chess.com"]\n[White "Favour_E"]\n[Black "opp1"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0';
const PGN_B = '[Event "Live Chess"]\n[Site "Chess.com"]\n[White "opp2"]\n[Black "Favour_E"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1';
const PGN_C = '[Event "Rated Blitz game"]\n[Site "https://lichess.org/x"]\n[White "favour_e"]\n[Black "bob"]\n[Result "1/2-1/2"]\n\n1. e4 e5 1/2-1/2';

export const calls = [];
export function installFetch(mode = 'ok') {
  calls.length = 0;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), ua: init.headers && init.headers['user-agent'], accept: init.headers && init.headers.accept });
    const u = String(url);
    if (mode === 'down') return new Response('err', { status: 500 });
    if (mode === 'busy') return new Response('slow down', { status: 429 });
    if (u === 'https://api.chess.com/pub/player/nobody/games/archives') return new Response('{"code":0}', { status: 404 });
    if (u === 'https://api.chess.com/pub/player/favour_e/games/archives')
      return Response.json({ archives: ['https://api.chess.com/pub/player/favour_e/games/2026/10', 'https://api.chess.com/pub/player/favour_e/games/2026/11', 'https://evil.example/steal'] });
    if (u === 'https://api.chess.com/pub/player/favour_e/games/2026/11')
      return Response.json({ games: [
        { url: 'https://www.chess.com/game/live/1', pgn: PGN_A, rules: 'chess', time_class: 'blitz', end_time: 1795000000, white: { username: 'Favour_E' }, black: { username: 'opp1' } },
        { url: 'https://www.chess.com/game/live/2', pgn: PGN_B, rules: 'chess', time_class: 'rapid', end_time: 1795100000, white: { username: 'opp2' }, black: { username: 'Favour_E' } },
        { url: 'https://www.chess.com/game/live/3', pgn: PGN_B, rules: 'chess960', time_class: 'blitz', end_time: 1795200000, white: { username: 'opp3' }, black: { username: 'Favour_E' } },
      ] });
    if (u === 'https://api.chess.com/pub/player/favour_e/games/2026/10')
      return Response.json({ games: [{ url: 'https://www.chess.com/game/live/0', pgn: PGN_A, rules: 'chess', time_class: 'bullet', end_time: 1792000000, white: { username: 'Favour_E' }, black: { username: 'old' } }] });
    if (u.startsWith('https://lichess.org/api/games/user/nobody')) return new Response('', { status: 404 });
    if (u.startsWith('https://lichess.org/api/games/user/favour_e')) {
      const lines = [
        { id: 'abc', variant: 'standard', speed: 'blitz', lastMoveAt: 1795000000000, players: { white: { user: { name: 'Favour_E' } }, black: { user: { name: 'bob' } } }, pgn: PGN_C },
        { id: 'zzz', variant: 'atomic', speed: 'blitz', lastMoveAt: 1794000000000, players: { white: { user: { name: 'Favour_E' } }, black: { user: { name: 'x' } } }, pgn: PGN_C },
        { id: 'def', variant: 'standard', speed: 'rapid', lastMoveAt: 1793000000000, players: { white: { aiLevel: 3 }, black: { user: { name: 'Favour_E' } } }, pgn: PGN_C },
      ];
      return new Response(lines.map((l) => JSON.stringify(l)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    }
    return new Response('unexpected ' + u, { status: 599 });
  };
}

export function memoryKV() {
  const m = new Map();
  return {
    _m: m,
    async put(k, v) { m.set(k, v); },
    async get(k, type) { const v = m.get(k); return v === undefined ? null : type === 'json' ? JSON.parse(v) : v; },
    async list({ prefix = '', limit = 1000 } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, limit).map((name) => ({ name })) }; },
  };
}

// A real SQLite database behind the few D1 calls the site uses.
export function memoryD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const wrap = (sql, args = []) => ({
    bind: (...a) => wrap(sql, a),
    async run() { return db.prepare(sql).run(...args); },
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
  });
  return { _db: db, prepare: (sql) => wrap(sql) };
}
