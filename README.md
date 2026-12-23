# Debrief Chess

Free chess game review that explains your mistakes in plain English. Stockfish runs in the player's browser; games are never uploaded.

## What's in this folder

| Path | What it is |
| --- | --- |
| `public/` | The website. Cloudflare serves these files as they are. |
| `public/_headers` | Caching and security headers for Cloudflare. |
| `functions/api/games.js` | `GET /api/games?site=chesscom\|lichess&user=NAME&max=20` — fetches a player’s most recent standard games, 20 by default and up to 100. Runs on Cloudflare so the browser doesn't hit Chess.com's CORS block, and sends a User-Agent with your contact address. |
| `functions/api/feedback.js` | `POST /api/feedback` stores a "This explanation is wrong" report. `GET /api/feedback` lists the newest 100 (owner only). |
| `functions/api/usage.js` | `POST /api/usage` adds to the anonymous daily counts. `GET /api/usage` returns them (owner only). |
| `public/stats.html` | The owner's stats page, at `/stats`. |
| `schema.sql` | The table the counts are kept in. |
| `functions/api/health.js` | `GET /api/health` — tells the page which hosted features are on. |
| `src/app.js` | The review screen and the entry point for `public/app.js`. After editing anything in `src/`, run `npm run build`. |
| `src/training.js` | The Training screen: patterns, plan, puzzles, progress and warm-up. |
| `src/patterns.js` | How patterns, weekly trends and puzzle scheduling are worked out. Pure logic, covered by tests. |
| `src/a11y.js` | Reads moves and positions out in words, understands typed moves, and keeps keyboard focus in place when the page redraws. |
| `src/usage.js` | Decides what counts as a visit, a game opened and a review finished. |
| `src/scan.js` | Reads a batch of games with Stockfish in the background. |
| `src/core.js`, `src/engine.js`, `src/board.js` | Chess helpers, the Stockfish worker and board drawing, shared by both screens. |
| `src/card.js` | Draws the shareable “my worst blunder” picture in the player's browser. Bundled into `public/app.js`. |
| `test/` | `npm test` runs the API tests, with Chess.com and Lichess mocked, and the training logic tests. |

The page works without the functions too (for example as a plain file or in the claude.ai preview). The username import and the report button then stay hidden.

## Deploy on Cloudflare Pages (one time, about 20 minutes)

The `functions/` folder only deploys through Git (or the Wrangler CLI). The dashboard's drag-and-drop upload ignores it, and a drag-and-drop project can't be switched to Git later, so start with Git.

1. **Put the code on GitHub.** Create a repository (private is fine), then upload everything in this folder, keeping the folder structure. On github.com: *Add file → Upload files*, drag in the contents of this folder, commit.
2. **Create the Pages project.** Cloudflare dashboard → *Workers & Pages* → *Create* → *Pages* → *Connect to Git* → choose the repository.
   - Framework preset: **None**
   - Build command: **leave empty** (`public/app.js` is already built)
   - Build output directory: **`public`**
   - Save and deploy. You get a `*.pages.dev` address.
3. **Storage for reports.** *Storage & databases → KV* (in some dashboards: *Workers & Pages → KV*) → *Create namespace*, name it `debrief-feedback`. Then open the Pages project → *Settings → Bindings → Add → KV namespace*: variable name **`FEEDBACK`**, namespace `debrief-feedback`.
   For the usage counts: *Storage & databases → D1* → *Create database*, name it `debrief-usage`, and run `schema.sql` in its *Console*. Bind it as a **D1 database** with the variable name **`USAGE`**. Give the *Preview* environment its own database so test visits stay out of the real counts.
4. **Variables.** Pages project → *Settings → Variables and Secrets*:
   - `CONTACT_EMAIL` (plain text): an address Chess.com and Lichess can reach you at. It goes in the User-Agent of every request. Use a project or personal address, not a work one.
   - `ADMIN_TOKEN` (secret): a long random string, at least 32 characters. You need it to read reports and open the stats page.
5. **Redeploy** so the binding and variables take effect: *Deployments → ⋯ on the latest → Retry deployment*.
6. **Analytics.** Pages project → *Manage → Web Analytics → Enable Web Analytics*. No code change needed.
7. **Your domain.** Pages project → *Custom domains → Set up a custom domain* → `debriefchess.com` (or whatever you registered). If the domain is registered with Cloudflare, the DNS record is added for you.
8. **Check it.** Open `https://YOUR-SITE/api/health`. You should see `"import":true` and `"feedback":true`. Then open the site, tap *New game*, and search your username.

Dashboard labels move around; if a menu name above doesn't match, search the dashboard for the bold value.

## Read the reports

```sh
curl -H "Authorization: Bearer YOUR_ADMIN_TOKEN" https://debriefchess.com/api/feedback
```

Each report has the position (`fen`), the move, the grade, the engine's line and the exact card text. Load the FEN into the site's analysis or any board to check it. Reports never include the PGN or player names, and expire after a year.

## See how people use the site

Open `https://debriefchess.com/stats` and enter your `ADMIN_TOKEN`. It shows daily visits, return visits, games opened and reviews finished.

- **Visit:** a browser that tapped, typed or scrolled, counted once a day. Page loads with no activity aren't counted, which keeps most bots out.
- **Return visit:** the same browser on a later day. Someone who changes device, clears site data or uses a private window counts as new.
- **Game opened** and **review finished:** once per game per browser. The sample game isn't counted.
- Days follow US Central time, and each count stops at 10,000 a day to stay inside D1's free allowance.
- Opening the stats page stops that browser's own visits from being counted. There's a checkbox to change that.

Only daily totals are stored. No IP addresses, cookies, IDs, usernames or games.

## Training data

Training reads a player's recent games at a fixed engine depth, so weeks can be compared with each other. Results are kept in the browser's local storage, per player, for the newest 300 games. Nothing is sent to the server, so clearing site data or changing device starts training over.

## Accessibility

The target is WCAG 2.2 AA, on both screens. When changing the site, keep these true:

- Everything works from the keyboard, and focus never drops to the top of the page. Redraw with `paint()` or `redraw()` from `src/a11y.js`, not `innerHTML`.
- Anything that changes away from the focus is announced with `say()`, which turns notation into words. Don't put `aria-live` on parts that redraw.
- The position is always available as text, and a puzzle can be solved by typing the move.
- Grades have a symbol or a shape as well as a color. Font sizes are in `rem`, so browser text size works.

Visitors can pick colors, high contrast and letter shortcuts under *Accessibility settings* in the footer, or with the second Tab stop on the page.

## Free-plan limits

- Static files: free and unlimited.
- Function calls (username lookups, reports, health checks): count toward the Workers free allowance of 100,000 requests a day.
- Usage counts: D1's free plan allows 100,000 rows written a day across the account.
- Reports: KV's free plan allows 1,000 writes a day, so at most 1,000 reports a day. Past that, the button shows "Couldn't send the report".

## Develop locally

```sh
npm install        # esbuild and chess.js, needed to rebuild app.js and run the tests
npm run build      # src/app.js → public/app.js
npm test           # API and training tests, offline
npx wrangler pages dev public   # optional: full local site with functions
```

Third-party licenses: see `NOTICE.md`.
