/* GET /r/<idx>/image.webp (rewritten to /api/thumb?idx=<idx>): the record's thumbnail, cut from
   the packed thumbnail shards with two byte-range requests. Used on the page and as its preview image. */

import { parseThumbEntry, recordThumb, thumbShardName } from "../server/record-page.js";
import { dataFile, fetchRange, originOf } from "./_origin.js";

export async function GET(request) {
  const origin = originOf(request);
  const idx = new URL(request.url).searchParams.get("idx");
  try {
    const bytes = await recordThumb(idx, {
      getThumbEntry: async (i) => parseThumbEntry(await fetchRange(dataFile(origin, "thumb_idx.bin"), i * 8, 8)),
      getThumbBytes: (shard, offset, length) => fetchRange(dataFile(origin, thumbShardName(shard)), offset, length),
    });
    if (!bytes) return new Response("Not found", { status: 404 });
    return new Response(bytes, {
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": "public, max-age=86400, s-maxage=31536000, stale-while-revalidate=86400",
      },
    });
  } catch (e) {
    return new Response(`Could not load this image: ${e.message}`, { status: 502 });
  }
}
