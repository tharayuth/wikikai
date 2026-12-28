import path from "node:path";
import { transform, type Loader } from "esbuild";
import { appImports } from "./appLibs.js";
import { runCompiler } from "./compiler.js";
import { htmlTags, type HtmlTag } from "./htmlTags.js";

/**
 * An app's files as a browser gets them: which file an address means, its type,
 * and what is done to it on the way. HTML gets an import map for the built-in
 * libraries, and JSX and TypeScript are compiled.
 */

export const APP_ENTRY = "index.html";

/** What an import may leave out. */
const SCRIPT_ENDINGS = [".js", ".jsx", ".ts", ".tsx", ".mjs"];

const TYPES: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  js: "text/javascript",
  mjs: "text/javascript",
  jsx: "text/javascript",
  ts: "text/javascript",
  tsx: "text/javascript",
  css: "text/css",
  json: "application/json",
  map: "application/json",
  geojson: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  txt: "text/plain",
  md: "text/plain",
  csv: "text/csv",
  xml: "application/xml",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
};

export function extOf(file: string): string {
  return path.posix.extname(file).slice(1).toLowerCase();
}

export function isHtml(file: string): boolean {
  return extOf(file) === "html" || extOf(file) === "htm";
}

export function isScript(file: string): boolean {
  return SCRIPT_ENDINGS.includes(`.${extOf(file)}`);
}

/** Valid UTF-8 without NUL bytes, so it can be read, searched and edited as text. */
export function textOf(content: Buffer): string | null {
  if (content.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content);
  } catch {
    return null;
  }
}

/** The app's file that `wanted` means, or null. A folder is its index.html, and a
 *  script may be named without its ending, as imports often do. */
export function findAppFile(wanted: string, has: (file: string) => boolean): string | null {
  const asked = wanted === "" || wanted.endsWith("/") ? wanted + APP_ENTRY : wanted;
  if (has(asked)) return asked;
  if (extOf(asked) !== "" && SCRIPT_ENDINGS.includes(`.${extOf(asked)}`)) return null;
  return (
    SCRIPT_ENDINGS.map((ending) => asked + ending).find(has) ??
    SCRIPT_ENDINGS.map((ending) => `${asked}/index${ending}`).find(has) ??
    null
  );
}

function findImportMap(html: string): HtmlTag | undefined {
  for (const tag of htmlTags(html)) if (isImportMap(tag)) return tag;
  return undefined;
}

function isImportMap(tag: HtmlTag): boolean {
  return tag.name === "script" && tag.attrs.get("type")?.trim().toLowerCase() === "importmap";
}

function readImportMap(json: string): { imports?: Record<string, string> } | null {
  try {
    const map: unknown = JSON.parse(json);
    return typeof map === "object" && map !== null ? (map as { imports?: Record<string, string> }) : null;
  } catch {
    return null;
  }
}

/** The import map an HTML page brings, or null when it has none that can be read. */
export function ownImportMap(html: string): { imports?: Record<string, string> } | null {
  return readImportMap(findImportMap(html)?.text ?? "");
}

/** Make the built-in libraries importable by name. A page's own import map is
 *  extended, and wins. It must come before any module, so it goes first in <head>. */
export function withImportMap(html: string, libBuild?: string): string {
  const imports = appImports(libBuild);
  const json = (map: object): string => JSON.stringify(map).replace(/</g, "\\u003c");
  let head: number | undefined;
  let root: number | undefined;
  for (const tag of htmlTags(html)) {
    if (tag.name === "head") head ??= tag.end;
    if (tag.name === "html") root ??= tag.end;
    if (!isImportMap(tag)) continue;
    const text = tag.text ?? "";
    const own = readImportMap(text);
    // One that cannot be read is left alone: the browser then says what is wrong with it.
    if (!own) return html;
    return html.slice(0, tag.end) + json({ ...own, imports: { ...imports, ...own.imports } }) + html.slice(tag.end + text.length);
  }
  const doctype = /^(?:\uFEFF|\xEF\xBB\xBF)?\s*<!doctype[^>]*>/i.exec(html)?.[0].length;
  const at = head ?? root ?? doctype ?? 0;
  return `${html.slice(0, at)}<script type="importmap">${json({ imports })}</script>${html.slice(at)}`;
}

/** Shown in the page, since whoever opens a broken app has no console open. */
function failedScript(message: string): string {
  const text = JSON.stringify(message).replace(/</g, "\\u003c");
  return `const p = document.createElement("pre"); p.textContent = ${text}; (document.body ?? document.documentElement).prepend(p); throw new SyntaxError(${text});`;
}

export async function compileScript(file: string, source: string): Promise<string> {
  const { code } = await runCompiler(() =>
    transform(source, {
      loader: extOf(file) as Loader,
      sourcefile: file,
      jsx: "automatic",
      target: "es2022",
      logLevel: "silent",
    }),
  );
  return code;
}

/** `failed`: a script that could not be compiled, so `body` only says why. */
export async function serveAppFile(
  file: string,
  content: Buffer,
  libBuild?: string,
): Promise<{ type: string; body: Buffer; failed?: true }> {
  const ext = extOf(file);
  const type = TYPES[ext] ?? "application/octet-stream";
  if (isHtml(file)) {
    // Byte for byte, so a page in an old encoding stays intact. Only a charset that
    // is true is claimed, since it beats the one the page names itself.
    const body = Buffer.from(withImportMap(content.toString("latin1"), libBuild), "latin1");
    return { type: textOf(content) === null ? type : `${type}; charset=utf-8`, body };
  }
  if (ext === "jsx" || ext === "ts" || ext === "tsx") {
    const compiled = `${type}; charset=utf-8`;
    try {
      return { type: compiled, body: Buffer.from(await compileScript(file, content.toString("utf8"))) };
    } catch (e) {
      return { type: compiled, body: Buffer.from(failedScript((e as Error).message)), failed: true };
    }
  }
  const isText = /^text\/|json|xml/.test(type);
  return { type: isText ? `${type}; charset=utf-8` : type, body: content };
}
