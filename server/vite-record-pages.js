/**
 * Vite plugin for the parts of the site that are not single pages:
 *  - adds the shared <head> tags (theme script, favicon, font preloads, link-preview tags)
 *    wherever a page has <!--head:common-->
 *  - serves /names/<id> with server/name-page.js, as api/name.js does in production
 *  - serves /r/<idx> and /r/<idx>/image.webp in development with the same renderer that the
 *    Vercel functions use in production (server/record-page.js)
 *  - writes sitemap.xml and robots.txt into the build
 */

import { readFileSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseThumbEntry, recordThumb, renderRecordPage, sitemapXml, thumbShardName } from "./record-page.js";
import { renderNamePage } from "./name-page.js";

const ROOT = resolve(import.meta.dirname, "..");
const DATA = join(ROOT, "public", "data");

export const DEFAULT_SITE_URL = "https://www.wartimeartindex.app";

export function siteUrlFromEnv() {
  return (process.env.SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, "");
}

// Applied before the stylesheet loads, so the page never flashes the wrong theme.
// A saved choice wins; otherwise the system setting is followed.
const THEME_SCRIPT = `<script>(function(){try{var s=localStorage.getItem("wartime-art-theme");var d=s?s==="dark":matchMedia("(prefers-color-scheme: dark)").matches;if(d)document.documentElement.classList.add("dark")}catch(e){}})()</script>`;

function commonHead(html, siteUrl) {
  const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] || "The Wartime Art Index";
  const desc = (html.match(/<meta\s+name="description"\s+content="([^"]*)"/) || [])[1] || "";
  const isRecordTemplate = html.includes("<!--record:head-->");
  const tags = [
    THEME_SCRIPT,
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml" />`,
    `<link rel="preload" href="/fonts/atkinson-hyperlegible-next.woff2" as="font" type="font/woff2" crossorigin />`,
    `<link rel="preload" href="/fonts/newsreader.woff2" as="font" type="font/woff2" crossorigin />`,
    `<link rel="preload" href="/fonts/atkinson-hyperlegible-mono.woff2" as="font" type="font/woff2" crossorigin />`,
    `<meta name="theme-color" content="#f4f1ea" media="(prefers-color-scheme: light)" />`,
    `<meta name="theme-color" content="#11110f" media="(prefers-color-scheme: dark)" />`,
  ];
  // Record pages get their own preview tags from the renderer.
  if (!isRecordTemplate) {
    const page = (html.match(/<!--page-path:([^>]*)-->/) || [])[1];
    tags.push(
      `<meta property="og:type" content="website" />`,
      `<meta property="og:site_name" content="The Wartime Art Index" />`,
      `<meta property="og:title" content="${title}" />`,
      `<meta property="og:description" content="${desc}" />`,
      `<meta property="og:image" content="${siteUrl}/og/home.jpg" />`,
      `<meta property="og:image:width" content="1200" />`,
      `<meta property="og:image:height" content="630" />`,
      `<meta name="twitter:card" content="summary_large_image" />`
    );
    if (siteUrl && page !== undefined) {
      tags.push(`<link rel="canonical" href="${siteUrl}${page}" />`, `<meta property="og:url" content="${siteUrl}${page}" />`);
    }
  }
  return html.replace("<!--head:common-->", tags.join("\n    "));
}

/* Local file loaders for the dev and preview servers. */
const shardCache = new Map();
function localLoaders(getTemplate) {
  return {
    getTemplate,
    getShard: async (n) => {
      if (!shardCache.has(n)) {
        const f = join(DATA, "records", `r${String(n).padStart(3, "0")}.json`);
        shardCache.set(n, JSON.parse(readFileSync(f, "utf8")));
      }
      return shardCache.get(n);
    },
    getThumbEntry: async (idx) => parseThumbEntry(await readRange(join(DATA, "thumb_idx.bin"), idx * 8, 8)),
    getThumbBytes: (shard, offset, length) => readRange(join(DATA, thumbShardName(shard)), offset, length),
  };
}

async function readRange(file, offset, length) {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, offset);
    return new Uint8Array(buf.buffer, buf.byteOffset, length);
  } finally {
    await fh.close();
  }
}

function recordMiddleware(getTemplate) {
  return async (req, res, next) => {
    const m = (req.url || "").split("?")[0].match(/^\/r\/([^/]+)(\/image\.webp)?\/?$/);
    if (!m) return next();
    try {
      const loaders = localLoaders(getTemplate);
      if (m[2]) {
        const bytes = await recordThumb(m[1], loaders);
        if (!bytes) {
          res.statusCode = 404;
          return res.end();
        }
        res.setHeader("Content-Type", "image/webp");
        return res.end(Buffer.from(bytes));
      }
      const { status, html } = await renderRecordPage(m[1], { ...loaders, siteUrl: `http://${req.headers.host}` });
      res.statusCode = status;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html);
    } catch (e) {
      next(e);
    }
  };
}

function nameMiddleware(getTemplate) {
  return async (req, res, next) => {
    const m = (req.url || "").split("?")[0].match(/^\/names\/([^/]+)\/?$/);
    if (!m) return next();
    try {
      const { status, html } = await renderNamePage(decodeURIComponent(m[1]), {
        getTemplate,
        getName: async (id) => {
          try {
            return JSON.parse(readFileSync(join(DATA, "names", `${id}.json`), "utf8"));
          } catch {
            return null;
          }
        },
        siteUrl: `http://${req.headers.host}`,
      });
      res.statusCode = status;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html);
    } catch (e) {
      next(e);
    }
  };
}

export function recordPagesPlugin() {
  const siteUrl = siteUrlFromEnv();
  let outDir = "dist";
  return {
    name: "record-pages",
    configResolved(cfg) {
      outDir = resolve(cfg.root, cfg.build.outDir);
    },
    transformIndexHtml: {
      order: "pre",
      handler: (html) => commonHead(html, siteUrl),
    },
    configureServer(server) {
      // Clean addresses for the standalone pages, as vercel.json rewrites them in production.
      server.middlewares.use((req, _res, next) => {
        const m = (req.url || "").match(/^\/(about|matches|museums|names|leads|leads\/[a-z0-9-]+)\/?(\?.*)?$/);
        if (m) req.url = `/${m[1]}.html${m[2] || ""}`;
        next();
      });
      const template = () => server.transformIndexHtml("/r/", readFileSync(join(ROOT, "record.html"), "utf8"));
      server.middlewares.use(recordMiddleware(template));
      server.middlewares.use(nameMiddleware(() => server.transformIndexHtml("/names/", readFileSync(join(ROOT, "name.html"), "utf8"))));
    },
    configurePreviewServer(server) {
      server.middlewares.use(recordMiddleware(async () => readFileSync(join(outDir, "record.html"), "utf8")));
      server.middlewares.use(nameMiddleware(async () => readFileSync(join(outDir, "name.html"), "utf8")));
    },
    closeBundle() {
      if (!siteUrl) {
        console.warn("[record-pages] SITE_URL is not set: sitemap.xml and absolute preview-image URLs are skipped.");
        writeFileSync(join(outDir, "robots.txt"), "User-agent: *\nAllow: /\n");
        return;
      }
      const count = JSON.parse(readFileSync(join(DATA, "manifest.json"), "utf8")).count;
      let nameIds = [];
      try {
        nameIds = JSON.parse(readFileSync(join(DATA, "names", "index.json"), "utf8")).names.map((n) => n[0]);
      } catch {
        /* no names built */
      }
      writeFileSync(join(outDir, "sitemap.xml"), sitemapXml(siteUrl, count, nameIds));
      writeFileSync(join(outDir, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}/sitemap.xml\n`);
    },
  };
}
