import path from "node:path";
import { build, type BuildFailure, type Message } from "esbuild";
import { extOf, findAppFile, isHtml, isScript, ownImportMap, textOf } from "./appFiles.js";
import { APP_LIBS } from "./appLibs.js";
import { runCompiler } from "./compiler.js";
import { htmlTags, type HtmlTag } from "./htmlTags.js";

/**
 * What would stop an app from working, found without running it: syntax errors,
 * and imports and links to things that are not there. Whoever writes an app is
 * usually an agent that cannot open it, so this is all the feedback it gets.
 */

const MAX_PROBLEMS = 20;
const MAX_PROBLEM_LENGTH = 300;
/** Scripts written inside one page that are looked at. */
const MAX_INLINE = 100;

interface Script {
  source: string;
  loader: "js" | "jsx" | "ts" | "tsx";
  /** The file it is in: the page, for one written inside a page. */
  from: string;
  /** Lines of that file before it. */
  line: number;
}

/** Served by WikiKai itself, or by another site. */
const OUTSIDE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/(?:app-lib|img|file|app)\/)/i;

/** Tags that load something, by the attribute that says what. */
const LOADS: Record<string, string> = { script: "src", link: "href", img: "src", source: "src", video: "src", audio: "src", iframe: "src" };

/** `../b.js` seen from `a/c.js` is `b.js`. Null when it leaves the app. */
function resolveFrom(file: string, target: string): string | null {
  const [clean] = target.split(/[?#]/, 1);
  if (clean.startsWith("/")) return null;
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // Used as written.
  }
  const joined = path.posix.join(path.posix.dirname(file), decoded);
  const out = joined === "." || joined === "./" ? "" : joined;
  return out.startsWith("..") ? null : out;
}

/** Said of the file and line as its author sees them. */
function describe(message: Message, scripts: ReadonlyMap<string, Script>): string {
  const at = message.location;
  if (!at) return message.text;
  const file = at.file.replace(/^app:/, "");
  const script = scripts.get(file);
  return `${script?.from ?? file}:${at.line + (script?.line ?? 0)}: ${message.text}`;
}

export async function checkApp(files: ReadonlyMap<string, Buffer>): Promise<string[]> {
  const problems: string[] = [];
  const has = (file: string): boolean => files.has(file);
  /** Everything to parse: the app's scripts, and those written inside its pages. */
  const scripts = new Map<string, Script>();
  const names = new Set(APP_LIBS.map((lib) => lib.specifier));

  for (const [file, content] of files) {
    const text = isHtml(file) || isScript(file) ? textOf(content) : null;
    if (text === null) continue;
    if (isScript(file)) {
      const ext = extOf(file);
      scripts.set(file, { source: text, loader: ext === "mjs" ? "js" : (ext as Script["loader"]), from: file, line: 0 });
      continue;
    }
    for (const name of Object.keys(ownImportMap(text)?.imports ?? {})) names.add(name);
    problems.push(...checkPage(file, text, has, scripts));
  }
  if (scripts.size > 0) problems.push(...(await checkScripts(scripts, has, names)));
  const shown = problems
    .slice(0, MAX_PROBLEMS)
    .map((p) => (p.length > MAX_PROBLEM_LENGTH ? `${p.slice(0, MAX_PROBLEM_LENGTH)}…` : p));
  return problems.length > MAX_PROBLEMS ? [...shown, `… and ${problems.length - MAX_PROBLEMS} more`] : shown;
}

/** What a page loads is checked here. The scripts written in it go to `scripts`. */
function checkPage(file: string, html: string, has: (file: string) => boolean, scripts: Map<string, Script>): string[] {
  const out: string[] = [];
  let inline = 0;
  let line = 0;
  let counted = 0;
  for (const tag of htmlTags(html)) {
    if (tag.name === "script" && /babel/i.test(tag.attrs.get("type") ?? "")) {
      out.push(`${file}: <script type="text/babel"> does not run here. Put the code in a .jsx file, which is compiled for you`);
    }
    const problem = checkTarget(file, tag.attrs.get(LOADS[tag.name] ?? "") ?? "", has);
    if (problem) out.push(problem);
    if (!runsHere(tag)) continue;
    if (++inline > MAX_INLINE) {
      if (inline === MAX_INLINE + 1) out.push(`${file}: only the first ${MAX_INLINE} scripts written in it were checked`);
      continue;
    }
    for (let at = html.indexOf("\n", counted); at !== -1 && at < tag.end; at = html.indexOf("\n", at + 1)) line++;
    counted = tag.end;
    scripts.set(`${file} script ${inline}`, { source: tag.text ?? "", loader: "js", from: file, line });
  }
  return out;
}

function checkTarget(file: string, target: string, has: (file: string) => boolean): string | null {
  if (!target || target.startsWith("#") || target.includes("${") || OUTSIDE.test(target)) return null;
  if (target.startsWith("/")) return `${file}: ${target} starts with "/", which is outside the app. Use ./${target.slice(1)}`;
  const resolved = resolveFrom(file, target);
  return resolved === null || findAppFile(resolved, has) === null ? `${file}: ${target} is not in the app` : null;
}

/** A script whose code is in the page itself. */
function runsHere(tag: HtmlTag): boolean {
  if (tag.name !== "script" || tag.attrs.has("src") || !tag.text?.trim()) return false;
  const type = (tag.attrs.get("type") ?? "").trim().toLowerCase();
  return type === "" || type === "module" || /^(?:text|application)\/(?:java|ecma)script$/.test(type);
}

async function checkScripts(
  scripts: ReadonlyMap<string, Script>,
  has: (file: string) => boolean,
  names: ReadonlySet<string>,
): Promise<string[]> {
  // An import map can name a whole folder, as `three/`.
  const folders = [...names].filter((name) => name.endsWith("/")).slice(0, 100);
  const known = (specifier: string): boolean => names.has(specifier) || folders.some((name) => specifier.startsWith(name));
  const checkAll = (): Promise<unknown> =>
    build({
      entryPoints: [...scripts.keys()].map((name) => `entry:${name}`),
      bundle: true,
      write: false,
      outdir: "/out",
      format: "esm",
      platform: "browser",
      target: "es2022",
      jsx: "automatic",
      logLevel: "silent",
      logLimit: 0,
      plugins: [
        {
          name: "app",
          setup(b) {
            b.onResolve({ filter: /^entry:/ }, (args) => ({ path: args.path.slice(6), namespace: "app" }));
            b.onResolve({ filter: /.*/ }, (args) => {
              const outside = { path: args.path, external: true };
              // A `require` in a library's own wrapper is not how it loads here.
              if (args.kind !== "import-statement" && args.kind !== "dynamic-import") return outside;
              if (OUTSIDE.test(args.path) || known(args.path)) return outside;
              const importer = scripts.get(args.importer)?.from ?? args.importer;
              if (!/^\.{0,2}\//.test(args.path)) {
                return { errors: [{ text: `"${args.path}" is not a built-in library. Import it by address, e.g. https://esm.sh/${args.path}` }] };
              }
              const resolved = resolveFrom(importer, args.path);
              const found = resolved === null ? null : findAppFile(resolved, has);
              if (found === null) return { errors: [{ text: `${args.path} is not in the app` }] };
              if (!isScript(found)) {
                return { errors: [{ text: `${args.path} cannot be imported. ${extOf(found) === "css" ? "Link it from the HTML" : "Load it with fetch"}` }] };
              }
              return { path: found, namespace: "app" };
            });
            b.onLoad({ filter: /.*/, namespace: "app" }, (args) => {
              const script = scripts.get(args.path);
              return script && { contents: script.source, loader: script.loader };
            });
          },
        },
      ],
    });
  try {
    await runCompiler(checkAll);
    return [];
  } catch (e) {
    // The app is saved by now, so this must not fail the call.
    const errors = (e as Partial<BuildFailure>).errors;
    return errors ? errors.map((error) => describe(error, scripts)) : [`the scripts were not checked: ${(e as Error).message}`];
  }
}
