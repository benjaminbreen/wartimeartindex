/**
 * Range-request WebP thumbnail loader backed by 8 compact binary pack shards.
 * Fetches only the exact ~3 KB byte slice for each displayed search result.
 * Includes a safe fallback if a proxy or dev server returns HTTP 200 instead of 206.
 */

import { DATA_CACHE as CACHE_NAME, dataUrl } from "./data.js";

export class ThumbnailStore {
  constructor(dataBase) {
    this.dataBase = dataBase.replace(/\/$/, "");
    this.idxView = null;
    this.urlCache = new Map();
    this.fullShardFallback = new Map();
    this.initPromise = null;
  }

  async init(thumbIdxFile = "thumb_idx.bin") {
    if (this.idxView) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      const url = dataUrl(thumbIdxFile, this.dataBase);
      const buf = await fetchCachedBuffer(url);
      this.idxView = new DataView(buf);
    })();
    return this.initPromise;
  }

  async getUrl(itemIdx) {
    if (this.urlCache.has(itemIdx)) {
      return this.urlCache.get(itemIdx);
    }
    if (!this.idxView) {
      await this.init();
    }
    const base = itemIdx * 8;
    const shard = this.idxView.getUint16(base, true);
    const length = this.idxView.getUint16(base + 2, true);
    const offset = this.idxView.getUint32(base + 4, true);

    if (length === 0) return null;

    // Check if we already cached the whole shard due to a 200 fallback
    if (this.fullShardFallback.has(shard)) {
      const fullBuf = this.fullShardFallback.get(shard);
      const blob = new Blob([fullBuf.slice(offset, offset + length)], { type: "image/webp" });
      const objUrl = URL.createObjectURL(blob);
      this.urlCache.set(itemIdx, objUrl);
      return objUrl;
    }

    const shardName = `thumbs_${String(shard).padStart(2, "0")}.bin`;
    const url = dataUrl(shardName, this.dataBase);
    const res = await fetch(url, {
      headers: {
        Range: `bytes=${offset}-${offset + length - 1}`,
      },
    });

    if (!res.ok) {
      throw new Error(`Thumbnail range fetch failed (${res.status}) for ${shardName}`);
    }

    let blob;
    if (res.status === 206) {
      const sliceBuf = await res.arrayBuffer();
      blob = new Blob([sliceBuf], { type: "image/webp" });
    } else {
      // Server ignored Range header and sent the full shard; cache once in memory
      const fullBuf = await res.arrayBuffer();
      this.fullShardFallback.set(shard, fullBuf);
      blob = new Blob([fullBuf.slice(offset, offset + length)], { type: "image/webp" });
    }

    const objUrl = URL.createObjectURL(blob);
    this.urlCache.set(itemIdx, objUrl);
    return objUrl;
  }
}

async function fetchCachedBuffer(url) {
  if ("caches" in globalThis) {
    try {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(url);
      if (hit) return await hit.arrayBuffer();
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      cache.put(url, res.clone()).catch(() => {});
      return await res.arrayBuffer();
    } catch {
      // Fall through to plain fetch if Cache API is blocked in private mode
    }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.arrayBuffer();
}
