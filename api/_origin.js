/* Helpers for the record functions: they read the deployment's own static files over HTTP. */

export function originOf(request) {
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") || url.host;
  const proto = request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "");
  return `${proto}://${host}`;
}

// Canonical address used in links and preview tags, whichever host served the request.
export function siteUrl() {
  return (process.env.SITE_URL || "https://www.wartimeartindex.app").replace(/\/$/, "");
}

// /data/* is cached as immutable, so each deployment asks for its own copy.
const VERSION = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || "local";

export function dataFile(origin, path) {
  return `${origin}/data/${path}?d=${VERSION}`;
}

export async function fetchOk(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res;
}

/** Fetch a byte range; falls back to slicing if the server ignores Range. */
export async function fetchRange(url, offset, length) {
  const res = await fetchOk(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
  const buf = new Uint8Array(await res.arrayBuffer());
  return res.status === 206 ? buf : buf.slice(offset, offset + length);
}
