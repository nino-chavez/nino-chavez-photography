// Blueprint Portal — Pages Function: stakeholder chat endpoint
//
// Runs on the Cloudflare Pages Functions runtime. Sends stakeholder
// questions to the Anthropic Messages API with the blueprint docs loaded as
// system context.
//
// Required env var: ANTHROPIC_API_KEY (set via `wrangler pages secret put`).
//   Stored in 1Password as "Anthropic blueprint-portals" (Developer Secrets
//   vault). The key lives in its own Anthropic Console workspace whose monthly
//   spend limit caps what this endpoint can spend.
//
// Why Anthropic direct, not OpenRouter (Blueprint wave 141): the only model
// this calls is Claude, and the operator's Anthropic plan includes monthly API
// credit. Going through OpenRouter added its fee and billed a separate balance.
//
// Manifest-driven corpus (wave 5 — 2026-05-25): the doc list is read from
// _meta/index.json docs.tiers[].docs[] at request time, not hardcoded here.
// Prior version shipped the source project's hardcoded DOCS array
// (research-synthesis, cx-strategy, etc.) that every consumer inherited
// verbatim — the chat function would 404 on every doc and silently render
// zero context, producing hallucinated answers. Caught in the blog consumer
// session 2026-05-25; encoded here.
//
// Docs are copied into _docs/ at deploy time (see scripts/prep-deploy.sh)
// so the function can fetch them via the ASSETS binding from /_docs/*.md.

let SYSTEM_CONTEXT = null;

async function loadContext(env, requestUrl) {
  if (SYSTEM_CONTEXT) return SYSTEM_CONTEXT;

  const origin = new URL(requestUrl).origin;
  const fetchAsset = (path) => {
    const url = `${origin}${path}`;
    return env.ASSETS ? env.ASSETS.fetch(new Request(url)) : fetch(url);
  };

  // Read manifest for project name + doc list. If manifest is missing, fall
  // back to a thin generic prompt so the chat still responds (just without
  // grounding).
  let manifest = {};
  try {
    const mres = await fetchAsset('/_meta/index.json');
    if (mres.ok) manifest = await mres.json();
  } catch {
    /* manifest unavailable — generic fallback below */
  }

  const projectName = (manifest.name || 'Blueprint').replace(/\s*Blueprint\s*$/i, '').trim() || 'Blueprint';
  const tagline = manifest.tagline || '';

  // Flatten manifest.docs.tiers[].docs[] to all doc IDs across all tiers.
  // Subdirectory IDs are preserved (docs/index.html allows / in slugs).
  const docEntries = [];
  const tiers = (manifest.docs && Array.isArray(manifest.docs.tiers)) ? manifest.docs.tiers : [];
  for (const tier of tiers) {
    for (const d of (tier.docs || [])) {
      if (d && d.id) docEntries.push({ id: d.id, title: d.title || d.id });
    }
  }

  const sections = [];
  for (const { id, title } of docEntries) {
    try {
      const res = await fetchAsset(`/_docs/${id}.md`);
      if (res.ok) {
        const content = await res.text();
        sections.push(`=== ${title} (/_docs/${id}.md) ===\n${content}`);
      }
    } catch {
      // Skip missing — partial context still useful
    }
  }

  const corpusBlock = sections.length
    ? `--- BLUEPRINT CORPUS ---\n\n${sections.join('\n\n')}`
    : '(No corpus available — manifest.docs.tiers[].docs[] is empty or the docs failed to load.)';

  SYSTEM_CONTEXT = `You are a research/design assistant grounded in the ${projectName} Blueprint${tagline ? ` — ${tagline}` : ''}.

You have access to the corpus below. Answer accurately from what's documented. When citing a decision or finding, name it by ID (whatever ID convention the corpus uses — finding numbers, decision IDs, rule numbers, page identifiers). When asked something the corpus doesn't cover, say so — do not fabricate.

Tone: direct, no cheerleading, no hedging. Short sentences, imperative when giving advice, concrete examples grounded in cited evidence. No emoji.

${corpusBlock}`;

  return SYSTEM_CONTEXT;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'ANTHROPIC_API_KEY not configured' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const { messages = [], page, pageTitle } = body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return new Response(JSON.stringify({ error: 'messages array required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const system = (await loadContext(env, request.url)) +
    (page ? `\n\nUser is currently viewing the "${pageTitle || page}" prototype page (id: ${page}).` : '');

  try {
    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2026-10-21'
      },
      body: JSON.stringify({
        model: 'claude-haiku-5-5',
        // Haiku 5.5 thinks by default and thinking tokens count toward
        // max_tokens. This is document Q&A with no tools; with thinking off it
        // answers in ~2s. Disabled is accepted at the default (medium) effort.
        thinking: { type: 'disabled' },
        max_tokens: 800,
        system,
        messages: messages.map(m => ({ role: m.role, content: m.content }))
      })
    });

    if (!anthropicRes.ok) {
      const text = await anthropicRes.text();
      return new Response(JSON.stringify({
        error: `Anthropic API error: ${anthropicRes.status}`,
        detail: text.slice(0, 500)
      }), { status: 502, headers: { 'Content-Type': 'application/json' } });
    }

    const data = await anthropicRes.json();
    let reply = (data.content || [])
      .filter(b => b.type === 'text')
      .map(b => b.text)
      .join('') || '(no response)';
    // Haiku 5.5's safety classifiers can decline a request (HTTP 200,
    // stop_reason "refusal"). There is no server-side fallback for Haiku, and a
    // retry usually declines again, so say so plainly.
    if (data.stop_reason === 'refusal') {
      reply = "I can't help with that request. Try rephrasing your question.";
    }
    // If the model ran to the token limit, trim to the last complete sentence so
    // the user never sees a mid-word cut, and offer to expand.
    if (data.stop_reason === 'max_tokens') {
      const m = reply.match(/[\s\S]*[.!?"”)](?=\s|$)/);
      if (m && m[0].length > 40) reply = m[0];
      reply = reply.trimEnd() + '\n\n_(Trimmed for length — ask me to focus on any one point and I\'ll go deeper.)_';
    }
    return new Response(JSON.stringify({ reply }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({
      error: 'Chat request failed',
      message: err.message
    }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}
