import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import { parseImageSize } from "../lib/imageSize.js";
import { parseSecretEnvelope } from "../lib/secret.js";
import { parseAnnotation } from "../lib/blockAnnotation.js";
import anchor from "markdown-it-anchor";
import { createHighlighter, type Highlighter } from "shiki";
import { PAGE_SANDBOX, fileViewHref } from "../lib/fileView.js";
import { formatBytes } from "../lib/formatBytes.js";
import type { AppEmbed } from "../store/apps.js";

const SHIKI_LANGS = [
  "javascript",
  "typescript",
  "tsx",
  "jsx",
  "json",
  "bash",
  "shell",
  "sh",
  "python",
  "go",
  "rust",
  "java",
  "kotlin",
  "ruby",
  "sql",
  "yaml",
  "toml",
  "html",
  "css",
  "diff",
  "markdown",
];

const LANG_ALIAS: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  md: "markdown",
  yml: "yaml",
  zsh: "bash",
};

function resolveLang(lang: string): string | null {
  const lower = lang.toLowerCase();
  const aliased = LANG_ALIAS[lower] ?? lower;
  return SHIKI_LANGS.includes(aliased) ? aliased : null;
}

let highlighterPromise: Promise<Highlighter> | null = null;
function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: ["github-light", "github-dark"],
      langs: SHIKI_LANGS,
    });
  }
  return highlighterPromise;
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(s: string): string {
  return escapeHtml(s);
}

interface StatItem {
  num: string;
  label: string;
  color?: string;
}

const COLOR_WHITELIST = new Set([
  "purple",
  "blue",
  "green",
  "amber",
  "red",
  "cyan",
]);

/**
 * Plain code-fence languages that participate in the block-id / `@N`
 * system. These render through the standard Shiki highlight path but
 * get wrapped in a `rich-block-code` div so the hover badge has a
 * positioning context — matching mermaid/chart/stats/steps/etc.
 *
 * Keep this list small + audited; other languages (python/json/yaml)
 * still render verbatim without an id badge.
 *
 * IMPORTANT: this set must match the `CODE` set in
 * `PageStore.injectBlockIds` and `summarizePageContent`, otherwise the
 * server may stamp an id the renderer doesn't recognize (or vice
 * versa).
 */
export const CODE_FENCE_BLOCK_LANGS = new Set<string>([
  "text",
  "typescript",
  "bash",
]);

/** Extract the `{@N "caption"?}` annotation from a fence info string and
 *  return the id, the optional caption, and the cleaned-up info. */
function extractBlockId(info: string): {
  id: number | null;
  caption: string | null;
  height: number | null;
  rest: string;
} {
  const p = parseAnnotation(info);
  if (!p) return { id: null, caption: null, height: null, rest: info };
  const rest = (info.slice(0, p.start) + info.slice(p.end))
    .replace(/\s+/g, " ")
    .trim();
  return { id: p.id, caption: p.caption, height: p.height, rest };
}

/** Inline height for a diagram the reader has resized, plus a marker class
 *  the stylesheet keys off to scale the drawing to that height. Width is
 *  never set — it follows from the diagram's own aspect ratio. Both are
 *  absent when the block has never been dragged, so untouched blocks keep
 *  their natural layout exactly as before. */
function blockHeightStyle(height: number | null): string {
  return height == null ? "" : ` style="--block-h:${height}px"`;
}
function blockSizedClass(height: number | null): string {
  return height == null ? "" : " block-sized";
}

function blockCaption(caption: string | null): string {
  if (!caption) return "";
  // Small italic caption rendered directly below the block, like a
  // `<figcaption>` in a `<figure>`. Source of truth lives in the
  // `{@N "..."}` annotation on the fence / table — this is just the
  // human-visible echo. AI consumers read the caption via
  // `get_block({ summary: true })` instead of scraping the DOM.
  return `<div class="block-caption">${escapeHtml(caption)}</div>`;
}

function blockBadge(id: number | null): string {
  if (id == null) return "";
  return `<button type="button" class="block-badge" data-block-id="${id}" title="Click for menu (copy @${id} or edit)">@${id}</button>`;
}

function blockIdAttr(id: number | null): string {
  return id == null ? "" : ` data-block-id="${id}"`;
}

/**
 * A block whose body is an auto-fit grid of cards (stats, steps,
 * chart-grid, images). The caption and `@N` badge go in a wrapper around
 * the grid, not inside it: inside, the caption is one more grid item and
 * lands in the next free cell — beside the last card. Spanning it across
 * the row (`grid-column: 1 / -1`) is no fix: a spanning item keeps auto-fit
 * from collapsing the empty tracks, so the cards shrink to the minimum.
 */
function gridBlock(
  gridClass: string,
  items: string,
  blockId: number | null,
  caption: string | null,
): string {
  return `<div class="grid-block"${blockIdAttr(blockId)}><div class="${gridClass}">${items}</div>${blockCaption(caption)}${blockBadge(blockId)}</div>`;
}

/**
 * Inject `data-html-img-block` + `data-html-img-index` attributes into
 * every `<img>` tag inside an `html-embed` fence's raw HTML, so the
 * client's drag-resize hook can identify which `<img>` in which fence
 * to update and the server can rewrite the matching inline `style` in
 * source. When the fence has no block id (shouldn't happen after
 * `injectBlockIds`), returns the content unchanged.
 */
function annotateHtmlEmbedImages(
  content: string,
  blockId: number | null,
): string {
  if (blockId == null) return content;
  let idx = 0;
  return content.replace(/<img\b([^>]*?)(\/?)>/gi, (_match, attrs, slash) => {
    const i = idx++;
    return `<img${attrs} data-html-img-block="${blockId}" data-html-img-index="${i}"${slash}>`;
  });
}

function renderStats(
  jsonText: string,
  blockId: number | null = null,
  caption: string | null = null,
): string {
  let items: StatItem[];
  try {
    const parsed = JSON.parse(jsonText);
    if (!Array.isArray(parsed)) throw new Error("stats must be array");
    items = parsed;
  } catch (e) {
    return `<div class="render-error">stats error: ${escapeHtml(
      (e as Error).message,
    )}</div>`;
  }
  const cards = items
    .map((it) => {
      const num = escapeHtml(String(it.num ?? ""));
      const label = escapeHtml(String(it.label ?? ""));
      const color =
        it.color && COLOR_WHITELIST.has(it.color) ? ` ${it.color}` : "";
      return `<div class="stat-card${color}"><div class="num${color}">${num}</div><div class="label">${label}</div></div>`;
    })
    .join("");
  return gridBlock("stats-bar", cards, blockId, caption);
}

function renderChart(
  jsonText: string,
  blockId: number | null = null,
  caption: string | null = null,
): string {
  let cfg: unknown;
  try {
    cfg = JSON.parse(jsonText);
  } catch (e) {
    return `<div class="render-error">chart error: ${escapeHtml(
      (e as Error).message,
    )}</div>`;
  }
  const safe = escapeAttr(JSON.stringify(cfg));
  return `<div class="chart-wrap"${blockIdAttr(blockId)}><canvas class="chart" data-chart="${safe}"></canvas>${blockCaption(caption)}${blockBadge(blockId)}</div>`;
}

function renderSteps(
  jsonText: string,
  md: MarkdownIt,
  blockId: number | null = null,
  caption: string | null = null,
): string {
  let items: unknown;
  try {
    items = JSON.parse(jsonText);
  } catch (e) {
    return `<div class="render-error">steps error: ${escapeHtml(
      (e as Error).message,
    )}</div>`;
  }
  if (!Array.isArray(items)) {
    return `<div class="render-error">steps error: must be a JSON array of step objects</div>`;
  }
  const cards = items
    .map((raw, idx) => {
      if (typeof raw !== "object" || raw === null) {
        return `<div class="step-card"><div class="render-error">item ${idx}: not an object</div></div>`;
      }
      const obj = raw as { n?: unknown; title?: unknown; body?: unknown };
      const n =
        typeof obj.n === "number" || typeof obj.n === "string"
          ? String(obj.n)
          : String(idx + 1);
      const titleHtml =
        obj.title !== undefined && obj.title !== null
          ? `<div class="step-title">${escapeHtml(String(obj.title))}</div>`
          : "";
      const bodyMd = obj.body === undefined || obj.body === null ? "" : String(obj.body);
      // Render body markdown using the same pipeline (inline formatting + paragraphs).
      // Authors should avoid nesting another `steps` fence inside body.
      const bodyHtml = bodyMd ? md.render(bodyMd) : "";
      return (
        `<div class="step-card">` +
        `<div class="step-num">${escapeHtml(n)}</div>` +
        titleHtml +
        `<div class="step-body">${bodyHtml}</div>` +
        `</div>`
      );
    })
    .join("");
  return gridBlock("steps-grid", cards, blockId, caption);
}

interface ImageEntry {
  src: string;
  alt?: string;
  caption?: string;
  /** Optional max width in px (per-image override of grid default). */
  width?: number;
  /** Optional max height in px (per-image override of grid default). */
  height?: number;
}

function renderImages(
  jsonText: string,
  blockId: number | null = null,
  caption: string | null = null,
): string {
  let items: unknown;
  try {
    items = JSON.parse(jsonText);
  } catch (e) {
    return `<div class="render-error">images error: ${escapeHtml(
      (e as Error).message,
    )}</div>`;
  }
  // Accept either a single object or an array of objects.
  const arr: unknown[] = Array.isArray(items) ? items : [items];
  if (arr.length === 0) {
    return `<div class="render-error">images error: empty array</div>`;
  }
  const figures = arr
    .map((raw, i) => {
      if (typeof raw !== "object" || raw === null) {
        return `<div class="render-error">item ${i}: not an object</div>`;
      }
      const obj = raw as Partial<ImageEntry>;
      if (typeof obj.src !== "string" || obj.src.length === 0) {
        return `<div class="render-error">item ${i}: missing src</div>`;
      }
      const src = escapeAttr(obj.src);
      const alt = escapeAttr(obj.alt ?? "");
      const captionHtml = obj.caption
        ? `<figcaption>${escapeHtml(obj.caption)}</figcaption>`
        : "";
      // Optional per-image size — overrides the default thumbnail
      // dimensions the CSS gives every `.image-thumb img`. Width is
      // applied at the figure level (controls layout), height at the
      // img level (controls thumbnail height). object-fit: cover keeps
      // aspect ratio inside whatever box the user asks for.
      const figParts: string[] = [];
      const imgParts: string[] = [];
      if (typeof obj.width === "number" && Number.isFinite(obj.width) && obj.width > 0) {
        figParts.push(`max-width:${Math.round(obj.width)}px`);
      }
      if (typeof obj.height === "number" && Number.isFinite(obj.height) && obj.height > 0) {
        imgParts.push(`height:${Math.round(obj.height)}px`);
      }
      const figStyle = figParts.length > 0 ? ` style="${figParts.join(";")}"` : "";
      const imgStyle = imgParts.length > 0 ? ` style="${imgParts.join(";")}"` : "";
      return (
        `<figure class="image-thumb" data-src="${src}" data-alt="${alt}"${figStyle}>` +
        `<img src="${src}" alt="${alt}" loading="lazy"${imgStyle} />` +
        captionHtml +
        `</figure>`
      );
    })
    .join("");
  const layoutClass = arr.length === 1 ? "image-grid solo" : "image-grid";
  return gridBlock(layoutClass, figures, blockId, caption);
}

/** One entry of a ```file block. Everything is display data copied from
 *  the `add_file` response; the download route re-derives name + size from
 *  the store, so a stale label here can never rename the file. */
interface FileEntry {
  src: string;
  name?: string;
  size_bytes?: number;
  mime?: string;
  description?: string;
}

/** Short type label for the card: the extension when it looks like one,
 *  else the mime subtype. */
function fileTypeLabel(src: string, mime: string | undefined): string {
  const ext = /\.([a-z0-9]{1,10})$/i.exec(src)?.[1];
  if (ext) return ext.toUpperCase();
  if (mime) return mime.split("/").pop() ?? mime;
  return "FILE";
}

function renderFileBlock(
  jsonText: string,
  blockId: number | null = null,
  caption: string | null = null,
): string {
  let items: unknown;
  try {
    items = JSON.parse(jsonText);
  } catch (e) {
    return `<div class="render-error">file error: ${escapeHtml((e as Error).message)}</div>`;
  }
  const arr: unknown[] = Array.isArray(items) ? items : [items];
  if (arr.length === 0) {
    return `<div class="render-error">file error: empty array</div>`;
  }
  const cards = arr
    .map((raw, i) => {
      if (typeof raw !== "object" || raw === null) {
        return `<div class="render-error">item ${i}: not an object</div>`;
      }
      const f = raw as Partial<FileEntry>;
      if (typeof f.src !== "string" || !/^\/file\/[a-f0-9]{64}\.[a-z0-9]{1,10}$/i.test(f.src)) {
        return `<div class="render-error">item ${i}: src must be a /file/&lt;hash&gt;.&lt;ext&gt; path from add_file</div>`;
      }
      const src = escapeAttr(f.src);
      const name = escapeHtml(typeof f.name === "string" && f.name ? f.name : f.src.split("/").pop() ?? "file");
      const size = typeof f.size_bytes === "number" ? formatBytes(f.size_bytes) : "";
      const type = escapeHtml(fileTypeLabel(f.src, typeof f.mime === "string" ? f.mime : undefined));
      const desc =
        typeof f.description === "string" && f.description.trim()
          ? `<div class="file-card-desc">${escapeHtml(f.description)}</div>`
          : "";
      const meta = [type, size].filter(Boolean).map((t) => `<span>${t}</span>`).join("");
      const attrs =
        ` data-src="${src}" data-name="${escapeAttr(typeof f.name === "string" && f.name ? f.name : f.src.split("/").pop() ?? "file")}"` +
        (size ? ` data-size="${escapeAttr(size)}"` : "") +
        ` data-type="${type}"`;
      return (
        `<div class="file-card"${attrs}>` +
        `<div class="file-card-icon" aria-hidden="true">${type}</div>` +
        `<div class="file-card-body">` +
        `<div class="file-card-name">${name}</div>` +
        `<div class="file-card-meta">${meta}</div>` +
        desc +
        `</div>` +
        `<div class="file-card-actions">` +
        `<a class="file-card-view" href="${fileViewHref(src)}" target="_blank" rel="noopener">View</a>` +
        `<a class="file-card-download" href="${src}" download>Download</a>` +
        `</div>` +
        `</div>`
      );
    })
    .join("");
  return `<div class="file-block"${blockIdAttr(blockId)}>${cards}${blockCaption(caption)}${blockBadge(blockId)}</div>`;
}

const APP_HEIGHT = { min: 120, max: 1600, default: 480 };

/** An app, running. The response sandboxes itself as well (see appRoutes.ts). */
export function appFrame(app: { name: string; src: string }): string {
  return (
    `<iframe class="app-frame" src="${escapeAttr(app.src)}" title="${escapeAttr(app.name)}" loading="lazy"` +
    ` sandbox="${PAGE_SANDBOX}" allow="fullscreen; clipboard-write"></iframe>`
  );
}

function renderApp(
  jsonText: string,
  find: RenderOptions["app"],
  blockId: number | null,
  caption: string | null,
  draggedHeight: number | null,
): string {
  let item: { src?: unknown; height?: unknown } | null;
  try {
    item = JSON.parse(jsonText) as typeof item;
  } catch (e) {
    return `<div class="render-error">app error: ${escapeHtml((e as Error).message)}</div>`;
  }
  const id = typeof item?.src === "string" ? /^\/app\/(\d+)$/.exec(item.src)?.[1] : undefined;
  if (id === undefined) return `<div class="render-error">app error: src must be an app's link, such as /app/12</div>`;

  const asked = typeof item?.height === "number" ? item.height : APP_HEIGHT.default;
  const height = draggedHeight ?? Math.round(Math.min(APP_HEIGHT.max, Math.max(APP_HEIGHT.min, asked)));
  const app = find?.(Number(id));
  const body = app
    ? `${appFrame(app)}<div class="app-bar"><span>${escapeHtml(app.name)}</span>` +
      `<a href="${escapeAttr(app.href)}" target="_blank" rel="noopener">Open ↗</a></div>`
    : find
      ? `<div class="app-missing">This app is not available here.</div>`
      : `<div class="app-missing"><a href="/app/${id}" target="_blank" rel="noopener">Open app ${id} ↗</a></div>`;
  return `<div class="app-embed"${blockIdAttr(blockId)} style="--block-h:${height}px">${body}${blockCaption(caption)}${blockBadge(blockId)}</div>`;
}

function renderChartGrid(
  jsonText: string,
  blockId: number | null = null,
  caption: string | null = null,
): string {
  let items: unknown;
  try {
    items = JSON.parse(jsonText);
  } catch (e) {
    return `<div class="render-error">chart-grid error: ${escapeHtml(
      (e as Error).message,
    )}</div>`;
  }
  if (!Array.isArray(items)) {
    return `<div class="render-error">chart-grid error: must be a JSON array of chart configs</div>`;
  }
  const cards = items
    .map((raw, i) => {
      if (typeof raw !== "object" || raw === null) {
        return `<div class="chart-card"><div class="render-error">item ${i}: not an object</div></div>`;
      }
      const { title, ...cfg } = raw as { title?: unknown };
      const safe = escapeAttr(JSON.stringify(cfg));
      const titleHtml =
        title !== undefined && title !== null
          ? `<h4 class="chart-card-title">${escapeHtml(String(title))}</h4>`
          : "";
      return `<div class="chart-card">${titleHtml}<canvas class="chart" data-chart="${safe}"></canvas></div>`;
    })
    .join("");
  return gridBlock("chart-grid", cards, blockId, caption);
}

function buildMd(highlighter: Highlighter): MarkdownIt {
  const md: MarkdownIt = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: false,
    highlight: (code, lang) => {
      const resolved = lang ? resolveLang(lang) : null;
      if (!resolved) {
        return `<pre class="plain"><code>${escapeHtml(code)}</code></pre>`;
      }
      try {
        return highlighter.codeToHtml(code, {
          lang: resolved,
          themes: { light: "github-light", dark: "github-dark" },
        });
      } catch {
        return `<pre class="plain"><code>${escapeHtml(code)}</code></pre>`;
      }
    },
  });

  md.use(anchor, {
    slugify,
    permalink: anchor.permalink.linkInsideHeader({
      symbol: "#",
      placement: "after",
      class: "header-anchor",
    }),
  });

/**
 * ```secret — an encrypted credential. The body is one envelope (or an array)
 * produced by `seal_secret`; the server never sees a key here. Rendered as a
 * small locked button carrying the envelope in `data-secret`; the client
 * prompts for the key and decrypts with WebCrypto on click.
 */
function renderSecretBlock(raw: string, blockId: number | null, caption: string | null): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return `<div class="render-error">secret error: ${escapeHtml((e as Error).message)}</div>`;
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  if (items.length === 0) return `<div class="render-error">secret error: empty array</div>`;
  const buttons = items
    .map((item, i) => {
      let env;
      try {
        env = parseSecretEnvelope(JSON.stringify(item));
      } catch (e) {
        return `<div class="render-error">secret error (item ${i}): ${escapeHtml((e as Error).message)}</div>`;
      }
      const label = env.label ?? "Secret";
      const hint = env.hint ? ` data-hint="${escapeAttr(env.hint)}"` : "";
      return (
        `<div class="secret-card" data-secret="${escapeAttr(JSON.stringify(env))}"${hint}>` +
        `<button type="button" class="secret-btn" title="Click to enter the key and reveal">` +
        `<span class="secret-lock" aria-hidden="true">🔒</span><span class="secret-label">${escapeHtml(label)}</span>` +
        `</button>` +
        `</div>`
      );
    })
    .join("");
  return `<div class="secret-block"${blockIdAttr(blockId)}>${buttons}${blockCaption(caption)}${blockBadge(blockId)}</div>`;
}

  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const rawInfo = (token.info || "").trim();
    const { id: blockId, caption, height, rest } = extractBlockId(rawInfo);
    const info = rest.split(/\s+/)[0].toLowerCase();
    if (info === "mermaid") {
      // Mermaid wipes its host's innerHTML when rendering, so the badge has
      // to live in a wrapper sibling rather than inside <pre class="mermaid">.
      return `<div class="rich-block-mermaid${blockSizedClass(height)}"${blockIdAttr(blockId)}${blockHeightStyle(height)}><pre class="mermaid">${escapeHtml(token.content)}</pre>${blockCaption(caption)}${blockBadge(blockId)}</div>\n`;
    }
    if (info === "chart") {
      return renderChart(token.content, blockId, caption) + "\n";
    }
    if (info === "chart-grid") {
      return renderChartGrid(token.content, blockId, caption) + "\n";
    }
    if (info === "stats") {
      return renderStats(token.content, blockId, caption) + "\n";
    }
    if (info === "steps") {
      return renderSteps(token.content, md, blockId, caption) + "\n";
    }
    if (info === "images") {
      return renderImages(token.content, blockId, caption) + "\n";
    }
    if (info === "file") {
      return renderFileBlock(token.content, blockId, caption) + "\n";
    }
    if (info === "app") {
      return renderApp(token.content, (env as RenderEnv | undefined)?.app, blockId, caption, height) + "\n";
    }
    if (info === "secret") {
      return renderSecretBlock(token.content, blockId, caption) + "\n";
    }
    if (info === "md" || info === "markdown") {
      // Syntax-highlight as markdown source, then wrap in the rich-block
      // frame so a {@N "caption"} annotation produces a badge + caption
      // exactly like mermaid/chart/etc. When the fence has no annotation,
      // blockId is null → frame renders without badge/caption (same look
      // as before for unannotated md fences).
      const code = token.content;
      let body: string;
      try {
        body = highlighter.codeToHtml(code, {
          lang: "markdown",
          themes: { light: "github-light", dark: "github-dark" },
        });
      } catch {
        body = `<pre class="plain"><code>${escapeHtml(code)}</code></pre>`;
      }
      return `<div class="rich-block-md"${blockIdAttr(blockId)}>${body}${blockCaption(caption)}${blockBadge(blockId)}</div>\n`;
    }
    if (info === "html-embed") {
      // Raw HTML for flexible content — richer tables, custom layouts,
      // gradient cards, <details>, inline SVG, iframes. Dropped as-is
      // inside a wrapper div so authors can scope styles via
      // `.html-embed > X`. <script> tags are inert (mounted via
      // dangerouslySetInnerHTML → innerHTML, which doesn't run scripts).
      // We also stamp each `<img>` inside the embed with
      // `data-html-img-block` + `data-html-img-index` so the client's
      // drag-resize hook can target the Nth `<img>` in this specific
      // fence and the server can update its inline `style` in source.
      const annotated = annotateHtmlEmbedImages(token.content, blockId);
      return `<div class="html-embed"${blockIdAttr(blockId)}>\n${annotated}\n${blockCaption(caption)}${blockBadge(blockId)}</div>\n`;
    }
    // ─── Plain code-fence languages eligible for `@N` block ids ───
    // text / typescript / bash get wrapped in a `rich-block-code`
    // container so the hover badge has somewhere to anchor. The
    // highlighted body still comes from Shiki via the default highlight
    // path. The badge only shows when the fence actually has an id —
    // unannotated fences in these languages still render with the
    // wrapper (so future authoring can add an id without changing the
    // surrounding markup) but the badge stays hidden because blockId is
    // null.
    if (CODE_FENCE_BLOCK_LANGS.has(info)) {
      // Rebuild a fresh token so the default highlighter sees a clean
      // info string (without any leftover `{@N}` text in case the
      // extractor missed something) and the language alone.
      const codeToken: Token = Object.assign(
        Object.create(Object.getPrototypeOf(token)),
        token,
        { info, meta: token.meta },
      );
      let body = defaultFence(
        [codeToken, ...tokens.slice(idx + 1)],
        0,
        options,
        env,
        self,
      );
      // Inject `data-block-id` onto the inner <code> element so the
      // existing `[data-block-id]` selectors keep working.
      if (blockId != null) {
        body = body.replace(
          /<code(\s[^>]*)?>/,
          (_m, attrs) => `<code${attrs ?? ""} data-block-id="${blockId}">`,
        );
      }
      return `<div class="rich-block-code language-${escapeAttr(info)}"${blockIdAttr(blockId)}>${body}${blockCaption(caption)}${blockBadge(blockId)}</div>\n`;
    }
    return defaultFence(tokens, idx, options, env, self);
  };

  // ─── Image sizing via the markdown title slot ───
  // Authors can constrain a `![alt](src "...")` image by writing the size
  // inside the title:
  //   "300x200"        → max-width 300, max-height 200
  //   "300x"           → max-width 300 only
  //   "x200"           → max-height 200 only
  //   "w=300 h=200"    → same, can mix with caption text ("photo w=300 h=200")
  // The image always keeps its aspect ratio (max-* + auto on the other axis).
  // Recognized size tokens are stripped from the rendered title attribute.
  const defaultImage = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const tok = tokens[idx];
    const titleIdx = tok.attrIndex("title");
    if (titleIdx >= 0) {
      const raw = tok.attrs![titleIdx][1];
      const parsed = parseImageSize(raw);
      if (parsed) {
        if (parsed.rest) tok.attrs![titleIdx][1] = parsed.rest;
        else tok.attrs!.splice(titleIdx, 1);
        const parts: string[] = [];
        if (parsed.width != null) parts.push(`max-width:${parsed.width}px`);
        if (parsed.height != null) parts.push(`max-height:${parsed.height}px`);
        parts.push("width:auto", "height:auto");
        tok.attrSet("style", parts.join(";"));
      }
    }
    // Per-`src` 0-based occurrence index so the drag-resize endpoint
    // (POST /api/pages/:pid/image-size) can target the correct source
    // line when the same image appears multiple times on a page.
    const srcIdx = tok.attrIndex("src");
    if (srcIdx >= 0) {
      const src = tok.attrs![srcIdx][1];
      env.__imgCounts = env.__imgCounts ?? Object.create(null);
      const n = (env.__imgCounts[src] = (env.__imgCounts[src] ?? 0) + 1) - 1;
      tok.attrSet("data-img-occurrence", String(n));
      tok.attrSet("data-img-src", src);
    }
    const html = defaultImage
      ? defaultImage(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options);
    // A picture on its own line is a figure, so it gets the same
    // `.block-caption` a diagram or chart does, instead of hiding its label
    // in a tooltip nobody hovers to find.
    //
    // The caption is the **alt** text: the short name of what the picture
    // is, which is what a figure caption says. The title slot stays a
    // tooltip — it holds the longer "what am I looking at" description, and
    // spelling that out under every image would bury the page in prose.
    //
    // Read after rendering because markdown-it fills the alt attribute in
    // its own image renderer, from the parsed inline children.
    //
    // A <span> rather than a <div>: this sits inside markdown-it's <p>, and
    // a block-level child there would split the paragraph in the parser's
    // wake. CSS gives it `display: block`.
    if (!tok.meta?.soloImage) return html;
    const caption = (tok.attrGet("alt") ?? "").trim();
    if (!caption) return html;
    return `${html}<span class="block-caption">${escapeHtml(caption)}</span>`;
  };

  // ─── Standalone image paragraphs ───
  // `![alt](src)` alone on its own line is a figure, not a run of text, so
  // it should sit centred like every other block (mermaid, chart, a
  // single-image gallery). Marked here rather than with a CSS `:has()`
  // because the drag-resize hook wraps the <img> at runtime, which would
  // break any selector written against the img being an only child.
  //
  // Only a genuinely solo image counts: a paragraph mixing text with an
  // image is prose and keeps flowing left.
  md.core.ruler.after("inline", "solo-image-paragraph", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== "paragraph_open") continue;
      const inline = tokens[i + 1];
      if (!inline || inline.type !== "inline" || !inline.children) continue;
      const meaningful = inline.children.filter(
        (c) =>
          !(c.type === "text" && c.content.trim() === "") &&
          c.type !== "softbreak",
      );
      const isSolo =
        (meaningful.length === 1 && meaningful[0].type === "image") ||
        (meaningful.length === 3 &&
          meaningful[0].type === "link_open" &&
          meaningful[1].type === "image" &&
          meaningful[2].type === "link_close");
      if (!isSolo) continue;
      tokens[i].attrJoin("class", "img-block");
      // Tell the image renderer it may show its title as a visible caption.
      // Decided here because only this pass knows the image stands alone;
      // whether there is any caption left after size tokens are stripped is
      // the renderer's business.
      const img = meaningful.find((c) => c.type === "image");
      if (img) img.meta = { ...(img.meta ?? {}), soloImage: true };
    }
  });

  // ─── GFM task lists ───
  // Walk tokens in source order and assign a single page-wide 0-based
  // index to every clickable checkbox the page can produce. Two sources:
  //   • GFM `- [ ]` / `- [x]` task-list items — rewritten in-place.
  //   • `<input type="checkbox">` tags inside `html-embed` fences —
  //     stamped with the same class + data-task-index so the click hook
  //     can route them through the same toggle endpoint. We also strip
  //     `disabled` so they become interactive.
  // Order matches what PageStore.toggleTaskAtIndex walks server-side
  // (line-by-line, skipping non-html-embed fences), so click → flip
  // hits the correct source occurrence.
  md.core.ruler.after("inline", "task-checkboxes", (state) => {
    const tokens = state.tokens;
    let idx = 0;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];

      // ─── Markdown table cell — `[ ]`/`[x]` anywhere in a cell ───
      // We walk EVERY text child of the cell's inline token and rewrite
      // each `[ ]` / `[x]` / `[X]` that's followed by whitespace or
      // end-of-cell-text into a clickable checkbox. The boundary check
      // (`(?=\s|$)`) prevents `[xyz]` and the body of a markdown link
      // (`[link](url)`) from being mis-detected — the bracket pair must
      // contain exactly one space/x/X. To keep literal `[x]` as text in
      // a cell (e.g. when documenting the syntax), wrap it in backticks:
      // the cell `` `[x]` `` becomes a `code_inline` token and is skipped.
      if (tok.type === "inline") {
        const prev = tokens[i - 1];
        if (prev && (prev.type === "td_open" || prev.type === "th_open")) {
          const cellRe = /\[([ xX])\](?=\s|$)/g;
          const newChildren: Token[] = [];
          let cellChanged = false;
          for (const child of tok.children ?? []) {
            if (child.type !== "text" || !/\[[ xX]\]/.test(child.content)) {
              newChildren.push(child);
              continue;
            }
            cellRe.lastIndex = 0;
            let lastEnd = 0;
            let matched = false;
            let m: RegExpExecArray | null;
            while ((m = cellRe.exec(child.content)) !== null) {
              matched = true;
              if (m.index > lastEnd) {
                const t = new state.Token("text", "", 0);
                t.content = child.content.slice(lastEnd, m.index);
                newChildren.push(t);
              }
              const done = m[1].toLowerCase() === "x";
              const myIdx = idx++;
              const cb = new state.Token("html_inline", "", 0);
              cb.content = `<input type="checkbox" class="task-list-item-checkbox" data-task-index="${myIdx}"${done ? " checked" : ""}>`;
              newChildren.push(cb);
              lastEnd = m.index + m[0].length;
            }
            if (matched) {
              if (lastEnd < child.content.length) {
                const t = new state.Token("text", "", 0);
                t.content = child.content.slice(lastEnd);
                newChildren.push(t);
              }
              cellChanged = true;
            } else {
              newChildren.push(child);
            }
          }
          if (cellChanged) tok.children = newChildren;
          continue;
        }
      }

      // ─── GFM task list item ───
      if (tok.type === "inline") {
        const prev1 = tokens[i - 1];
        const prev2 = tokens[i - 2];
        if (!prev1 || prev1.type !== "paragraph_open") continue;
        if (!prev2 || prev2.type !== "list_item_open") continue;
        const first = tok.children?.[0];
        if (!first || first.type !== "text") continue;
        const m = /^\[([ xX])\]\s+/.exec(first.content);
        if (!m) continue;
        const done = m[1].toLowerCase() === "x";
        const myIdx = idx++;
        first.content = first.content.slice(m[0].length);
        const checkbox = new state.Token("html_inline", "", 0);
        checkbox.content = `<input type="checkbox" class="task-list-item-checkbox" data-task-index="${myIdx}"${done ? " checked" : ""}> `;
        tok.children = [checkbox, ...(tok.children ?? [])];
        prev2.attrJoin("class", "task-list-item");
        for (let j = i - 3; j >= 0; j--) {
          const t = tokens[j];
          if (t.type === "bullet_list_open" || t.type === "ordered_list_open") {
            t.attrJoin("class", "contains-task-list");
            break;
          }
        }
        continue;
      }

      // ─── html-embed fence — rewrite each <input type="checkbox"> ───
      if (tok.type === "fence") {
        const info = (tok.info || "").trim();
        const lang = info.replace(/\{@\d+\}/, "").split(/\s+/)[0].toLowerCase();
        if (lang !== "html-embed") continue;
        tok.content = tok.content.replace(
          /<input\b([^>]*)>/gi,
          (full, raw: string) => {
            // Only target checkboxes; leave text/number/etc. inputs alone.
            if (!/\btype\s*=\s*['"]checkbox['"]/i.test(raw)) return full;
            const checked = /\bchecked\b/i.test(raw);
            // Keep author-set attrs except the ones we manage.
            const cleaned = raw
              .replace(/\btype\s*=\s*['"]checkbox['"]/i, "")
              .replace(/\bchecked\b/gi, "")
              .replace(/\bdisabled\b/gi, "")
              .replace(/\bdata-task-index\s*=\s*['"][^'"]*['"]/gi, "")
              .replace(/\bclass\s*=\s*['"]([^'"]*)['"]/i, (_m, cls) => {
                const merged = `${cls} task-list-item-checkbox`.trim();
                return `class="${merged}"`;
              })
              .replace(/\s+/g, " ")
              .trim();
            const hasClass = /\bclass\s*=/i.test(cleaned);
            const classAttr = hasClass ? "" : ` class="task-list-item-checkbox"`;
            const myIdx = idx++;
            return `<input type="checkbox"${classAttr} data-task-index="${myIdx}"${checked ? " checked" : ""}${cleaned ? " " + cleaned : ""}>`;
          },
        );
      }
    }
    return false;
  });

  // ─── Table block ids ───
  // Look for `{@N}` sitting on its own paragraph line immediately AFTER
  // a markdown table. Transfer the id to the matching `table_open`
  // token as `data-block-id="N"`, wrap the table in a positioning
  // container, and emit the same hover-revealed `block-badge` button
  // that every other rich block has — so users can copy `@N` / jump to
  // editor from the table corner just like a chart or a stats card.
  // ─── Table cell colours — `{bg=green fg=red}` at the start of a cell ───
  // Strips the marker and puts `cell-bg-*` / `cell-fg-*` classes on the
  // <td>/<th>; the colours are theme tokens, so light/dark both work. Only
  // known keys and colour names count: tables already hold text such as
  // `{id}` or `{ok: true}`, and anything unrecognised must stay literal.
  md.core.ruler.before("task-checkboxes", "table-cell-colors", (state) => {
    const tokens = state.tokens;
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      const cell = tokens[i - 1];
      if (tok.type !== "inline" || (cell.type !== "td_open" && cell.type !== "th_open")) continue;
      const first = tok.children?.[0];
      if (!first || first.type !== "text") continue;
      const parsed = parseCellColorMarker(first.content);
      if (!parsed) continue;
      first.content = first.content.slice(parsed.length);
      for (const cls of parsed.classes) cell.attrJoin("class", cls);
    }
  });

  // ─── Table cell line breaks — `<br>` / `<br/>` / `</br>` / `&#10;` ───
  // A GFM cell is one source line, so a break has to be spelled inline.
  // `html: false` escapes raw tags everywhere; inside a cell only, turn
  // the `<br>` spellings (and a newline decoded from `&#10;` /
  // `&NewLine;`) into a `hardbreak` token. Runs after `text_join` so an
  // entity's `text_special` token has been merged into plain text; code
  // spans are separate tokens, so `` `<br>` `` stays literal.
  md.core.ruler.after("text_join", "table-cell-breaks", (state) => {
    const tokens = state.tokens;
    const breakRe = /[ \t]*(?:<\/?br\s*\/?>|\r?\n)[ \t]*/gi;
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      const cell = tokens[i - 1];
      if (tok.type !== "inline" || (cell.type !== "td_open" && cell.type !== "th_open")) continue;
      const children = tok.children ?? [];
      if (!children.some((c) => c.type === "text" && (breakRe.lastIndex = 0, breakRe.test(c.content)))) continue;
      const out: Token[] = [];
      for (const child of children) {
        if (child.type !== "text") {
          out.push(child);
          continue;
        }
        const parts = child.content.split(breakRe);
        parts.forEach((part, k) => {
          if (k > 0) out.push(new state.Token("hardbreak", "br", 0));
          if (!part) return;
          const t = new state.Token("text", "", 0);
          t.content = part;
          out.push(t);
        });
      }
      tok.children = out;
    }
  });

  md.core.ruler.after("task-checkboxes", "table-block-ids", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== "table_close") continue;
      const pOpen = tokens[i + 1];
      const inline = tokens[i + 2];
      const pClose = tokens[i + 3];
      if (
        !pOpen || pOpen.type !== "paragraph_open" ||
        !inline || inline.type !== "inline" ||
        !pClose || pClose.type !== "paragraph_close"
      ) continue;
      // The annotation paragraph may carry an optional caption:
      //   `{@123}` or `{@123 "caption text"}`.
      const ann = parseAnnotation(inline.content.trim());
      if (!ann || ann.start !== 0 || ann.end !== inline.content.trim().length) {
        // Not a pure annotation paragraph — leave it alone.
        continue;
      }
      // Walk back to the matching table_open (handle nesting in case of
      // any future composite table renderers).
      let openIdx = -1;
      let depth = 1;
      for (let j = i - 1; j >= 0; j--) {
        const t = tokens[j];
        if (t.type === "table_close") depth++;
        else if (t.type === "table_open") {
          depth--;
          if (depth === 0) {
            t.attrSet("data-block-id", String(ann.id));
            openIdx = j;
            break;
          }
        }
      }
      if (openIdx < 0) continue;

      const id = ann.id;
      // Replace the 3-token annotation paragraph with a single html_block
      // that emits the optional caption + badge + closing wrapper `</div>`.
      const closeHtml = new state.Token("html_block", "", 0);
      closeHtml.content = `${blockCaption(ann.caption)}${blockBadge(id)}</div>\n`;
      tokens.splice(i + 1, 3, closeHtml);
      // Insert the opening wrapper just before `table_open`. Splicing at
      // an index ≤ i shifts everything past it by +1, so bump our loop
      // cursor accordingly.
      const openHtml = new state.Token("html_block", "", 0);
      openHtml.content = `<div class="table-wrap">`;
      tokens.splice(openIdx, 0, openHtml);
      i += 1;
    }
    return false;
  });

  // Source coordinates let the reader carry a text selection into Edit raw.
  md.core.ruler.push("source_lines", (state) => {
    if (!state.env?.sourceSelection) return;
    for (const token of state.tokens) {
      if (token.nesting === 1 && token.map) {
        token.attrSet("data-source-line", String(token.map[0]));
        token.attrSet("data-source-end-line", String(token.map[1]));
      }
    }
  });

  return md;
}

/**
 * Extract optional w/h constraints from an image title.
 * Returns null if the title carries no size hint.
 */
export async function renderMarkdown(source: string, opts: RenderOptions = {}): Promise<string> {
  const highlighter = await getHighlighter();
  const md = buildMd(highlighter);
  const env: RenderEnv = { sourceSelection: true, app: opts.app };
  return md.render(source, env);
}

export interface RenderOptions {
  /** Find an app this reader may see. Without it, an app shows as a link. */
  app?: (id: number) => AppEmbed | null;
}

interface RenderEnv {
  sourceSelection: boolean;
  app: RenderOptions["app"];
}

export interface TocEntry {
  level: number;
  id: string;
  text: string;
}

export function buildToc(source: string): TocEntry[] {
  const entries: TocEntry[] = [];
  const lines = source.split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{2,3})\s+(.+?)\s*$/);
    if (!m) continue;
    const level = m[1].length;
    const text = m[2].replace(/\s*#+\s*$/, "");
    entries.push({ level, id: slugify(text), text });
  }
  return entries;
}

/** Colours a table cell may use — theme token names (see theme.css). */
export const CELL_COLORS = ["red", "green", "amber", "blue", "cyan", "purple", "gray"] as const;

/**
 * Parse a leading `{bg=green fg=red}` cell marker. `color` is an alias of
 * `fg`. Returns the classes to apply and how many characters to strip
 * (marker plus following spaces), or null when the text does not start
 * with a marker made only of known keys and colours.
 */
export function parseCellColorMarker(text: string): { classes: string[]; length: number } | null {
  const m = /^\{([^{}]{1,60})\}[ \t]*/.exec(text);
  if (!m) return null;
  const classes: string[] = [];
  for (const part of m[1].trim().split(/\s+/)) {
    const kv = /^(bg|fg|color)=([a-z]+)$/.exec(part);
    if (!kv || !(CELL_COLORS as readonly string[]).includes(kv[2])) return null;
    const cls = `cell-${kv[1] === "bg" ? "bg" : "fg"}-${kv[2]}`;
    if (!classes.includes(cls)) classes.push(cls);
  }
  return classes.length ? { classes, length: m[0].length } : null;
}
