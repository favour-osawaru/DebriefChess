// POST /api/feedback — stores a "This explanation is wrong" report in the FEEDBACK KV namespace.
// GET  /api/feedback — lists the newest 100 reports; owner only (Authorization: Bearer <ADMIN_TOKEN>).
// Reports carry the position and the card text, never the PGN or player names.
const VERSION = '1.0.0';

function json(data, status = 200, cache = 'no-store') {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache },
  });
}

// Constant-time string comparison for the admin token.
export function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const MAX_BYTES = 8000;
const YEAR = 60 * 60 * 24 * 365;
const FIELDS = {
  v: 'string', game: 'string', ply: 'number', move: 'string', uci: 'string', fen: 'string', grade: 'string',
  drop: 'number', depth: 'number', best: 'string', pv: 'object', text: 'string',
};

export async function onRequestPost({ request, env }) {
  const raw = await request.text();
  if (raw.length > MAX_BYTES) return json({ error: 'too_large' }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'bad_json' }, 400); }
  if (!body || typeof body !== 'object') return json({ error: 'bad_json' }, 400);

  const report = {};
  for (const [k, type] of Object.entries(FIELDS)) {
    const v = body[k];
    if (v === undefined || v === null) continue;
    if (k === 'pv') { if (Array.isArray(v)) report.pv = v.filter((u) => typeof u === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u)).slice(0, 12); continue; }
    if (typeof v !== type) return json({ error: 'bad_field', field: k }, 400);
    report[k] = type === 'string' ? v.slice(0, k === 'text' ? 3000 : 120) : v;
  }
  if (!report.fen || !Number.isInteger(report.ply) || report.ply < 1) return json({ error: 'missing_fields' }, 400);
  report.at = new Date().toISOString();
  report.country = (request.cf && request.cf.country) || null;

  if (!env.FEEDBACK) return json({ ok: false, error: 'storage_not_configured' }, 503);
  // Keys sort newest-first, so listing returns the latest reports.
  const key = `report:${String(9999999999999 - Date.now()).padStart(13, '0')}:${crypto.randomUUID().slice(0, 8)}`;
  await env.FEEDBACK.put(key, JSON.stringify(report), { expirationTtl: YEAR });
  return json({ ok: true }, 201);
}

export async function onRequestGet({ request, env }) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!env.ADMIN_TOKEN || !sameToken(token, env.ADMIN_TOKEN)) return json({ error: 'forbidden' }, 403);
  if (!env.FEEDBACK) return json({ count: 0, reports: [] });
  const list = await env.FEEDBACK.list({ prefix: 'report:', limit: 100 });
  const reports = (await Promise.all(list.keys.map((k) => env.FEEDBACK.get(k.name, 'json')))).filter(Boolean);
  return json({ count: reports.length, reports });
}
