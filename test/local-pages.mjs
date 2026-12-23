// A stand-in for Cloudflare Pages during tests: serves public/ and routes /api/* to the real
// functions, with Chess.com/Lichess mocked and an in-memory KV. Not used in production.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { installFetch, memoryKV, memoryD1 } from './mocks.mjs';
import * as games from '../functions/api/games.js';
import * as feedback from '../functions/api/feedback.js';
import * as health from '../functions/api/health.js';
import * as usage from '../functions/api/usage.js';

const root = path.resolve('public');
const port = +process.argv[2] || 8790;
const withKV = process.argv[3] !== 'nokv';
const env = { CONTACT_EMAIL: 'test@example.com', ADMIN_TOKEN: 'local-admin-token', USAGE: memoryD1(), ...(withKV ? { FEEDBACK: memoryKV() } : {}) };
installFetch();
const routes = { '/api/games': games, '/api/feedback': feedback, '/api/health': health, '/api/usage': usage };
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const mod = routes[url.pathname];
  if (mod) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const request = new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const handler = req.method === 'POST' ? mod.onRequestPost : mod.onRequestGet;
    const r = handler ? await handler({ request, env }) : new Response('Method not allowed', { status: 405 });
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); return;
  }
  const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname === '/stats' ? 'stats.html' : url.pathname);
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log('local pages on', port, withKV ? 'with KV' : 'without KV'));
