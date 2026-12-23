import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryD1 } from './mocks.mjs';
import * as api from '../functions/api/usage.js';
import { initUsage } from '../src/usage.js';

const SITE = 'https://debriefchess.com';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 musical_ly TikTok';
const post = (env, body, headers = {}) => api.onRequestPost({ env, request: new Request(SITE + '/api/usage', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { origin: SITE, 'user-agent': PHONE, ...headers } }) });
const read = (env, q = '', token = 'key') => api.onRequestGet({ env, request: new Request(SITE + '/api/usage' + q, { headers: { authorization: 'Bearer ' + token } }) });

test('usage: adds up per day and event, and stores nothing else', async () => {
  const env = { USAGE: memoryD1(), ADMIN_TOKEN: 'key' };
  for (const event of ['visit_new', 'visit_back', 'visit_back', 'game']) assert.equal((await post(env, { event, user: 'secret' })).status, 204);
  const rows = env.USAGE._db.prepare('SELECT * FROM usage ORDER BY event').all().map((r) => ({ ...r }));
  assert.deepEqual(rows.map((r) => [r.event, r.n]), [['game', 1], ['visit_back', 2], ['visit_new', 1]]);
  assert.deepEqual(Object.keys(rows[0]), ['day', 'event', 'n']);
  const j = await (await read(env)).json();
  assert.equal(j.days.length, 1, 'days before counting began are left out');
  assert.deepEqual(j.days[0], { day: j.today, visit_new: 1, visit_back: 2, game: 1, review: 0 });
});

test('usage: turns away bots, other sites and unknown events', async () => {
  const env = { USAGE: memoryD1() }, event = 'game';
  assert.equal((await post(env, { event }, { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' })).status, 403);
  assert.equal((await post(env, { event }, { 'user-agent': 'curl/8.0' })).status, 403);
  assert.equal((await post(env, { event }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(env, { event: 'other' })).status, 400);
  assert.equal((await post(env, 'null')).status, 400);
  assert.equal((await post(env, 'junk')).status, 400);
  assert.equal(env.USAGE._db.prepare('SELECT COUNT(*) AS c FROM usage').get().c, 0);
  assert.equal((await post({}, { event })).status, 503);
});

test('usage: stops at the daily cap', async () => {
  const env = { USAGE: memoryD1(), ADMIN_TOKEN: 'key' };
  await post(env, { event: 'game' });
  env.USAGE._db.exec('UPDATE usage SET n = 9999');
  await post(env, { event: 'game' }); await post(env, { event: 'game' });
  assert.equal((await (await read(env)).json()).days[0].game, 10000);
});

test('usage: totals are owner only, fill quiet days and respect the range', async () => {
  const env = { USAGE: memoryD1(), ADMIN_TOKEN: 'key' };
  assert.equal((await read(env, '', 'nope')).status, 403);
  assert.equal((await read({ USAGE: env.USAGE }, '', '')).status, 403);
  assert.deepEqual((await (await read(env)).json()).days, []);
  const { today } = await (await read(env)).json();
  const ago = (n) => new Date(Date.parse(today) - n * 864e5).toISOString().slice(0, 10);
  env.USAGE._db.prepare("INSERT INTO usage VALUES (?, 'review', 4), (?, 'review', 2)").run(ago(9), ago(2));
  assert.deepEqual((await (await read(env, '?days=7')).json()).days.map((d) => d.review), [0, 0, 2, 0, 0, 0, 0]);
  assert.equal((await (await read(env, '?days=9999')).json()).days.length, 10);
});

function browser(data = {}) {
  const sent = [], clock = { day: '2026-12-23' };
  const store = { get: (k) => (k in data ? structuredClone(data[k]) : null), set: (k, v) => { data[k] = v; } };
  const open = () => initUsage({ store, send: (e) => sent.push(e), today: () => clock.day });
  return { data, sent, clock, open };
}

test('counting: nothing is sent until a person does something', () => {
  const b = browser(), u = b.open();
  u.game('a'); u.review('a');
  assert.deepEqual(b.sent, []);
  u.active(); u.active();
  assert.deepEqual(b.sent.sort(), ['game', 'review', 'visit_new']);
});

test('counting: one visit a day, returning on a later day, including in a tab left open', () => {
  const b = browser();
  b.open().active(); b.open().active();
  assert.deepEqual(b.sent, ['visit_new']);
  b.clock.day = '2026-12-24';
  const u = b.open(); u.active();
  b.clock.day = '2026-12-25'; u.active();
  assert.deepEqual(b.sent, ['visit_new', 'visit_back', 'visit_back']);
  const old = browser({ 'cl:last': { pgn: 'x' } }); old.open().active();
  assert.deepEqual(old.sent, ['visit_back'], 'someone who used the site before counting began');
});

test('counting: each game and review once, restored games never, owner never', () => {
  const b = browser(), u = b.open(); u.active(); b.sent.length = 0;
  u.game('a'); u.game('a'); u.review('a'); u.review('a');
  u.game('old', true); u.review('old', true); u.game('old');
  assert.deepEqual(b.sent, ['game', 'review']);
  const me = browser({ 'cl:nocount': true }), v = me.open();
  v.game('a'); v.active(); v.review('a');
  assert.deepEqual(me.sent, []);
});
