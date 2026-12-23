// The training screen: patterns across a player's games, a plan with puzzles from their own mistakes,
// progress by week, and a warm-up before playing. Everything is kept in this browser only.
import { Chess } from 'chess.js';
import { Engine } from './engine.js';
import { Scan, SCAN_DEPTH, gameId } from './scan.js';
import { NAME, sideName, other, sanOf, playLine, tally, pieces, amount, adv, povCp, povMate, effect, terminal, toWhite, cap1 } from './core.js';
import { findPatterns, weekly, trend, patternTrend, FAIR_WEEK, puzzleId, puzzlesOf, recordTry, todaysSet, warmupSet } from './patterns.js';
import { PIECES, xy, arrow } from './board.js';
import { spoken, positionHTML, readMove, redraw } from './a11y.js';

const MAX_KEPT = 300; // games kept per player
const BATCH = 20;
const pl = (n, one, many) => (n === 1 ? one : many || one + 's');
const siteName = (s) => (s === 'lichess' ? 'Lichess' : 'Chess.com');

export function initTraining({ store, esc, toast, say, fetchGames, maxLoad, openReview, hasImport }) {
  const root = document.querySelector('#trainView');
  const $ = (s) => root.querySelector(s);
  let T = null; // { site, user, games, tries, days, bad }
  let scan = null, busy = '', error = '', note = '';
  let Q = null; // the open puzzle set
  let judge = null; // engine that checks the player's own ideas

  /* --------------------------------------------------------- saved data */
  const keyOf = (site, user) => `cl:train:${site}:${String(user).toLowerCase()}`;
  const load = (site, user) => ({ site, user, games: [], tries: {}, days: [], bad: [], ...store.get(keyOf(site, user)) });
  function save() {
    T.games.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    T.games.length = Math.min(T.games.length, MAX_KEPT);
    T.days = T.days.slice(-400);
    const put = () => localStorage.setItem(keyOf(T.site, T.user), JSON.stringify(T));
    try { put(); store.set('cl:train', { site: T.site, user: T.user }); return; } catch { /* full or blocked */ }
    try { // make room by dropping cached single-game reviews, which can be worked out again
      Object.keys(localStorage).filter((k) => k.startsWith('cl:i:')).forEach((k) => localStorage.removeItem(k));
      put(); store.set('cl:train', { site: T.site, user: T.user });
    } catch { note = 'This browser isn’t letting the site save, so your training will be gone when you close the page.'; }
  }
  const saved = store.get('cl:train');
  if (saved && saved.user) T = load(saved.site, saved.user);

  const usable = () => T.games.filter((g) => g.n >= 5);

  /* ------------------------------------------------------ reading games */
  async function readGames(more) {
    if (scan || busy) return;
    error = ''; busy = 'Finding your games…'; render();
    const me = T;
    try {
      const count = Math.min(maxLoad, more ? T.games.length + T.bad.length + BATCH : BATCH);
      const j = await fetchGames({ site: T.site, user: T.user, label: siteName(T.site), count });
      if (T !== me) return;
      T.user = j.user || T.user;
      store.set('cl:user', { site: T.site, user: T.user }); store.set('cl:me', T.user);
      const known = new Set([...T.games.map((g) => g.id), ...T.bad]);
      const fresh = (j.games || []).filter((g) => !known.has(gameId(g)));
      T.more = !!j.more && count < maxLoad;
      busy = '';
      if (!fresh.length) {
        if (!T.games.length) { error = `No recent standard games found for ${T.user} on ${siteName(T.site)}.`; T = null; } else { save(); toast(more ? 'No older games found' : 'No new games since last time'); }
        render(); return;
      }
      const run = new Scan(fresh, T.user, {
        onGame: (rec) => { if (T !== me) return; T.games.push(rec); save(); render(); if (scan && scan.done % 5 === 0) say(`${scan.done} of ${scan.total} games read.`); },
        onSkip: (g) => { if (T !== me) return; T.bad.push(gameId(g)); save(); },
        onProgress: () => paintProgress(),
        onEnd: ({ failed, stopped }) => {
          if (scan !== run) return; // switched player meanwhile
          scan = null;
          if (failed) error = 'This browser couldn’t start the analysis engine, so your games can’t be read here. Try another browser.';
          else if (!stopped) toast(`${fresh.length} ${pl(fresh.length, 'game')} read`);
          render();
        },
      });
      scan = run;
      render();
    } catch (e) {
      if (T !== me) return;
      busy = ''; error = e.message || 'Something went wrong. Try again.';
      if (!T.games.length) T = null;
      render();
    }
  }
  function paintProgress() {
    const bar = $('#scanBar'); if (!bar || !scan) return;
    bar.style.width = (scan.fraction * 100).toFixed(1) + '%';
    $('#scanText').textContent = scanText();
  }
  const scanText = () => `Reading your games: ${Math.min(scan.done + 1, scan.total)} of ${scan.total}`;

  /* --------------------------------------------------------------- home */
  const SHOTS = 3;
  function render() {
    if (Q) return; // never redraw under a puzzle
    const open = [...root.querySelectorAll('details[open]')].map((d) => d.dataset.id);
    redraw(root, !T ? introHTML() : homeHTML());
    root.querySelectorAll('details').forEach((d) => { if (open.includes(d.dataset.id)) d.open = true; });
  }

  function introHTML() {
    const last = store.get('cl:user') || {};
    const form = hasImport() ? `<form class="t-form" id="tForm">
        <label class="sr" for="tSite">Site</label>
        <select id="tSite" class="btn"><option value="chesscom">Chess.com</option><option value="lichess"${last.site === 'lichess' ? ' selected' : ''}>Lichess</option></select>
        <label class="sr" for="tUser">Username</label>
        <input id="tUser" type="text" placeholder="Your username" value="${esc(last.user || '')}" autocomplete="username" autocapitalize="off" spellcheck="false" enterkeyhint="go">
        <button class="btn primary" ${busy ? 'disabled' : ''}>${busy || 'Find my patterns'}</button>
      </form>` : '<p class="t-muted">Looking up games isn’t available on this page. Open debriefchess.com to use training.</p>';
    return `<div class="t-intro"><h2 tabindex="-1">Find the mistakes you keep making</h2>
      <p>Enter your username. Stockfish reads your last ${BATCH} games in this browser, finds what goes wrong again and again, and turns those moments into puzzles.</p>
      ${form}<p class="err" role="alert">${esc(error)}</p></div>`;
  }

  function homeHTML() {
    const games = usable(), pats = findPatterns(games), [lead, ...rest] = pats;
    const n = T.games.length;
    const status = scan ? `<div class="t-scan"><div class="t-scanrow"><span id="scanText">${scanText()}</span><button class="btn" id="tStop">Pause</button></div>
        <div class="progress" aria-hidden="true"><i id="scanBar" style="width:${(scan.fraction * 100).toFixed(1)}%"></i></div>
        <p class="t-muted">Keep this page open. Each game is saved as it finishes, so you can pause and carry on later.</p></div>` : '';
    return `<div class="t-head"><p><b>${esc(T.user)}</b> on ${siteName(T.site)}<span class="t-muted">, ${n} ${pl(n, 'game')} read</span></p>
        <button class="t-link" id="tSwitch">Change player</button></div>
      ${status}${error || note ? `<p class="err" role="alert">${esc(error || note)}</p>` : ''}
      <div class="t-grid">
        <section class="t-lead" aria-label="Your biggest pattern">${lead ? leadHTML(lead) : emptyHTML(n)}</section>
        ${pats.length ? `<section class="card t-plan">${planHTML(pats)}</section>` : ''}
        ${rest.length ? `<section class="t-rest"><h3>Also costing you games</h3>${rest.slice(0, 5).map(rowHTML).join('')}</section>` : ''}
        ${n ? `<section class="card t-progress">${progressHTML(games, pats)}</section>` : ''}
      </div>
      <p class="t-muted t-foot">Your games, puzzles and progress are saved in this browser only. ${T.more !== false && n < maxLoad && !scan ? '<button class="t-link" id="tMore">Read 20 older games</button>' : ''}</p>`;
  }
  function emptyHTML(n) {
    if (scan || busy) return `<h2 tabindex="-1">Looking for your patterns</h2><p>${n ? 'Nothing has repeated often enough yet.' : 'The first ones usually need a few games to show up.'}</p>`;
    if (!n) return '<h2 tabindex="-1">No games read yet</h2><p>Read your last 20 games to find what keeps going wrong.</p><button class="btn primary" id="tCheck">Read my games</button>';
    return `<h2 tabindex="-1">No repeated mistakes yet</h2><p>Nothing went wrong three times across these ${n} ${pl(n, 'game')}. More games give a clearer picture.</p><button class="btn primary" id="tCheck">Check for new games</button>`;
  }

  const solvedIn = (list) => list.filter((x) => (T.tries[puzzleId(x.g, x.e)] || {}).box > 0).length;
  function trainRow(p) {
    const list = puzzlesOf(p); if (!list.length) return '';
    return `<div class="t-train"><button class="btn primary" data-train="${esc(p.id)}" id="train-${esc(p.id)}">Train this</button><span class="t-muted">${solvedIn(list)} of ${list.length} ${pl(list.length, 'puzzle')} solved</span></div>`;
  }
  // The evidence: the player's own positions, with the move they chose.
  function shots(p) {
    return p.items.length ? `<div class="t-shots">${p.items.slice(0, SHOTS).map((x) => `<button class="t-shot" data-one="${esc(puzzleId(x.g, x.e))}" data-in="${esc(p.id)}">${mini(x)}<b><span class="sr">Solve the position at </span>${esc(label(x.e, x.g))}</b> <span>vs ${esc(x.g.opp)}</span></button>`).join('')}</div>` : '';
  }
  const label = (e, g) => `${e.no}${g.side === 'w' ? '.' : '…'} ${e.san}`;
  function leadHTML(p) {
    return `<h2 tabindex="-1">${esc(p.title)}</h2><p>${esc(p.detail)}</p>${shots(p)}${trainRow(p)}`;
  }
  function rowHTML(p) {
    return `<details data-id="${esc(p.id)}"><summary><span>${esc(p.title)}</span><span class="t-count">${p.count} ${pl(p.count, p.unit || 'time')}</span></summary>
      <div class="t-body"><p>${esc(p.detail)}</p><p class="t-muted">${esc(p.habit)}</p>${shots(p)}${trainRow(p)}</div></details>`;
  }

  const startOfDay = () => new Date().setHours(0, 0, 0, 0);
  function planHTML(pats) {
    const set = todaysSet(pats, T.tries), warm = warmupSet(pats, T.tries);
    const done = T.days.some((d) => d.kind === 'today' && d.t >= startOfDay());
    const again = set.filter((x) => T.tries[puzzleId(x.g, x.e)]).length;
    const daily = !set.length ? 'You’ve been through every position for now. Solved ones come back after a few days.'
      : done ? 'Done for today. There’s another set if you want it.'
        : again === set.length ? 'Positions you’ve seen before, back to check they stuck.'
          : again ? `${set.length} positions from your own games, ${again} of them back for another look.` : 'Positions from your own games, where a better move was there.';
    const step = (title, text, btn) => `<li><div><b>${title}</b><p>${text}</p></div>${btn}</li>`;
    return `<h3>Your training plan</h3><ol>
      ${step('Every day', daily, set.length ? `<button class="btn${done ? '' : ' primary'}" id="tToday">${done ? 'Do another set' : `Solve ${set.length} ${pl(set.length, 'puzzle')}`}</button>` : '')}
      ${warm.length ? step('Before you play', 'A short warm-up on your weak spots, so they’re fresh in your mind.', '<button class="btn" id="tWarm">Warm up</button>') : ''}
      ${step('During the game', esc(pats[0].habit), '')}
      ${step('After you play', 'Add your new games to keep your patterns up to date.', `<button class="btn" id="tCheck" ${scan || busy ? 'disabled' : ''}>${busy || 'Check for new games'}</button>`)}
    </ol>`;
  }

  /* ----------------------------------------------------------- progress */
  const num = (v) => (Math.round(v * 10) / 10).toFixed(1);
  const day = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  function progressHTML(games, pats) {
    const weeks = weekly(games), t = trend(games);
    const max = Math.max(...weeks.map((w) => (w.games ? w.errs / w.games : 0)), 1);
    const head = !t ? 'Serious mistakes per game' : t.dir === 'level' ? 'Your mistakes per game are holding steady' : `Your mistakes per game are ${t.dir}`;
    const sub = t ? `${num(t.now)} a game in the week of ${day(t.start)}, compared with ${num(t.was)} before that.`
      : `Trends appear once you have at least ${FAIR_WEEK} games in a week and ${FAIR_WEEK} from before it.`;
    const lastFair = weeks.map((w) => w.games >= FAIR_WEEK).lastIndexOf(true);
    const bars = weeks.map((w, i) => {
      const v = w.games ? w.errs / w.games : null, few = w.games < FAIR_WEEK;
      const tip = v === null ? 'No games' : `${num(v)} per game, ${w.games} ${pl(w.games, 'game')}`;
      return `<div class="t-col" tabindex="0" role="listitem" aria-label="Week of ${day(w.start)}: ${tip}"><span class="t-tip">${tip}</span>
        <div class="t-plot">${v === null ? '' : `<span class="t-val">${i === lastFair || weeks.length < 5 ? num(v) : ''}</span><i class="${few ? 'few' : ''}" style="height:${Math.max(2, v / max * 100).toFixed(1)}%"></i>`}</div><span class="t-wk">${day(w.start)}</span></div>`;
    }).join('');
    const rows = pats.slice(0, 5).map((p) => ({ p, t: patternTrend(games, p) })).filter((r) => r.t);
    const word = { down: 'Fewer', up: 'More', level: 'Similar' }, mark = { down: '↓', up: '↑', level: '≈' };
    const week = T.days.filter((d) => d.t >= Date.now() - 7 * 864e5);
    const daysTrained = new Set(week.map((d) => new Date(d.t).toDateString())).size;
    const all = new Map(pats.flatMap((p) => puzzlesOf(p).map((x) => [puzzleId(x.g, x.e), x])));
    return `<div class="t-pcol"><h3>Progress</h3><p class="t-big">${head}</p><p class="t-muted">${sub}</p>
      <div class="t-chart" role="list" aria-label="Serious mistakes per game, by week">${bars}</div>
      ${weeks.some((w) => w.games && w.games < FAIR_WEEK) ? `<p class="t-muted t-key"><i class="few"></i>Fewer than ${FAIR_WEEK} games that week</p>` : ''}</div><div class="t-pcol">
      ${rows.length ? `<table class="t-table"><caption class="sr">Each pattern, times per game</caption><thead><tr><th>Times per game</th><th>Before</th><th>Latest week</th><th><span class="sr">Change</span></th></tr></thead><tbody>
        ${rows.map(({ p, t: r }) => `<tr><td>${esc(p.title)}</td><td>${num(r.was)}</td><td>${num(r.now)}</td><td class="t-${r.dir}"><span aria-hidden="true">${mark[r.dir]}</span> ${word[r.dir]}</td></tr>`).join('')}</tbody></table>` : ''}
      <p class="t-muted">${solvedIn([...all.values()])} of ${all.size} puzzles solved. ${daysTrained ? `You trained on ${daysTrained} of the last 7 days.` : ''}</p></div>`;
  }

  /* ------------------------------------------------------------- boards */
  function mini({ g, e }) {
    const flip = g.side === 'b';
    let dark = '', pcs = '';
    new Chess(e.fen).board().forEach((row, r) => row.forEach((p, f) => {
      const { x, y } = xy(String.fromCharCode(97 + f) + (8 - r), flip);
      if ((r + f) % 2) dark += `M${x} ${y}h100v100h-100z`;
      if (p) pcs += `<use href="#${p.color}${p.type}" x="${x + 3}" y="${y + 3}" width="94" height="94"/>`;
    }));
    return `<svg viewBox="0 0 800 800" aria-hidden="true"><rect width="800" height="800" fill="var(--sqL)"/><path d="${dark}" fill="var(--sqD)"/>${pcs}${arrow(e.uci.slice(0, 2), e.uci.slice(2, 4), 'var(--blund)', 0.9, flip)}</svg>`;
  }

  /* ------------------------------------------------------------ puzzles */
  function start(kind, list, title) {
    if (!list.length) return;
    Q = { kind, list, title, i: 0, marks: [], from: document.activeElement && document.activeElement.id };
    setPuzzle();
    if (location.hash !== '#solve') location.hash = '#solve'; else renderPuzzle(true);
  }
  function setPuzzle() {
    const { g, e } = Q.list[Q.i];
    Object.assign(Q, { g, e, chess: new Chess(e.fen), sel: null, state: 'play', counted: false, msg: null, hint: false, arrows: [], last: e.prev, promo: null, focus: null, typed: false });
  }
  function count(ok) { // only the first attempt counts
    if (Q.counted) return;
    Q.counted = true; Q.marks[Q.i] = ok;
    recordTry(T.tries, puzzleId(Q.g, Q.e), ok); save();
  }
  const opp = 'your opponent', whose = (g) => (c) => (c === g.side ? 'your' : 'your opponent’s');

  // Why the better move works and what the game move allowed, from the engine's own lines.
  function reasons() {
    const { g, e } = Q, me = g.side, them = other(me), out = [];
    const best = sanOf(e.fen, e.P.best), pm = povMate(e.P, me), won = tally(e.fen, e.P.pv, me);
    if (best.endsWith('#')) out.push(`${best} is checkmate.`);
    else if (pm > 0) out.push(`${best} forces checkmate in ${pm}: ${playLine(e.fen, e.P.pv, me, 6, false).sans.join(' ')}.`);
    else if (won.line.done && won.net >= 0.9 && won.won.length) out.push(won.lost.length ? `${best} wins material by force, leaving you ${amount(won.net)} up: ${won.line.sans.slice(0, 5).join(' ')}.` : `${best} wins ${pieces(won.won, 'your opponent’s')}.`);
    else { const eff = effect(e.fen, best, me, whose(g)); out.push(eff ? `${best} is the engine’s choice, ${eff}.` : `${best} is the engine’s choice.`); }
    out.push(cap1(allowed(e.fen, e.uci, e.A, me, them, g)));
    if (![e.R, e.A].some((p) => p.mate != null || p.over)) out.push(`${best} leaves you ${adv(povCp(e.R, me))}. ${e.san} left you ${adv(povCp(e.A, me))}.`);
    return out;
  }
  // One sentence on what a weaker move lets the opponent do. This is the engine's reply, not what the opponent played.
  function allowed(fen, uci, A, me, them, g) {
    const { sans, fens } = playLine(fen, [uci], me, 1), san = sans[0];
    const reply = A.pv && A.pv[0] ? sanOf(fens[0], A.pv[0]) : '';
    if (!reply) return `you played ${san} in the game.`;
    const m = povMate(A, me), eff = effect(fens[0], reply, them, whose(g)), t = tally(fen, [uci, ...A.pv], me, 10);
    if (m != null && m < 0) return reply.endsWith('#') ? `after ${san}, ${opp} has ${reply}, checkmate.` : `after ${san}, ${opp} can force checkmate in ${-m}, starting with ${reply}.`;
    if (/forking|hitting/.test(eff)) return `after ${san}, ${opp} has ${reply}, ${eff}.`;
    if (t.line.done && t.net <= -0.9 && t.lost.length) return `after ${san}, ${opp} can play ${reply} and ${t.won.length ? `come out ${amount(-t.net)} ahead` : `win ${pieces(t.lost, 'your')}`}.`;
    const line = playLine(fens[0], A.pv, me, 4, false).sans;
    return `the engine’s answer to ${san} is ${reply}${eff ? ', ' + eff : ''}${line.length > 2 ? `. It expects ${line.join(' ')}` : ''}.`;
  }

  async function play(from, to, promotion) {
    const q = Q, { g, e } = q;
    const legal = q.chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (!legal.length || q.state !== 'play') return;
    if (legal.length > 1 && !promotion) { q.promo = { from, to }; renderPuzzle(); return; }
    const uci = from + to + (promotion || legal[0].promotion || '');
    q.promo = null; q.sel = null; q.hint = false; q.focus = to;
    const m = q.chess.move({ from, to, promotion: promotion || legal[0].promotion });
    q.last = uci;
    const best = sanOf(e.fen, e.P.best);
    if (uci === e.P.best || q.chess.isCheckmate()) {
      count(true); q.state = 'solved';
      q.msg = { ok: true, title: `${m.san} is right`, lines: reasons() };
      renderPuzzle(); return;
    }
    let A = uci === e.uci ? e.A : null;
    if (!A) {
      q.state = 'checking'; renderPuzzle(); say('Checking your move.');
      A = terminal(q.chess.fen());
      if (!A) {
        if (!judge || judge.failed) judge = new Engine();
        const r = await judge.analyse(q.chess.fen(), SCAN_DEPTH);
        A = r && toWhite(r, q.chess.fen());
      }
      if (Q !== q || q.e !== e) return; // moved on meanwhile
    }
    if (!A) {
      q.state = 'wrong'; q.msg = { title: `Couldn’t check ${m.san}`, lines: ['The engine didn’t answer. This attempt doesn’t count.'] };
      renderPuzzle(); return;
    }
    const pov = (p) => (g.side === 'w' ? p.winW : 100 - p.winW);
    if (uci !== e.uci && pov(A) >= pov(e.R) - 5) {
      count(true); q.state = 'solved';
      q.msg = { ok: true, title: `${m.san} works too`, lines: [`The engine rates it about as highly as ${best}.`, ...reasons()] };
    } else {
      count(false); q.state = 'wrong';
      if (A.pv && A.pv[0]) q.arrows = [[A.pv[0], 'var(--blund)']];
      const same = uci === e.uci, why = A.over ? 'that ends the game in a draw.' : allowed(e.fen, uci, A, g.side, other(g.side), g);
      q.msg = { title: same ? `${m.san} is what you played` : `${m.san} isn’t it`, lines: [cap1(why)] };
    }
    renderPuzzle();
  }
  function retry() { const { counted, focus, typed } = Q; setPuzzle(); Object.assign(Q, { counted, focus, typed }); renderPuzzle(); }
  function reveal() {
    count(false); setPuzzle(); Q.counted = true; Q.state = 'shown';
    Q.arrows = [[Q.e.P.best, 'var(--best)']];
    Q.msg = { title: `${sanOf(Q.e.fen, Q.e.P.best)} was the move`, lines: reasons() };
    renderPuzzle();
  }
  function next() {
    if (Q.i + 1 < Q.list.length) { Q.i++; setPuzzle(); renderPuzzle(true); return; }
    if (Q.kind === 'one') { leave(); return; }
    T.days.push({ t: Date.now(), kind: Q.kind, n: Q.list.length, ok: Q.marks.filter(Boolean).length }); save();
    Q.state = 'end'; renderEnd();
  }
  function leave() { if (location.hash === '#solve') history.back(); else closePuzzle(); }
  function closePuzzle() {
    const from = Q && Q.from; Q = null; render(); scrollTo(0, 0);
    const el = (from && document.getElementById(from)) || $('h2'); if (el) el.focus({ preventScroll: true });
  }

  function renderEnd() {
    const ok = Q.marks.filter(Boolean).length, n = Q.list.length, warm = Q.kind === 'warmup';
    const pats = findPatterns(usable()).slice(0, 3);
    root.innerHTML = `<div class="t-end">${dots()}<h2 tabindex="-1">${warm ? 'You’re warmed up' : 'Set finished'}</h2>
      <p class="t-big">${ok} of ${n} right on the first try.</p>
      ${warm ? `<p>Take ${pats.length === 1 ? 'this' : 'these'} into the game:</p><ul class="why">${pats.map((p) => `<li>${esc(p.habit)}</li>`).join('')}</ul>
        <a class="btn primary" href="${T.site === 'lichess' ? 'https://lichess.org' : 'https://www.chess.com/play'}" target="_blank" rel="noopener">Play on ${siteName(T.site)}<span class="sr"> (opens in a new tab)</span></a>`
    : `<p>${ok === n ? 'These come back in a few days to check they stuck.' : 'The ones you missed come back tomorrow. The rest return in a few days.'}</p>`}
      <button class="btn${warm ? '' : ' primary'}" id="pLeave">Back to training</button></div>`;
    scrollTo(0, 0); $('h2').focus({ preventScroll: true });
  }
  function dots() {
    if (Q.list.length < 2) return '';
    return `<ol class="t-dots" aria-label="Puzzle ${Q.i + 1} of ${Q.list.length}">${Q.list.map((_, i) => `<li class="${Q.marks[i] === true ? 'ok' : Q.marks[i] === false ? 'no' : ''}${i === Q.i && Q.state !== 'end' ? ' on' : ''}"${i === Q.i && Q.state !== 'end' ? ' aria-current="step"' : ''}>${Q.marks[i] === undefined ? i + 1 : `<span aria-hidden="true">${Q.marks[i] ? '✓' : '✕'}</span><span class="sr">Puzzle ${i + 1}, ${Q.marks[i] ? 'solved' : 'missed'}</span>`}</li>`).join('')}</ol>`;
  }

  function squares() {
    const { chess, g, e } = Q, flip = g.side === 'b', board = chess.board();
    const targets = Q.sel && Q.state === 'play' ? chess.moves({ square: Q.sel, verbose: true }).map((m) => m.to) : [];
    const own = (p) => p && p.color === g.side;
    const tab = Q.focus || Q.sel || board.flat().filter((p) => own(p))[0].square;
    let h = '';
    for (let r = 0; r < 8; r++) {
      h += '<div role="row">';
      for (let c = 0; c < 8; c++) {
        const rr = flip ? 7 - r : r, ff = flip ? 7 - c : c, sq = String.fromCharCode(97 + ff) + (8 - rr), p = board[rr][ff];
        const cls = [(rr + ff) % 2 ? 'dk' : '', own(p) && Q.state === 'play' ? 'own' : '', sq === Q.sel ? 'sel' : '', targets.includes(sq) ? 'to' : '', Q.last && Q.last.slice(0, 4).match(/../g).includes(sq) ? 'last' : '', Q.hint && sq === e.P.best.slice(0, 2) ? 'hint' : ''].filter(Boolean).join(' ');
        h += `<button role="gridcell" data-sq="${sq}" class="${cls}" tabindex="${sq === tab ? 0 : -1}" aria-label="${sq}${p ? `, ${sideName(p.color).toLowerCase()} ${NAME[p.type]}` : ''}${targets.includes(sq) ? ', can move here' : ''}"${sq === Q.sel ? ' aria-selected="true"' : ''}>${p ? `<svg viewBox="0 0 45 45" aria-hidden="true"><use href="#${p.color}${p.type}"/></svg>` : ''}${c === 0 ? `<i class="rk" data-t="${8 - rr}"></i>` : ''}${r === 7 ? `<i class="fl" data-t="${sq[0]}"></i>` : ''}</button>`;
      }
      h += '</div>';
    }
    return h + (Q.arrows.length ? `<svg class="t-arrows" viewBox="0 0 800 800" aria-hidden="true">${Q.arrows.map(([u, c]) => arrow(u.slice(0, 2), u.slice(2, 4), c, 0.85, flip)).join('')}</svg>` : '');
  }
  function renderPuzzle(fresh) {
    const { g, e, state, msg } = Q, you = sideName(g.side);
    const inBoard = document.activeElement && document.activeElement.closest && document.activeElement.closest('.t-board');
    const when = g.date ? ', ' + day(new Date(g.date)) : '';
    let side;
    if (Q.promo) {
      side = `<h2 tabindex="-1">Promote to</h2><div class="row">${['q', 'r', 'b', 'n'].map((t) => `<button class="btn t-promo" data-promo="${t}" aria-label="${cap1(NAME[t])}"><svg viewBox="0 0 45 45" aria-hidden="true"><use href="#${g.side}${t}"/></svg></button>`).join('')}</div>`;
    } else if (msg) {
      const last = Q.i + 1 === Q.list.length;
      side = `<h2 tabindex="-1" class="${msg.ok ? 'ok' : ''}">${esc(msg.title)}</h2><ul class="why">${msg.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
        <div class="t-acts">${state === 'wrong' ? '<button class="btn primary" id="pRetry">Try again</button><button class="btn" id="pShow">Show the answer</button>'
    : `<button class="btn primary" id="pNext">${!last ? 'Next puzzle' : Q.kind === 'one' ? 'Back to training' : 'Finish'}</button><button class="btn" id="pGame">See it in the game</button>`}</div>`;
    } else {
      side = `<h2 tabindex="-1">Find a better move than ${esc(e.san)}</h2><p>You had ${you} against ${esc(g.opp)}${when}. This is move ${e.no}.</p>
        ${state === 'checking' ? '<p class="t-muted">Checking your move…</p>' : `<div class="t-acts"><button class="btn" id="pHint" ${Q.hint ? 'disabled' : ''}>${Q.hint ? hintText() : 'Hint'}</button><button class="btn" id="pShow">Show the answer</button></div>
        <form class="t-type" id="pType"><label for="pMove">Or type your move</label><div class="row"><input id="pMove" type="text" placeholder="Nf3" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" aria-describedby="pMoveErr"><button class="btn">Play move</button></div><p class="err" id="pMoveErr" role="alert"></p></form>`}`;
    }
    side += `<details class="t-pos"${Q.posOpen ? ' open' : ''}><summary>Position in words</summary>${positionHTML(Q.chess.fen())}</details>`;
    root.innerHTML = `<div class="t-solve"><div class="t-bar"><button class="btn" id="pLeave">Leave</button>${dots()}<span class="t-muted">${esc(Q.title)}</span></div>
      <div class="t-board" role="grid" aria-label="Chess board, ${you} at the bottom">${squares()}</div>
      <div class="t-side">${side}</div></div>`;
    if (fresh) { scrollTo(0, 0); $('.t-side h2').focus({ preventScroll: true }); }
    else if (msg || Q.promo) {
      const h = $('.t-side h2'); h.focus({ preventScroll: true });
      if (msg) say(msg.lines.join(' '));
      const acts = $('.t-acts') || $('.t-side'), over = acts.getBoundingClientRect().bottom - innerHeight + 12;
      if (over > 0) scrollBy({ top: over, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    } else if (Q.typed && state === 'play') { $('#pMove').focus({ preventScroll: true }); }
    else if (inBoard || Q.focus) { const s = $(`[data-sq="${Q.focus || Q.sel}"]`); if (s) s.focus({ preventScroll: true }); }
  }
  const hintText = () => { const sq = Q.e.P.best.slice(0, 2); return `Move the ${NAME[Q.chess.get(sq).type]} on ${sq}`; };
  function tapSquare(sq) {
    if (Q.state !== 'play' || Q.promo) return;
    const p = Q.chess.get(sq);
    Q.focus = sq; Q.typed = false;
    if (Q.sel && Q.sel !== sq && Q.chess.moves({ square: Q.sel, verbose: true }).some((m) => m.to === sq)) { play(Q.sel, sq); return; }
    Q.sel = p && p.color === Q.g.side && Q.sel !== sq ? sq : null;
    renderPuzzle();
    if (Q.sel) { const to = Q.chess.moves({ square: sq, verbose: true }).map((m) => m.to); say(`${cap1(NAME[p.type])} selected. ${to.length ? `Can move to ${[...new Set(to)].join(', ')}.` : 'It has no legal moves.'}`); }
  }

  /* ------------------------------------------------------------- events */
  const once = (kind, title) => {
    const pats = findPatterns(usable());
    start(kind, kind === 'today' ? todaysSet(pats, T.tries) : warmupSet(pats, T.tries), title);
  };
  const actions = {
    tStop: () => { if (scan) { scan.stop(); toast('Paused. Check for new games to carry on.'); } },
    tSwitch: () => { if (scan) scan.stop(); scan = null; busy = ''; error = ''; T = null; render(); $('h2').focus(); },
    tCheck: () => readGames(false), tMore: () => readGames(true),
    tToday: () => once('today', 'Today’s puzzles'), tWarm: () => once('warmup', 'Warm-up'),
    pLeave: () => leave(), pNext: () => next(), pRetry: () => retry(), pShow: () => reveal(),
    pHint: () => { count(false); Q.hint = true; Q.focus = Q.e.P.best.slice(0, 2); Q.typed = false; renderPuzzle(); say(`Hint: ${hintText()}.`); },
    pGame: () => { const { g, e } = Q; openReview(g.pgn, e.ply, T.user); },
  };
  let dragged = false;
  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.sq) { if (dragged) { dragged = false; return; } tapSquare(b.dataset.sq); return; }
    if (b.dataset.promo) { play(Q.promo.from, Q.promo.to, b.dataset.promo); return; }
    if (b.dataset.train) {
      const p = findPatterns(usable()).find((x) => x.id === b.dataset.train); if (!p) return;
      const box = (x) => (T.tries[puzzleId(x.g, x.e)] || { box: -1 }).box; // missed and new ones first
      start('pattern', puzzlesOf(p).sort((x, y) => Math.max(box(x), 0) - Math.max(box(y), 0)).slice(0, 8), p.title);
      return;
    }
    if (b.dataset.one) {
      const p = findPatterns(usable()).find((x) => x.id === b.dataset.in);
      const x = p && p.items.find((y) => puzzleId(y.g, y.e) === b.dataset.one); if (x) start('one', [x], p.title);
      return;
    }
    if (actions[b.id]) actions[b.id]();
  });
  root.addEventListener('toggle', (ev) => { if (Q && ev.target.matches('.t-pos')) Q.posOpen = ev.target.open; }, true);
  root.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (ev.target.id === 'pType') {
      const m = readMove(Q.chess, $('#pMove').value);
      if (m.error) { $('#pMoveErr').textContent = m.error; $('#pMove').setAttribute('aria-invalid', 'true'); $('#pMove').select(); return; }
      Q.typed = true; play(m.from, m.to, m.promotion);
      return;
    }
    const site = $('#tSite').value, user = $('#tUser').value.trim();
    if (!/^[A-Za-z0-9_-]{2,30}$/.test(user)) { store.set('cl:user', { site, user }); error = 'Enter your username: letters, numbers, hyphens and underscores only.'; render(); $('#tUser').setAttribute('aria-invalid', 'true'); $('#tUser').focus(); return; }
    store.set('cl:user', { site, user });
    T = load(site, user);
    readGames(false);
  });
  root.addEventListener('keydown', (ev) => {
    if (!Q || Q.state === 'end') return;
    if (ev.key === 'Escape') { if (Q.promo) { Q.promo = null; renderPuzzle(); } else if (Q.sel) { Q.sel = null; renderPuzzle(); } return; }
    const cell = ev.target.closest('[data-sq]'), d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 }[ev.key];
    if (!cell || !d) return;
    ev.preventDefault();
    const all = [...root.querySelectorAll('[data-sq]')], i = all.indexOf(cell);
    if (Math.abs(d) === 1 && Math.floor(i / 8) !== Math.floor((i + d) / 8)) return;
    const to = all[i + d]; if (!to) return;
    cell.tabIndex = -1; to.tabIndex = 0; Q.focus = to.dataset.sq; to.focus();
  });
  // Drag a piece, as well as tap and tap.
  let drag = null;
  root.addEventListener('pointerdown', (ev) => {
    dragged = false;
    const c = ev.target.closest('.own'); if (!c || !Q || Q.state !== 'play' || Q.promo || ev.button) return;
    drag = { sq: c.dataset.sq, x: ev.clientX, y: ev.clientY, el: c, on: false };
  });
  addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (!drag.on && Math.hypot(dx, dy) < 6) return;
    if (!drag.on) { // mark the squares in place: replacing the board would end a touch drag
      drag.on = true; Q.sel = null;
      root.querySelectorAll('.t-board .sel, .t-board .to').forEach((s) => s.classList.remove('sel', 'to'));
      drag.el.classList.add('drag', 'sel');
      Q.chess.moves({ square: drag.sq, verbose: true }).forEach((m) => $(`[data-sq="${m.to}"]`).classList.add('to'));
    }
    drag.el.firstElementChild.style.transform = `translate(${dx}px,${dy}px) scale(1.15)`;
  });
  addEventListener('pointerup', (ev) => {
    if (!drag) return;
    const { on, sq } = drag; drag = null;
    if (!on || !Q) return;
    dragged = true; setTimeout(() => { dragged = false; }, 0);
    const el = document.elementsFromPoint(ev.clientX, ev.clientY).map((x) => x.closest('[data-sq]')).find((x) => x && x.dataset.sq !== sq);
    if (el && Q.chess.moves({ square: sq, verbose: true }).some((m) => m.to === el.dataset.sq)) play(sq, el.dataset.sq);
    else renderPuzzle();
  });
  addEventListener('pointercancel', () => { if (drag) { const on = drag.on; drag = null; if (on && Q) renderPuzzle(); } });

  const sprite = document.createElement('div');
  sprite.innerHTML = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${PIECES}</defs></svg>`;
  document.body.prepend(sprite.firstChild);

  return {
    // Called when the address changes to #training or #solve.
    show(hash) {
      if (hash === '#solve' && Q) { if (Q.state === 'end') renderEnd(); else renderPuzzle(true); return; }
      if (hash === '#solve') { history.replaceState(null, '', '#training'); }
      if (Q) closePuzzle(); else render();
    },
    refresh: () => { if (!Q) render(); },
  };
}
