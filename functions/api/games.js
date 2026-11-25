// GET /api/games?site=chesscom|lichess&user=NAME
// Fetches the player's most recent standard games (newest first) so the browser doesn't have to:
// Chess.com's API can refuse browser requests (CORS), and both sites want a User-Agent that says who is calling.
const VERSION = '1.0.0';

function json(data, status = 200, cache = 'no-store') {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache },
  });
}

const MAX_GAMES = 20;
const USER_RE = /^[A-Za-z0-9_-]{2,30}$/;
const ARCHIVE_RE = /^https:\/\/api\.chess\.com\/pub\/player\/[a-z0-9_-]+\/games\/\d{4}\/\d{2}$/;

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const site = url.searchParams.get('site');
  const user = (url.searchParams.get('user') || '').trim();
  if (site !== 'chesscom' && site !== 'lichess') return json({ error: 'bad_site', message: 'site must be chesscom or lichess.' }, 400);
  if (!USER_RE.test(user)) return json({ error: 'bad_user', message: 'Usernames use letters, numbers, hyphens and underscores only.' }, 400);

  const ua = `DebriefChess/${VERSION} (+https://${url.host}; contact: ${env.CONTACT_EMAIL || 'not set'})`;
  const label = site === 'lichess' ? 'Lichess' : 'Chess.com';
  try {
    const result = site === 'chesscom' ? await fromChessCom(user, ua) : await fromLichess(user, ua);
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

async function fromChessCom(user, ua) {
  const opts = { headers: { 'user-agent': ua, accept: 'application/json' }, cf: { cacheTtl: 60 } };
  const lower = user.toLowerCase();
  const a = await fetch(`https://api.chess.com/pub/player/${lower}/games/archives`, opts);
  if (a.status === 404) return null;
  if (!a.ok) throw fail(a.status);
  const { archives = [] } = await a.json();

  const games = [];
  let canonical = user;
  // Newest month first; a second month only if the first has fewer than MAX_GAMES games.
  const months = archives.filter((href) => ARCHIVE_RE.test(href)).slice(-2).reverse(); // only Chess.com archive URLs
  for (const href of months) {
    if (games.length >= MAX_GAMES) break;
    const r = await fetch(href, opts);
    if (!r.ok) throw fail(r.status);
    const month = (await r.json()).games || [];
    month
      .filter((g) => g.rules === 'chess' && typeof g.pgn === 'string' && g.pgn.length < 200000)
      .sort((x, y) => (y.end_time || 0) - (x.end_time || 0))
      .forEach((g) => {
        if (games.length >= MAX_GAMES) return;
        const white = g.white && g.white.username, black = g.black && g.black.username;
        if (white && white.toLowerCase() === lower) canonical = white;
        if (black && black.toLowerCase() === lower) canonical = black;
        games.push({
          id: g.url || g.uuid || null, pgn: g.pgn, white, black, result: resultFromPgn(g.pgn),
          speed: g.time_class || '', date: g.end_time ? new Date(g.end_time * 1000).toISOString() : null,
        });
      });
  }
  return { site: 'chesscom', user: canonical, games };
}

async function fromLichess(user, ua) {
  // Ask for a few extra so variant games (filtered out below) don't leave the list short.
  const q = new URLSearchParams({ max: String(MAX_GAMES + 10), pgnInJson: 'true', clocks: 'true', opening: 'true', sort: 'dateDesc' });
  const r = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?${q}`, {
    headers: { 'user-agent': ua, accept: 'application/x-ndjson' },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw fail(r.status);
  const games = [];
  let canonical = user;
  for (const line of (await r.text()).split('\n')) {
    if (!line.trim() || games.length >= MAX_GAMES) continue;
    let g;
    try { g = JSON.parse(line); } catch { continue; }
    if (g.variant !== 'standard' || typeof g.pgn !== 'string') continue;
    const white = g.players && g.players.white && g.players.white.user && g.players.white.user.name;
    const black = g.players && g.players.black && g.players.black.user && g.players.black.user.name;
    if (white && white.toLowerCase() === user.toLowerCase()) canonical = white;
    if (black && black.toLowerCase() === user.toLowerCase()) canonical = black;
    games.push({
      id: g.id, pgn: g.pgn, white: white || 'Anonymous', black: black || 'Anonymous', result: resultFromPgn(g.pgn),
      speed: g.speed || '', date: g.lastMoveAt || g.createdAt ? new Date(g.lastMoveAt || g.createdAt).toISOString() : null,
    });
  }
  return { site: 'lichess', user: canonical, games };
}
