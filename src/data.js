/* Where the data files live, and the version tag that keeps cached copies current. */

/* global __DATA_VERSION__ */
export const DATA_BASE = (import.meta.env?.VITE_DATA_BASE_URL || "/data").replace(/\/$/, "");
export const DATA_VERSION = typeof __DATA_VERSION__ === "string" ? __DATA_VERSION__ : "dev";
export const DATA_CACHE = `pvi-data-${DATA_VERSION}`;

export function dataUrl(path, base = DATA_BASE) {
  return `${base.replace(/\/$/, "")}/${path}?v=${DATA_VERSION}`;
}

/** Delete Cache Storage left by earlier data versions. */
export function pruneDataCaches() {
  if (!("caches" in globalThis)) return;
  caches
    .keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("pvi-data-") && k !== DATA_CACHE).map((k) => caches.delete(k))))
    .catch(() => {});
}
