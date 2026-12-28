// Cloudflare Pages Function: AI tutor backed by Workers AI (free daily quota, no paid API, no keys).
// Contract:
//   POST /api/tutor  { lessonId: string, question: string, lang: "en" | "ru" }
//   → 200 { reply: string, model: string }  — explanations only; never reveals answer keys
//   → 400 { error: "bad_request" }
//   → 429 { error: "rate_limited" }          — per-IP limit
//   → 503 { error: "unavailable" }           — AI binding missing or daily quota used up
// Grading stays in the browser engine; the tutor must not change scores.
interface TutorRequest { lessonId?: unknown; question?: unknown; lang?: unknown }
interface AiBinding { run(model: string, input: unknown): Promise<{ response?: string }> }
interface Env { AI?: AiBinding }

// Tried in order: Workers AI retires models over time, so one deprecated model must not break the tutor.
const MODELS = [
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/meta/llama-3.1-8b-instruct-fp8-fast',
];
const LIMIT = 10;            // requests per IP per window (per Cloudflare location)
const WINDOW_SECONDS = 600;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

// Best-effort per-IP limiter using the colo-local Cache API (no extra storage to configure).
async function overLimit(request: Request): Promise<boolean> {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(`https://rate.invalid/tutor/${encodeURIComponent(ip)}`);
  const hit = await cache.match(key);
  const count = hit ? Number(await hit.text()) || 0 : 0;
  if (count >= LIMIT) return true;
  await cache.put(key, new Response(String(count + 1), { headers: { 'cache-control': `max-age=${WINDOW_SECONDS}` } }));
  return false;
}

export const onRequestPost = async (ctx: { request: Request; env: Env }): Promise<Response> => {
  const { request, env } = ctx;
  const origin = request.headers.get('origin');
  try {
    if (origin !== null) {
      const parsed = new URL(origin);
      // An Origin is a serialized scheme/host/port, never a path or credentials.
      if (origin !== parsed.origin || parsed.origin !== new URL(request.url).origin) return json({ error: 'bad_request' }, 400);
    }
  } catch {
    return json({ error: 'bad_request' }, 400);
  }

  let body: TutorRequest = {};
  try { body = (await request.json()) as TutorRequest; } catch { /* ignore */ }
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (typeof body.lessonId !== 'string' || !question || question.length > 1000) return json({ error: 'bad_request' }, 400);
  if (!env.AI) return json({ error: 'unavailable' }, 503);
  if (await overLimit(request)) return json({ error: 'rate_limited' }, 429);

  const ru = body.lang === 'ru';
  const system = [
    'You are a patient tutor in a beginner-friendly online academy (SQL, data, AI basics).',
    'Explain concepts simply with a short example. Keep the answer under 150 words. Use plain text only: no Markdown, no asterisks, no backticks.',
    'Never give the final answer to a quiz or exercise; give hints and explain the idea instead.',
    'If the question is not about learning the lesson topic, politely say you can only help with the lesson.',
    ru ? 'Answer in Russian.' : 'Answer in English.',
    `Lesson id: ${body.lessonId.slice(0, 64)}.`,
  ].join(' ');

  const messages = [{ role: 'system', content: system }, { role: 'user', content: question }];
  for (const model of MODELS) {
    try {
      const out = await env.AI.run(model, { messages, max_tokens: 300 });
      const reply = (out.response ?? '').trim();
      if (reply) return json({ reply, model });
    } catch {
      /* try the next model */
    }
  }
  return json({ error: 'unavailable' }, 503);
};

export const onRequestGet = async (ctx: { env: Env }): Promise<Response> =>
  json({ connected: Boolean(ctx.env.AI) });
