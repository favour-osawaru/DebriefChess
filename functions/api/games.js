// GET /api/games?site=chesscom|lichess&user=NAME&max=20
// Fetches the player's most recent standard games (newest first, up to 100) so the browser doesn't have to:
// Chess.com's API can refuse browser requests (CORS), and both sites want a User-Agent that says who is calling.
const VERSION = '1.0.0';

function json(data, status = 200, cache = 'no-store') {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache },
  });
}

const DEFAULT_GAMES = 20;
const MAX_GAMES = 100;
const MAX_MONTHS = 12; // Chess.com serves one month per request; stop looking back after this many
const USER_RE = /^[A-Za-z0-9_-]{2,30}$/;
const ARCHIVE_RE = /^https:\/\/api\.chess\.com\/pub\/player\/[a-z0-9_-]+\/games\/\d{4}\/\d{2}$/;

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const site = url.searchParams.get('site');
  const user = (url.searchParams.get('user') || '').trim();
  if (site !== 'chesscom' && site !== 'lichess') return json({ error: 'bad_site', message: 'site must be chesscom or lichess.' }, 400);
  if (!USER_RE.test(user)) return json({ error: 'bad_user', message: 'Usernames use letters, numbers, hyphens and underscores only.' }, 400);

  const asked = parseInt(url.searchParams.get('max'), 10);
  const max = asked > 0 ? Math.min(asked, MAX_GAMES) : DEFAULT_GAMES;

  const ua = `DebriefChess/${VERSION} (+https://${url.host}; contact: ${env.CONTACT_EMAIL || 'not set'})`;
  const label = site === 'lichess' ? 'Lichess' : 'Chess.com';
  try {
    const result = site === 'chesscom' ? await fromChessCom(user, ua, max) : await fromLichess(user, ua, max);
    if (result === null) return json({ error: 'not_found', message: `No ${label} player called ${user}.` }, 404);
    return json(result, 200, 'public, max-age=60');
  } catch (err) {
    if (err && err.status === 429) return json({ error: 'busy', message: `${label} is limiting requests. Wait a minute and try again.` }, 503);
    return json({ error: 'upstream', message: `Couldn’t reach ${label} right now. Try again, or paste a PGN instead.` }, 502);
  }
}

function fail(status) { const e = new Error(`upstream ${status}`); e.status = status; return e; }

function resultFromPgn(pgn) {
  const m = /\[Result "([^"]+)"\]/.exec(pgn || '');
  return m ? m[1].replace('1/2-1/2', '½-½') : '';
}

async function fromChessCom(user, ua, max) {
  const opts = { headers: { 'user-agent': ua, accept: 'application/json' }, cf: { cacheTtl: 60 } };
  const lower = user.toLowerCase();
  const a = await fetch(`https://api.chess.com/pub/player/${lower}/games/archives`, opts);
  if (a.status === 404) return null;
  if (!a.ok) throw fail(a.status);
  const { archives = [] } = await a.json();

  const games = [];
  let canonical = user;
  let more = false; // older games exist beyond the ones returned
  // Newest month first; older months only until there are enough games.
  const months = archives.filter((href) => ARCHIVE_RE.test(href)).slice(-MAX_MONTHS).reverse(); // only Chess.com archive URLs
  for (const href of months) {
    if (games.length >= max) { more = true; break; }
    const r = await fetch(href, opts);
    if (!r.ok) throw fail(r.status);
    const month = (await r.json()).games || [];
    month
      .filter((g) => g.rules === 'chess' && typeof g.pgn === 'string' && g.pgn.length < 200000)
      .sort((x, y) => (y.end_time || 0) - (x.end_time || 0))
      .forEach((g) => {
        if (games.length >= max) { more = true; return; }
        const white = g.white && g.white.username, black = g.black && g.black.username;
        if (white && white.toLowerCase() === lower) canonical = white;
        if (black && black.toLowerCase() === lower) canonical = black;
        games.push({
          id: g.url || g.uuid || null, pgn: g.pgn, white, black, result: resultFromPgn(g.pgn),
          speed: g.time_class || '', date: g.end_time ? new Date(g.end_time * 1000).toISOString() : null,
        });
      });
  }
  return { site: 'chesscom', user: canonical, games, more };
}

async function fromLichess(user, ua, max) {
  // Ask for a few extra so variant games (filtered out below) don't leave the list short.
  const q = new URLSearchParams({ max: String(max + 10), pgnInJson: 'true', clocks: 'true', opening: 'true', sort: 'dateDesc' });
  const r = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?${q}`, {
    headers: { 'user-agent': ua, accept: 'application/x-ndjson' },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw fail(r.status);
  const games = [];
  let canonical = user;
  const lines = (await r.text()).split('\n').filter((l) => l.trim());
  let more = lines.length >= max + 10; // Lichess had at least as many as we asked for
  for (const line of lines) {
    let g;
    try { g = JSON.parse(line); } catch { continue; }
    if (g.variant !== 'standard' || typeof g.pgn !== 'string') continue;
    if (games.length >= max) { more = true; break; }
    const white = g.players && g.players.white && g.players.white.user && g.players.white.user.name;
    const black = g.players && g.players.black && g.players.black.user && g.players.black.user.name;
    if (white && white.toLowerCase() === user.toLowerCase()) canonical = white;
    if (black && black.toLowerCase() === user.toLowerCase()) canonical = black;
    games.push({
      id: g.id, pgn: g.pgn, white: white || 'Anonymous', black: black || 'Anonymous', result: resultFromPgn(g.pgn),
      speed: g.speed || '', date: g.lastMoveAt || g.createdAt ? new Date(g.lastMoveAt || g.createdAt).toISOString() : null,
    });
  }
  return { site: 'lichess', user: canonical, games, more };
}
