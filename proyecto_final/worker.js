export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request);

    // --- CORS preflight ---
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    // --- Embed only ---
    if (url.pathname === "/embed" && request.method === "POST") {
      const parsed = await parseTextBody(request, cors);
      if (parsed.error) return parsed.error;

      try {
        const embedding = await embedText(env, parsed.text);
        return Response.json({ embedding }, { headers: cors });
      } catch (err) {
        return Response.json({ error: String(err) }, { status: 500, headers: cors });
      }
    }

    // --- Embed + Pinecone top-K search (returns matches only) ---
    if (url.pathname === "/query" && request.method === "POST") {
      const parsed = await parseTextBody(request, cors);
      if (parsed.error) return parsed.error;

      const topK = Math.min(Math.max(Number(parsed.body.topK) || 10, 1), 100);
      const namespace = parsed.body.namespace;
      const filter = parsed.body.filter;

      try {
        const vector = await embedText(env, parsed.text);
        const data = await queryPinecone(env, { vector, topK, namespace, filter });
        return Response.json(data.matches ?? [], { headers: cors });
      } catch (err) {
        return Response.json({ error: String(err) }, { status: 500, headers: cors });
      }
    }

    return new Response("OK", { headers: cors });
  },
};

// ---------- CORS ----------

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

// ---------- helpers ----------

async function parseTextBody(request, cors) {
  let body;
  try {
    body = await request.json();
  } catch {
    return { error: Response.json({ error: "Invalid JSON" }, { status: 400, headers: cors }) };
  }

  const text = body?.text ?? body?.query;
  if (typeof text !== "string" || !text.trim()) {
    return { error: Response.json({ error: "Missing 'text'" }, { status: 400, headers: cors }) };
  }
  return { text, body };
}

async function embedText(env, text) {
  const result = await env.AI.run("@cf/baai/bge-m3", { text: [text] });
  const vector = result?.data?.[0];
  if (!Array.isArray(vector)) throw new Error("Embedding failed");
  return vector;
}

async function queryPinecone(env, { vector, topK, namespace, filter }) {
  if (!env.pine_host) throw new Error("Missing PINECONE_HOST");
  if (!env.pine) throw new Error("Missing PINECONE_API_KEY");

  const host = env.pine_host.replace(/^https?:\/\//, "").replace(/\/$/, "");

  const payload = {
    vector,
    topK,
    includeValues: false,
    includeMetadata: true,
  };
  if (namespace) payload.namespace = namespace;
  if (filter) payload.filter = filter;

  const res = await fetch(`https://${host}/query`, {
    method: "POST",
    headers: {
      "Api-Key": env.pine,
      "Content-Type": "application/json",
      "X-Pinecone-API-Version": "2025-04",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Pinecone ${res.status}: ${detail}`);
  }
  return res.json();
}