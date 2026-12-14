/**
 * Relays `?local=true` requests to a local parish-texts upstream (reverse proxy).
 *
 * Enabled by LOCAL_TEXTS_UPSTREAM_URL. The upstream must serve the same paths and
 * response schema as anno-api. A failing upstream answers 502 instead of silently
 * returning official texts, so a client never mistakes official for local data.
 */

const TIMEOUT_MS = 10_000;

/**
 * Forward a GET request to the upstream and write its response.
 * @param {string} upstreamBase  e.g. https://vuosi-local.example.fi/
 * @param {string} pathWithQuery e.g. /api/v1/date/2026-12-24?cycles=false&local=true
 * @param {import('http').ServerResponse} res
 */
export async function relayLocal(upstreamBase, pathWithQuery, res) {
  const base = upstreamBase.endsWith('/') ? upstreamBase : `${upstreamBase}/`;
  const target = new URL(pathWithQuery.replace(/^\/+/, ''), base);

  let upstream;
  try {
    upstream = await fetch(target, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    console.error('Local texts upstream unreachable:', error instanceof Error ? error.message : error);
    respondJson(res, 502, { error: 'Local texts upstream unavailable' });
    return;
  }

  const body = Buffer.from(await upstream.arrayBuffer());
  res.writeHead(upstream.status, {
    'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
  });
  res.end(body);
}

function respondJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
