// POST /api/usage — adds one to today's count of a visit, a game opened or a review finished.
// GET  /api/usage?days=30 — daily totals; owner only (Authorization: Bearer <ADMIN_TOKEN>).
// Only totals are stored: one row per day and event, with no IP address, cookie, ID, player name or game.
import { sameToken } from './feedback.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export const EVENTS = ['visit_new', 'visit_back', 'game', 'review'];
const TIME_ZONE = 'America/Chicago'; // the owner's day, so "today" on the stats page means their today
const DAILY_CAP = 10000; // per event, so a flood of fake requests can't use up the database's free daily writes
const MAX_DAYS = 90;
const BOT_RE = /bot|crawl|spider|slurp|headless|preview|facebookexternalhit|lighthouse|python|curl|wget|axios|node-fetch|go-http/i;

const dayOf = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const minusDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10);

// Counts come from the site's own page in a real browser. The page also waits for a tap, key or scroll first (src/usage.js).
function fromOurPage(request) {
  const ua = request.headers.get('user-agent') || '';
  return request.headers.get('origin') === new URL(request.url).origin && ua !== '' && !BOT_RE.test(ua);
}

export async function onRequestPost({ request, env }) {
  if (!fromOurPage(request)) return json({ error: 'forbidden' }, 403);
  const raw = await request.text();
  let event;
  try { event = raw.length <= 100 && JSON.parse(raw).event; } catch { /* handled below */ }
  if (!EVENTS.includes(event)) return json({ error: 'bad_event' }, 400);
  if (!env.USAGE) return json({ error: 'storage_not_configured' }, 503);
  await env.USAGE.prepare('INSERT INTO usage (day, event, n) VALUES (?1, ?2, 1) ON CONFLICT (day, event) DO UPDATE SET n = n + 1 WHERE n < ?3')
    .bind(dayOf(Date.now()), event, DAILY_CAP).run();
  return new Response(null, { status: 204 });
}

export async function onRequestGet({ request, env }) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!env.ADMIN_TOKEN || !sameToken(token, env.ADMIN_TOKEN)) return json({ error: 'forbidden' }, 403);
  if (!env.USAGE) return json({ error: 'storage_not_configured' }, 503);

  const asked = parseInt(new URL(request.url).searchParams.get('days'), 10);
  const count = asked > 0 ? Math.min(asked, MAX_DAYS) : 30;
  const today = dayOf(Date.now());
  const from = minusDays(today, count - 1);
  const { since } = (await env.USAGE.prepare('SELECT MIN(day) AS since FROM usage').first()) || {};
  const { results } = await env.USAGE.prepare('SELECT day, event, n FROM usage WHERE day >= ?1').bind(from).all();

  // Newest first. Quiet days are zeros, but days before counting began are left out.
  const days = [];
  for (let i = 0; since && i < count; i++) {
    const day = minusDays(today, i);
    if (day < since) break;
    days.push({ day, ...Object.fromEntries(EVENTS.map((e) => [e, 0])) });
  }
  const byDay = new Map(days.map((d) => [d.day, d]));
  for (const r of results) if (byDay.has(r.day) && EVENTS.includes(r.event)) byDay.get(r.day)[r.event] = r.n;
  return json({ since: since || null, today, days });
}
