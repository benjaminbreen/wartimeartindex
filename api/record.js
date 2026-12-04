/* GET /r/<idx> (rewritten to /api/record?idx=<idx> in vercel.json): the record's own page. */

import { renderRecordPage } from "../server/record-page.js";
import { dataFile, fetchOk, originOf, siteUrl } from "./_origin.js";

export async function GET(request) {
  const origin = originOf(request);
  const idx = new URL(request.url).searchParams.get("idx");
  try {
    const { status, html } = await renderRecordPage(idx, {
      siteUrl: siteUrl(),
      getTemplate: async () => (await fetchOk(`${origin}/record.html`)).text(),
      getShard: async (n) => (await fetchOk(dataFile(origin, `records/r${String(n).padStart(3, "0")}.json`))).json(),
    });
    return new Response(html, {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // Records change only when the site is redeployed, which clears the CDN cache.
        "Cache-Control": status === 200 ? "public, max-age=3600, s-maxage=31536000, stale-while-revalidate=86400" : "public, max-age=300",
      },
    });
  } catch (e) {
    return new Response(`Could not load this record: ${e.message}`, { status: 502, headers: { "Content-Type": "text/plain" } });
  }
}
