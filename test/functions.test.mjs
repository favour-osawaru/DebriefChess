import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFetch, calls, memoryKV } from './mocks.mjs';
import * as games from '../functions/api/games.js';
import * as feedback from '../functions/api/feedback.js';
import * as health from '../functions/api/health.js';

const get = (path) => ({ request: new Request('https://debriefchess.com' + path), env: { CONTACT_EMAIL: 'me@example.com' } });

test('health reports import on, feedback only with storage bound', async () => {
  let j = await (await health.onRequestGet({ env: {} })).json();
  assert.deepEqual(j.features, { import: true, feedback: false });
  j = await (await health.onRequestGet({ env: { FEEDBACK: memoryKV() } })).json();
  assert.equal(j.features.feedback, true);
});

test('games: rejects bad site and bad usernames', async () => {
  installFetch();
  assert.equal((await games.onRequestGet(get('/api/games?site=foo&user=bob'))).status, 400);
  assert.equal((await games.onRequestGet(get('/api/games?site=chesscom&user=../../etc'))).status, 400);
  assert.equal((await games.onRequestGet(get('/api/games?site=chesscom&user=a'))).status, 400);
  assert.equal(calls.length, 0, 'no upstream call for invalid input');
});

test('games: Chess.com newest first, standard chess only, canonical name, safe archive URLs, User-Agent sent', async () => {
  installFetch();
  const r = await games.onRequestGet(get('/api/games?site=chesscom&user=FAVOUR_E'));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'public, max-age=60');
  const j = await r.json();
  assert.equal(j.user, 'Favour_E');
  assert.deepEqual(j.games.map((g) => g.id), ['https://www.chess.com/game/live/2', 'https://www.chess.com/game/live/1', 'https://www.chess.com/game/live/0']);
  assert.equal(j.games[0].result, '0-1');
  assert.ok(!calls.some((c) => c.url.includes('evil.example')), 'never follows non-Chess.com URLs');
  assert.match(calls[0].ua, /^DebriefChess\/1\.0\.0 \(\+https:\/\/debriefchess\.com; contact: me@example\.com\)$/);
});

test('games: unknown players give 404, outages 502, rate limits 503', async () => {
  installFetch();
  assert.equal((await games.onRequestGet(get('/api/games?site=chesscom&user=nobody'))).status, 404);
  assert.equal((await games.onRequestGet(get('/api/games?site=lichess&user=nobody'))).status, 404);
  installFetch('down');
  const down = await games.onRequestGet(get('/api/games?site=chesscom&user=favour_e'));
  assert.equal(down.status, 502);
  assert.match((await down.json()).message, /paste a PGN/);
  installFetch('busy');
  assert.equal((await games.onRequestGet(get('/api/games?site=lichess&user=favour_e'))).status, 503);
});

test('games: Lichess NDJSON, variants dropped, anonymous AI opponent handled', async () => {
  installFetch();
  const j = await (await games.onRequestGet(get('/api/games?site=lichess&user=favour_e'))).json();
  assert.equal(j.user, 'Favour_E');
  assert.deepEqual(j.games.map((g) => g.id), ['abc', 'def']);
  assert.equal(j.games[1].white, 'Anonymous');
  assert.equal(j.games[0].result, '½-½');
  assert.equal(calls[0].accept, 'application/x-ndjson');
});

test('games: max limits the list, looks back through older months, and says whether more exist', async () => {
  installFetch();
  const get1 = async (q) => (await games.onRequestGet(get('/api/games?user=favour_e&' + q))).json();
  let j = await get1('site=chesscom&max=1');
  assert.equal(j.games.length, 1); assert.equal(j.more, true);
  assert.equal(calls.length, 2, 'stops at the first month once it has enough');
  j = await get1('site=chesscom&max=2');
  assert.equal(j.games.length, 2); assert.equal(j.more, true, 'an unread older month counts as more');
  j = await get1('site=chesscom&max=50');
  assert.equal(j.games.length, 3); assert.equal(j.more, false);
  j = await get1('site=lichess&max=1');
  assert.equal(j.games.length, 1); assert.equal(j.more, true);
  installFetch();
  j = await get1('site=lichess&max=9999');
  assert.equal(j.more, false);
  assert.match(calls[0].url, /[?&]max=110&/, 'capped at 100 games');
});

const post = (body, env) => ({ request: new Request('https://debriefchess.com/api/feedback', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), env });
const good = { v: '1.0.0', game: 'abc', ply: 17, move: '9. a3', uci: 'a2a3', fen: 'r1bqkb1r/8/8/8/8/8/8/R3K2R w KQkq - 0 9', grade: 'blunder', drop: 26.4, depth: 16, best: 'c4b3', pv: ['c4b3', 'c7c6', 'not-a-move'], text: 'Bb3 was better.', pgn: 'SHOULD NOT BE STORED', white: 'secret name' };

test('feedback: stores only whitelisted fields, never PGN or names', async () => {
  const kv = memoryKV();
  const r = await feedback.onRequestPost(post(good, { FEEDBACK: kv }));
  assert.equal(r.status, 201);
  const [stored] = [...kv._m.values()].map((v) => JSON.parse(v));
  assert.equal(stored.ply, 17);
  assert.deepEqual(stored.pv, ['c4b3', 'c7c6']);
  assert.equal(stored.pgn, undefined);
  assert.equal(stored.white, undefined);
  assert.ok(stored.at);
});

test('feedback: rejects junk, oversize and missing fields; 503 without storage', async () => {
  const kv = memoryKV();
  assert.equal((await feedback.onRequestPost(post('not json', { FEEDBACK: kv }))).status, 400);
  assert.equal((await feedback.onRequestPost(post({ ...good, ply: 'x' }, { FEEDBACK: kv }))).status, 400);
  assert.equal((await feedback.onRequestPost(post({ v: '1' }, { FEEDBACK: kv }))).status, 400);
  assert.equal((await feedback.onRequestPost(post({ ...good, text: 'x'.repeat(9000) }, { FEEDBACK: kv }))).status, 413);
  assert.equal((await feedback.onRequestPost(post(good, {}))).status, 503);
  assert.equal(kv._m.size, 0);
});

test('feedback: owner-only listing, newest first', async () => {
  const kv = memoryKV();
  await feedback.onRequestPost(post({ ...good, ply: 1 }, { FEEDBACK: kv }));
  await new Promise((r) => setTimeout(r, 5));
  await feedback.onRequestPost(post({ ...good, ply: 2 }, { FEEDBACK: kv }));
  const list = (auth) => feedback.onRequestGet({ request: new Request('https://x/api/feedback', { headers: auth ? { authorization: auth } : {} }), env: { FEEDBACK: kv, ADMIN_TOKEN: 's3cret-token' } });
  assert.equal((await list()).status, 403);
  assert.equal((await list('Bearer wrong-token')).status, 403);
  const j = await (await list('Bearer s3cret-token')).json();
  assert.deepEqual(j.reports.map((r) => r.ply), [2, 1]);
  const noToken = await feedback.onRequestGet({ request: new Request('https://x/api/feedback'), env: { FEEDBACK: kv } });
  assert.equal(noToken.status, 403, 'listing is closed when ADMIN_TOKEN is not set');
});
