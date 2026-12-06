import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig } from "vite";
import { recordPagesPlugin } from "./server/vite-record-pages.js";
import { LEAD_PAGES } from "./src/leads-list.js";

/* /data/* is served with a one-year immutable cache, so every data URL carries ?v=<hash of the
   data files>. Rebuilding any data file changes the hash, and returning visitors fetch the new copy. */
function hashDataDir(dir) {
  const h = createHash("sha1");
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else h.update(name).update(readFileSync(p));
    }
  };
  walk(dir);
  return h.digest("hex").slice(0, 10);
}

const DATA_VERSION = hashDataDir(resolve(__dirname, "public/data"));

export default defineConfig({
  define: {
    __DATA_VERSION__: JSON.stringify(DATA_VERSION),
  },
  plugins: [recordPagesPlugin()],
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        atlas: resolve(__dirname, "atlas.html"),
        about: resolve(__dirname, "about.html"),
        matches: resolve(__dirname, "matches.html"),
        museums: resolve(__dirname, "museums.html"),
        leads: resolve(__dirname, "leads.html"),
        ...Object.fromEntries(LEAD_PAGES.map((s) => [`lead-${s}`, resolve(__dirname, `leads/${s}.html`)])),
        names: resolve(__dirname, "names.html"),
        name: resolve(__dirname, "name.html"),
        record: resolve(__dirname, "record.html"),
        notfound: resolve(__dirname, "404.html"),
      },
    },
  },
  worker: {
    format: "es",
  },
  optimizeDeps: {
    exclude: ["@huggingface/transformers"],
  },
});
