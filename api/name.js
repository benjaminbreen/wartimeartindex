/* GET /names/<id> (rewritten to /api/name?id=<id> in vercel.json): the page for one name. */

import { renderNamePage } from "../server/name-page.js";
import { dataFile, fetchOk, originOf, siteUrl } from "./_origin.js";

export async function GET(request) {
  const origin = originOf(request);
  const id = new URL(request.url).searchParams.get("id");
  try {
    const { status, html } = await renderNamePage(id, {
      siteUrl: siteUrl(),
      getTemplate: async () => (await fetchOk(`${origin}/name.html`)).text(),
      getName: async (n) => {
        const res = await fetch(dataFile(origin, `names/${n}.json`));
        return res.ok ? res.json() : null;
      },
    });
    return new Response(html, {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": status === 200 ? "public, max-age=3600, s-maxage=31536000, stale-while-revalidate=86400" : "public, max-age=300",
      },
    });
  } catch (e) {
    return new Response(`Could not load this page: ${e.message}`, { status: 502, headers: { "Content-Type": "text/plain" } });
  }
}
