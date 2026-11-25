// GET /api/health — tells the page which hosted features are switched on.
// The username import always works; reports only show when the FEEDBACK KV namespace is bound,
// so nobody clicks a button whose reports would be lost.
const VERSION = '1.0.0';

function json(data, status = 200, cache = 'no-store') {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache },
  });
}

export function onRequestGet({ env }) {
  return json({ ok: true, version: VERSION, features: { import: true, feedback: Boolean(env.FEEDBACK) } });
}
