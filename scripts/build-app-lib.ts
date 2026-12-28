/**
 * Bundle the libraries an app can import (src/lib/appLibs.ts) into app-lib/.
 * One build for all of them, so that everything shares a single copy of React.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { APP_LIBS, BUILD_ID_FILE, TAILWIND_FILE } from "../src/lib/appLibs.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.join(root, "app-lib");
const require = createRequire(import.meta.url);

function sourceOf(lib: (typeof APP_LIBS)[number]): string | null {
  if (!lib.commonjs) return lib.source ?? null;
  const from = JSON.stringify(lib.specifier);
  const names = Object.keys(require(lib.specifier) as object).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== "default");
  return `export { ${names.join(", ")} } from ${from}; import all from ${from}; export default all;`;
}

const sources = new Map<string, string>();
for (const lib of APP_LIBS) {
  const source = sourceOf(lib);
  if (source !== null) sources.set(lib.file, source);
}

// Built beside the old one and swapped in, so a running server is never without it.
const next = `${outdir}.next`;
fs.rmSync(next, { recursive: true, force: true });
await build({
  entryPoints: [...sources.keys()].map((file) => ({ in: `lib:${file}`, out: file.replace(/\.js$/, "") })),
  outdir: next,
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".css": "text" },
  chunkNames: "chunks/[name]-[hash]",
  logLevel: "warning",
  plugins: [
    {
      name: "app-lib",
      setup(b) {
        b.onResolve({ filter: /^lib:/ }, (args) => ({ path: args.path.slice(4), namespace: "lib" }));
        b.onLoad({ filter: /.*/, namespace: "lib" }, (args) => ({ contents: sources.get(args.path), resolveDir: root }));
      },
    },
  ],
});
fs.copyFileSync(path.join(root, "node_modules/@tailwindcss/browser/dist/index.global.js"), path.join(next, TAILWIND_FILE));
// The files apps ask for name their chunks, and chunks are named by content, so
// these few cover everything.
const id = createHash("sha256");
for (const file of [...sources.keys(), TAILWIND_FILE]) id.update(fs.readFileSync(path.join(next, file)));
fs.writeFileSync(path.join(next, BUILD_ID_FILE), id.digest("hex").slice(0, 12));
fs.rmSync(outdir, { recursive: true, force: true });
fs.renameSync(next, outdir);

const size = (file: string): string => `${Math.round(fs.statSync(path.join(outdir, file)).size / 1024)} KB`;
console.log(`[app-lib] ${[...sources.keys(), TAILWIND_FILE].map((file) => `${file} ${size(file)}`).join(", ")}`);
