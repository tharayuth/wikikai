import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { KnowledgeStore, KnowledgeMetadata } from "../store/knowledge.js";
import type { PageStore, PageEntry, PageWithStats, EditFeedback } from "../store/pages.js";
import type { ImageMetaWithSrc, ImageStore } from "../store/images.js";
import type { UploadPlace, UploadTicketStore } from "../lib/uploadTickets.js";
import { markDroppedRefs, sweepOrphanedAssets } from "../store/orphanGc.js";
import {
  FILE_MAX_BYTES,
  extractFileHashesSet,
  type FileStore,
} from "../store/files.js";
import {
  extractImageHashesSet,
  mimeForExt,
  sniffImageMime,
  IMAGE_MAX_BYTES,
} from "../store/images.js";
import type { Db } from "../store/db.js";
import type { PromptLogStore, PromptLogEntry } from "../store/promptLog.js";
import type { ActivityLogStore } from "../store/activityLog.js";
import type { PermissionStore } from "../store/permissions.js";
import type { User, UserStore } from "../store/users.js";
import {
  TASK_STATUSES,
  TaskStore,
  type Task,
  type TaskMember,
  type TaskRow,
  type TaskStatus,
} from "../store/tasks.js";
import type { BoardInstructions } from "../store/taskModules.js";
import { NOTE_STATES, NoteStore, type Note } from "../store/notes.js";
import { checkApp } from "../lib/appCheck.js";
import { textOf } from "../lib/appFiles.js";
import {
  APP_MAX_FILES,
  AppStore,
  appUrl,
  assertAppSize,
  assertFileSize,
  type AppFileEntry,
  type AppInfo,
  type AppRow,
} from "../store/apps.js";
import { FILE_TYPES, ProjectFileStore, type FileType, type ProjectFile } from "../store/projectFiles.js";
import { getCallContext } from "../lib/callContext.js";
import { assertProjectAccess } from "../lib/permissions.js";
import { formatSecretFence, sealSecret, unsealSecret } from "../lib/secret.js";
import { findSecretFences } from "../lib/secretFences.js";
import {
  stripInlineStyles,
  stripHtmlEmbedStylesInMarkdown,
} from "../lib/htmlStrip.js";
import {
  EXAMPLE_KINDS,
  exampleOutline,
  readExample,
  type ExampleKind,
  type ExampleOutlineEntry,
} from "./examples.js";

export interface HandlerContext {
  publicBaseUrl: string;
  /** Defaults to true. When false, project-level ACL is bypassed. */
  projectAclEnabled?: boolean;
  /** Realpath'd allowed roots for `add_image({ path })`. Empty/undefined
   *  ⇒ local-path import disabled (the default). */
  imageImportRoots?: string[];
  /** True iff local-path image import is enabled. */
  imageImportEnabled?: boolean;
  /** Server-side default key for `seal_secret` / `reveal_secret`
   *  (`WIKIKAI_SECRET_KEY`). Null/undefined ⇒ every call must pass `key`. */
  secretKey?: string | null;
  /** How long an unreferenced image / attachment survives before the orphan
   *  sweep may delete it. Defaults to `ORPHAN_GRACE_MS` (7 days). */
  orphanGraceMs?: number;
  /** Issues `get_upload_url` links. Undefined ⇒ the tool reports that
   *  uploads are unavailable. */
  uploadTickets?: UploadTicketStore;
  /** Longest side of the copy `get_image` inlines by default. */
  imageReadMaxEdge?: number;
}

/** Default for `HandlerContext.imageReadMaxEdge`: legible screenshot text
 *  at roughly half the image tokens of a 1x desktop capture. */
export const DEFAULT_IMAGE_READ_MAX_EDGE = 1280;

/** Below this width a figure shown across the ~720px article column is
 *  upscaled on a 2x (HiDPI) screen and looks soft. */
const CRISP_COLUMN_WIDTH = 1440;

/** Advice returned with an upload: the causes of soft-looking figures. */
function imageWarnings(meta: { mime: string; width: number | null }): string[] {
  const out: string[] = [];
  const raster = meta.mime !== "image/svg+xml" && meta.mime !== "image/gif";
  if (raster && meta.width != null && meta.width < CRISP_COLUMN_WIDTH) {
    const crisp = Math.floor(meta.width / 2);
    out.push(
      `Only ${meta.width}px wide: on HiDPI (2x) screens it stays sharp up to about ${crisp}px on screen, e.g. a "${crisp}x" size hint. For a full-column figure (~720px) capture it at 2x instead (deviceScaleFactor: 2).`,
    );
  }
  if (meta.mime === "image/jpeg") {
    out.push(
      "JPEG: fine for photos, but a screenshot of UI or text should be PNG — JPEG smears text edges.",
    );
  }
  return out;
}

/** `![alt](src)` for an uploaded image — a path, never an absolute URL. */
function imageMarkdown(src: string, alt: string | null): string {
  return `![${(alt ?? "").replace(/[[\]\s]+/g, " ").trim()}](${src})`;
}

const NO_BASE64_HINT =
  "For a file on your machine, call get_upload_url and send it with curl — base64 uploads are not accepted over MCP.";

/**
 * Read a local image file off the server's own disk for `add_image({ path })`.
 * Security: only reachable via the (token-gated) MCP `add_image` tool — the
 * `/api/images` browser route never forwards `path`. Defends against:
 *   • disabled-by-default — throws unless the operator set import roots;
 *   • traversal + symlink escape — `realpath` + `path.relative` containment;
 *   • non-regular files / oversize — `fstat` on the open fd before reading.
 * Returns the bytes plus the resolved mime (explicit override > magic-byte
 * sniff > file extension).
 */
function readLocalImageFile(
  rawPath: string,
  ctx: HandlerContext,
  mimeOverride: string | undefined,
): { buffer: Buffer; mime: string } {
  const { buffer, resolved } = readLocalBytes(rawPath, ctx, IMAGE_MAX_BYTES, "image");
  const ext = path.extname(resolved).replace(/^\./, "").toLowerCase();
  const mime = mimeOverride ?? sniffImageMime(buffer) ?? mimeForExt(ext);
  if (!mime) {
    throw new Error(
      `cannot determine image mime type from ${path.basename(resolved)} — pass mime_type explicitly`,
    );
  }
  return { buffer, mime };
}

/** Shared sandboxed read for `add_image({ path })` and `add_file({ path })`:
 *  import-root containment, realpath, fstat-on-fd, size cap. `what` only
 *  flavours the error messages. */
function readLocalBytes(
  rawPath: string,
  ctx: HandlerContext,
  maxBytes: number,
  what: "image" | "file",
): { buffer: Buffer; resolved: string } {
  const roots = ctx.imageImportRoots ?? [];
  if (!ctx.imageImportEnabled || roots.length === 0) {
    throw new Error(
      `local-path ${what} import is disabled on this server (WIKIKAI_IMAGE_IMPORT_ROOTS is not set). ${NO_BASE64_HINT}`,
    );
  }
  if (!path.isAbsolute(rawPath)) {
    throw new Error("`path` must be an absolute path");
  }
  let resolved: string;
  try {
    resolved = fs.realpathSync(rawPath);
  } catch {
    throw new Error(`${what} not found`);
  }
  const contained = roots.some((root) => {
    const rel = path.relative(root, resolved);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  });
  if (!contained) {
    throw new Error("`path` resolves outside the allowed import root(s)");
  }
  // Open once and stat the fd (not the path) so a symlink swap between the
  // realpath check and the read cannot redirect us.
  const fd = fs.openSync(resolved, "r");
  let buffer: Buffer;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error("`path` is not a regular file");
    if (st.size === 0) throw new Error(`${what} is empty`);
    if (st.size > maxBytes) {
      throw new Error(`${what} too large: ${st.size} bytes (max ${maxBytes})`);
    }
    buffer = Buffer.allocUnsafe(st.size);
    let off = 0;
    while (off < st.size) {
      const n = fs.readSync(fd, buffer, off, st.size - off, off);
      if (n === 0) break;
      off += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { buffer, resolved };
}

function urlFor(ctx: HandlerContext, kid: number, pid?: number, line?: number): string {
  const base = ctx.publicBaseUrl.replace(/\/$/, "");
  // Symbol convention (self-documenting URL):
  //   &N  in the path     → knowledge id (the whole document)
  //   #N  in the fragment → page id (a tab inside a document)
  //   :L  on the fragment → line number within the page
  // Examples:
  //   /&2            knowledge &2
  //   /&2/#6         knowledge &2, page #6
  //   /&2/#6:42      knowledge &2, page #6, line 42
  let url = `${base}/&${kid}`;
  if (pid !== undefined) {
    url += `/#${pid}`;
    if (line !== undefined) url += `:${line}`;
  }
  return url;
}

function withUrl<T extends { id: number }>(ctx: HandlerContext, k: T): T & { url: string } {
  return { ...k, url: urlFor(ctx, k.id) };
}

/** Merge a handler's base response with the scoped mutation feedback
 *  (Phase 2a, &50 #324). Undefined optional fields are dropped so a no-op
 *  edit returns a lean shape. `page_hash` is always present. */
function withFeedback<B extends object>(base: B, r: EditFeedback): B & EditFeedback {
  return {
    ...base,
    status: r.status,
    ...(r.changed_range ? { changed_range: r.changed_range } : {}),
    ...(r.changed_range_hash ? { changed_range_hash: r.changed_range_hash } : {}),
    page_hash: r.page_hash,
    ...(r.affected ? { affected: r.affected } : {}),
  };
}

function pageWithUrl<T extends { id: number; knowledge_id: number }>(
  ctx: HandlerContext,
  p: T,
): T & { url: string } {
  return { ...p, url: urlFor(ctx, p.knowledge_id, p.id) };
}

// ─────────── Knowledge schemas ───────────
//
// These schemas are also the MCP input schemas (server.ts registers their
// shapes), so every `.describe()` here is text an agent pays for on each
// session. Describe only what the name and type don't already say.

const SESSION_NOTE = "Claude Code session UUID (`claude --resume <id>`), if known.";

const TOKENS_NOTE = "Tokens spent producing this document, if known.";

const VERSION_NOTE =
  "Page `version` from read_page, get_block, get_knowledge or a previous edit. The call fails (STALE) if the page changed since.";

const TABLE_ROWS_NOTE = "Raw table rows like `| a | b |`: each starts and ends with `|`, one line each.";

const TABLE_ID_NOTE = "Table block id (the N of `@N`).";

const FirstPageSchema = z
  .object({
    title: z.string().min(1).max(200),
    content: z.string(),
    summary: z.string().max(500).optional(),
    keywords: z.array(z.string().max(60)).max(20).optional(),
  })
  .describe("Create the first page in the same call (same fields as add_page).");

export const AddKnowledgeSchema = z.object({
  title: z.string().min(1).max(200),
  project: z
    .string()
    .min(1, "project is required")
    .max(100)
    .describe("Group name, e.g. the repo. Access control is per project."),
  session_id: z.string().max(200).optional().describe(SESSION_NOTE),
  user_prompt: z
    .string()
    .max(8000)
    .optional()
    .describe("The user's request that led to this document, verbatim. Shown in the portal."),
  tokens_used: z.number().int().min(0).optional().describe(TOKENS_NOTE),
  tags: z.array(z.string().max(60)).max(20).optional(),
  author: z.string().max(100).optional(),
  first_page: FirstPageSchema.optional(),
});

export const EditKnowledgeSchema = z
  .object({
    id: z.number().int().positive(),
    title: z.string().min(1).max(200).optional(),
    project: z.string().min(1, "project is required").max(100).optional(),
    session_id: z.string().max(200).optional().describe(SESSION_NOTE),
    user_prompt: z
      .string()
      .max(8000)
      .optional()
      .describe("Replaces the document's stored origin prompt — omit unless you mean to change it."),
    tokens_used: z.number().int().min(0).optional().describe(TOKENS_NOTE),
    tags: z.array(z.string().max(60)).max(20).optional().describe("Replaces the whole tag list."),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.project !== undefined ||
      v.session_id !== undefined ||
      v.user_prompt !== undefined ||
      v.tokens_used !== undefined ||
      v.tags !== undefined,
    { message: "at least one field" },
  );

export const ListKnowledgeSchema = z.object({
  project: z.string().optional(),
  session_id: z.string().optional(),
  tag: z.string().optional(),
  search: z
    .string()
    .optional()
    .describe("Substring of title, project, tags or user_prompt. For page content use the search tool."),
  limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
  offset: z.number().int().min(0).optional(),
});

export const GetKnowledgeSchema = z.object({
  id: z.number().int().positive(),
  include_pages: z.boolean().optional().describe("Default true."),
});

export const DeleteKnowledgeSchema = z.object({
  id: z.number().int().positive(),
});

export const GetOutlineSchema = z.object({
  knowledge_id: z.number().int().positive(),
  include_blocks: z.boolean().optional().describe("Default true. false = headings only."),
});

// ─────────── Page schemas ───────────

const USER_PROMPT_EDIT_NOTE =
  "The user's request behind this edit, verbatim, if it says why; kept in the prompt log.";

const PAGE_CONTENT_NOTE = [
  "Page markdown (GFM). Fences that render specially:",
  "```mermaid diagram · ```chart / ```chart-grid (Chart.js) · ```stats KPI cards · ```steps numbered steps · ```images grid · ```file (from add_file) · ```app a running app (from add_app) · ```secret (from seal_secret) · ```html-embed raw HTML, only when nothing else fits (its inline styles cost tokens).",
  "stats, steps, chart, chart-grid and images take a JSON body. Anything else still saves but renders as a red error box that reading the page back won't reveal:",
  'stats `[{"num":"1,247","label":"Users","color":"green"}]` (color: purple|blue|green|amber|red|cyan) · steps `[{"title":"…","body":"markdown"}]` · chart `{"type":"bar","data":{"labels":[…],"datasets":[…]}}` · chart-grid `[<chart>,…]` · images `[{"src":"/img/…","alt":"…","caption":"…"}]`.',
  "Use plain markdown tables for tabular data; the table tools work on them.",
  'Every fence and table gets a global id `@N`, stamped on save (```mermaid {@N}, or a `{@N}` line under a table). Caption each block so summaries can say what it is: write `{@0 "caption"}` on a new block (```mermaid {@0 "Login flow"}, or `{@0 "…"}` on its own line after a table) and the server assigns the id. When rewriting, keep existing `{@N …}` annotations as they are.',
  "Images: paste the `markdown` from get_upload_url. Checkboxes: `- [ ]` items or `[ ]` in table cells. get_example has a template for each.",
].join("\n");

export const AddPageSchema = z.object({
  knowledge_id: z.number().int().positive(),
  title: z.string().min(1).max(200).describe("Tab label."),
  content: z.string().describe(PAGE_CONTENT_NOTE),
  position: z.number().int().min(1).optional().describe("1-based; default last."),
  summary: z.string().max(500).optional().describe("One-line tab tooltip."),
  keywords: z.array(z.string().max(60)).max(20).optional().describe("Extra search terms."),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const EditPageSchema = z
  .object({
    page_id: z.number().int().positive(),
    title: z.string().min(1).max(200).optional(),
    content: z
      .string()
      .optional()
      .describe(
        "The whole new page (rules as in add_page). Copy every `{@N …}` annotation you keep — blocks written without theirs get new ids and lose captions.",
      ),
    summary: z.string().max(500).optional(),
    keywords: z.array(z.string().max(60)).max(20).optional(),
    user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.content !== undefined ||
      v.summary !== undefined ||
      v.keywords !== undefined,
    { message: "at least one field" },
  );

export const DeletePageSchema = z.object({
  page_id: z.number().int().positive(),
});

export const ReorderPagesSchema = z.object({
  knowledge_id: z.number().int().positive(),
  order: z.array(z.number().int().positive()).min(1).describe("Every page id of the document, in the new order."),
});

export const MovePageSchema = z
  .object({
    page_id: z.number().int().positive(),
    before: z.number().int().positive().optional().describe("Put it right before this page id."),
    after: z.number().int().positive().optional().describe("Put it right after this page id."),
    position: z.number().int().min(1).optional().describe("1-based slot (1 = first)."),
    knowledge_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Target document, to move the page to another one."),
    user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
  })
  .refine((v) => [v.before, v.after, v.position].filter((x) => x !== undefined).length <= 1, {
    message: "pass only one of `before`, `after` or `position`",
  })
  .refine(
    (v) =>
      v.knowledge_id !== undefined ||
      v.before !== undefined ||
      v.after !== undefined ||
      v.position !== undefined,
    { message: "pass `before`, `after` or `position`, or `knowledge_id` to move to another document" },
  );

/** Portal drag-to-another-document route; MCP reaches this via move_page. */
export const MovePageToKnowledgeSchema = z.object({
  page_id: z.number().int().positive(),
  knowledge_id: z.number().int().positive(),
  position: z.number().int().min(1).optional(),
  user_prompt: z.string().max(2000).optional(),
});

export const ReadPageSchema = z.object({
  page_id: z.number().int().positive(),
  line_start: z.number().int().min(1).optional().describe("1-based, inclusive."),
  line_end: z.number().int().min(1).optional().describe("Inclusive; default last line."),
  mode: z
    .enum(["full", "summary"])
    .optional()
    .describe("Default: summary for a whole page, full for a line range."),
  include_styles: z
    .boolean()
    .optional()
    .describe(
      "Keep `style` attributes in html-embed blocks (stripped by default to save tokens). Needed to edit such a page without losing its styles.",
    ),
  absolute_image_urls: z
    .boolean()
    .optional()
    .describe("Rewrite `/img/…` as absolute URLs, for showing images outside the portal. Omits `hash`."),
});

const CARRY_IDS_NOTE =
  "`{@N}` annotations in the replaced text carry over to the first fence or table in the new text that lacks one, so a converted block keeps its id.";

export const EditLinesSchema = z.object({
  page_id: z.number().int().positive(),
  line_start: z.number().int().min(1),
  line_end: z.number().int().min(1),
  new_text: z.string().describe(`Replacement lines; "" deletes the range. ${CARRY_IDS_NOTE}`),
  expected_hash: z
    .string()
    .optional()
    .describe("`hash` of exactly this line range from read_page, or the previous edit's `changed_range_hash`."),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const EditSectionSchema = z.object({
  page_id: z.number().int().positive(),
  heading: z.string().min(1).describe('The heading line exactly, e.g. "## 3. Performance".'),
  new_content: z
    .string()
    .describe(`New body under the heading (a repeated heading line at the top is dropped). ${CARRY_IDS_NOTE}`),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const ReplaceTextSchema = z.object({
  knowledge_id: z.number().int().positive(),
  page_id: z.number().int().positive().optional().describe("Only this page (must belong to knowledge_id)."),
  find: z.string().min(1).describe("Literal text, not a regex."),
  replace: z.string(),
  count: z.number().int().min(1).optional().describe("Most replacements in total; default all."),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const GetPromptLogSchema = z.object({
  knowledge_id: z.number().int().positive(),
  limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
  offset: z.number().int().min(0).optional(),
});

export const ToggleTaskSchema = z.object({
  page_id: z.number().int().positive(),
  index: z.number().int().min(0).describe("0-based position of the checkbox among all checkboxes on the page."),
  expected_version: z.number().int().positive().optional().describe(VERSION_NOTE),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const SearchSchema = z.object({
  query: z
    .string()
    .min(1)
    .describe("A whole-sentence question works best, in Thai, English or both. `&N`, `#N`, `@N`, `T12` or `N12` jumps to that document, page, block, task or note."),
  project: z.string().optional(),
  projects: z.array(z.string()).optional().describe("Several projects (combined with `project`)."),
  knowledge_id: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(200).optional().describe("Default 50."),
  include_archived: z.boolean().optional().describe("Include archived items."),
});

const IMPORT_PATH_NOTE =
  "Absolute path of a file already on the server, under WIKIKAI_IMAGE_IMPORT_ROOTS. Files on your machine: use get_upload_url.";

const PLACE_FIELDS = {
  project: z
    .string()
    .optional()
    .describe("Keep it in this project's Files. Unset, it goes after 7 days if nothing uses it."),
  folder: z
    .string()
    .max(1000)
    .optional()
    .describe("Path like `payment/slips`; made if missing."),
};

export const AddImageSchema = z
  .object({
    data_base64: z
      .string()
      .min(4)
      .optional()
      .describe("Internal: the portal's upload route. Not exposed over MCP."),
    path: z.string().min(1).optional().describe(IMPORT_PATH_NOTE),
    mime_type: z
      .enum([
        "image/png",
        "image/jpeg",
        "image/jpg",
        "image/gif",
        "image/webp",
        "image/svg+xml",
      ])
      .optional()
      .describe("Override the type detected from the bytes."),
    alt: z
      .string()
      .max(500)
      .optional()
      .describe("Alt text for the returned markdown — shown as the caption when the image stands alone in a paragraph."),
    filename: z
      .string()
      .max(255)
      .optional()
      .describe("Internal: the original filename from the portal's upload route. Not exposed over MCP."),
    ...PLACE_FIELDS,
  })
  .superRefine((v, ctx) => {
    const hasPath = typeof v.path === "string" && v.path.length > 0;
    const hasB64 = typeof v.data_base64 === "string" && v.data_base64.length > 0;
    if (!hasPath && !hasB64) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `add_image needs \`path\` — a file on the server. ${NO_BASE64_HINT}`,
      });
    }
    if (hasPath && hasB64) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "supply exactly one of `path` or `data_base64`",
      });
    }
    if (hasB64 && !v.mime_type) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "`mime_type` is required when sending `data_base64`",
      });
    }
  });

export const AddFileSchema = z
  .object({
    data_base64: z
      .string()
      .min(4)
      .optional()
      .describe("Internal: tests and server-side callers. Not exposed over MCP."),
    path: z.string().min(1).optional().describe(IMPORT_PATH_NOTE),
    name: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe("Download filename; default the path's basename."),
    mime_type: z.string().max(200).optional().describe("Default: from the filename extension."),
    description: z.string().max(1000).optional().describe("One line shown on the card."),
    ...PLACE_FIELDS,
  })
  .superRefine((v, ctx) => {
    const hasPath = typeof v.path === "string" && v.path.length > 0;
    const hasB64 = typeof v.data_base64 === "string" && v.data_base64.length > 0;
    if (!hasPath && !hasB64) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `add_file needs \`path\` — a file on the server. ${NO_BASE64_HINT}`,
      });
    }
    if (hasPath && hasB64) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "supply exactly one of `path` or `data_base64`",
      });
    }
    if (hasB64 && !v.name) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "`name` is required when sending `data_base64`",
      });
    }
  });

export const GetUploadUrlSchema = z.object(PLACE_FIELDS);

export const ListFilesSchema = z.object({
  project: z.string(),
  folder: z.string().optional().describe("Path; includes folders below it."),
  type: z.enum([...FILE_TYPES, "app"]).optional(),
  query: z.string().optional().describe("Text in the path."),
  unused: z.boolean().optional().describe("true: only what nothing uses."),
  limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
});

export const EditFileSchema = z.object({
  id: z.number().int().positive().describe("From list_files, or an upload's `file_id`."),
  name: z.string().optional().describe("The extension always stays."),
  folder: z.string().max(1000).optional().describe("Path, made if missing; `\"\"` is the top level."),
});

const APP_FILES_NOTE =
  "`content`, or `from`: the `src` of an upload, for a file already on your machine.";

const AppFileSchema = z
  .object({ path: z.string(), content: z.string().optional(), from: z.string().optional() })
  .refine((f) => (f.content === undefined) !== (f.from === undefined), "give each file either `content` or `from`");

export const AddAppSchema = z.object({
  project: z.string(),
  name: z.string(),
  description: z.string().max(1000).optional().describe("One line: what it shows."),
  folder: z.string().max(1000).optional().describe("Path in the project's Files."),
  files: z.array(AppFileSchema).min(1).max(APP_MAX_FILES).describe(`Include index.html, which is what opens. ${APP_FILES_NOTE}`),
});

export const ReadAppSchema = z.object({
  id: z.number().int().positive(),
  path: z.string().optional().describe("Read this file. Unset: the app's details, file list and versions."),
  line_start: z.number().int().min(1).optional(),
  line_end: z.number().int().min(1).optional(),
  version: z.number().int().positive().optional().describe("Default: the current one."),
});

export const EditAppSchema = z.object({
  id: z.number().int().positive(),
  replace: z
    .array(z.object({ path: z.string(), find: z.string(), replace: z.string(), all: z.boolean().optional() }))
    .max(APP_MAX_FILES)
    .optional()
    .describe("Exact text, found once in the file unless `all`."),
  write: z.array(AppFileSchema).max(APP_MAX_FILES).optional().describe(`Files to add or overwrite. ${APP_FILES_NOTE}`),
  remove: z.array(z.string()).optional().describe("Paths."),
  restore: z.number().int().positive().optional().describe("Go back to this version's files."),
  note: z.string().max(500).optional().describe("What changed, for the list of versions."),
  name: z.string().optional(),
  description: z.string().max(1000).optional(),
  folder: z.string().max(1000).optional().describe("Path; `\"\"` is the top level."),
});

export const SealSecretSchema = z.object({
  text: z
    .string()
    .min(1)
    .max(64_000)
    .describe("The credential: a password, token, key file, or a short `user: x / pass: y` block."),
  label: z
    .string()
    .max(200)
    .optional()
    .describe('Shown in the clear on the button: what the secret is (e.g. "prod DB password"), never its value.'),
  hint: z
    .string()
    .max(200)
    .optional()
    .describe('Shown in the clear: which key unlocks it (e.g. "team vault passphrase").'),
  key: z
    .string()
    .min(1)
    .optional()
    .describe("Passphrase from the user. Omit to use the server's WIKIKAI_SECRET_KEY. Never invent one."),
});

export const RevealSecretSchema = z
  .object({
    block_id: z.number().int().positive().optional().describe("The secret block's `@N`."),
    page_id: z.number().int().positive().optional().describe("Or the page holding it."),
    label: z.string().optional().describe("With page_id: pick by label (case-insensitive)."),
    index: z.number().int().min(0).optional().describe("With page_id: 0-based position among the page's secrets."),
    key: z
      .string()
      .min(1)
      .optional()
      .describe("Passphrase (the block's hint says which). Omit to try the server's WIKIKAI_SECRET_KEY."),
  })
  .refine((v) => v.block_id != null || v.page_id != null, {
    message: "pass block_id or page_id",
  });

export const GetImageSchema = z
  .object({
    hash: z.string().regex(/^[a-f0-9]{64}$/i).optional().describe("SHA-256 of the image. Or pass `src`."),
    src: z.string().optional().describe("`/img/<hash>.<ext>`."),
    max_bytes: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Send metadata only when the inline copy is bigger; default 6MB."),
    mode: z
      .enum(["meta", "full"])
      .optional()
      .describe("meta = metadata only, no pixels (cheapest). Default full."),
    max_edge: z
      .number()
      .int()
      .min(64)
      .max(8192)
      .optional()
      .describe("Longest side of the inline copy in px; default 1280. Never enlarges a raster."),
    original: z.boolean().optional().describe("Send the stored file at full size (SVG is still rasterized)."),
  })
  .refine((v) => !!v.hash !== !!v.src, {
    message: "pass exactly one of hash or src",
  });

export const GetBlockSchema = z.object({
  id: z.number().int().positive().describe("The N of `@N`."),
  summary: z
    .boolean()
    .optional()
    .describe("Skip the body; tables add `columns` and `row_count`."),
  include_styles: z
    .boolean()
    .optional()
    .describe("Keep html-embed `style` attributes (stripped by default). Writing back stripped HTML deletes the styles."),
});

export const SetBlockCaptionSchema = z.object({
  id: z.number().int().positive().describe("The N of `@N`."),
  caption: z.string().max(500).nullable().describe('null or "" removes it.'),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const FindTableRowsSchema = z.object({
  block_id: z.number().int().positive().describe(TABLE_ID_NOTE),
  q: z.string().min(1).optional().describe("Case-insensitive substring of any cell."),
  where: z.record(z.string()).optional().describe("Exact, case-sensitive `{column: value}` matches, all required."),
  columns: z.array(z.string()).optional().describe("Search `q` in these columns only."),
  limit: z.number().int().min(1).max(500).optional().describe("Default 50."),
});

export const GetTableRowsSchema = z.object({
  block_id: z.number().int().positive().describe(TABLE_ID_NOTE),
  start: z.number().int().describe("0-based data row; negative counts from the end (-1 = last)."),
  end: z.number().int().optional().describe("Inclusive; negative counts from the end. Or pass `offset`."),
  offset: z.number().int().min(1).optional().describe("Number of rows from `start`."),
  limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
});

export const GetTableRowsWithCheckboxSchema = z.object({
  block_id: z.number().int().positive().describe(TABLE_ID_NOTE),
  checked: z
    .boolean()
    .optional()
    .describe("true = every box ticked, false = none ticked (mixed rows excluded). Omit for all rows with a box."),
  limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
});

export const UpdateTableRowsSchema = z.object({
  block_id: z.number().int().positive().describe(TABLE_ID_NOTE),
  start: z.number().int().describe("0-based data row; negative counts from the end."),
  end: z.number().int().optional().describe("Inclusive. Or pass `offset`."),
  offset: z.number().int().min(1).optional().describe("Number of rows from `start`."),
  new_rows: z.array(z.string()).describe(`${TABLE_ROWS_NOTE} Any count; [] deletes the range.`),
  expected_version: z.number().int().positive().optional().describe(VERSION_NOTE),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const AppendTableRowsSchema = z.object({
  block_id: z.number().int().positive().describe(TABLE_ID_NOTE),
  new_rows: z.array(z.string()).min(1).describe(TABLE_ROWS_NOTE),
  expected_version: z.number().int().positive().optional().describe(VERSION_NOTE),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const InsertTableRowsSchema = z.object({
  block_id: z.number().int().positive().describe(TABLE_ID_NOTE),
  at: z.number().int().min(0).describe("0-based data row to insert before; row_count appends."),
  new_rows: z.array(z.string()).min(1).describe(TABLE_ROWS_NOTE),
  expected_version: z.number().int().positive().optional().describe(VERSION_NOTE),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const InsertLinesSchema = z.object({
  page_id: z.number().int().positive(),
  at: z.number().int().min(1).describe("1-based line to insert before; total_lines + 1 appends."),
  new_text: z.string(),
  expected_hash: z
    .string()
    .optional()
    .describe("`hash` of line `at` from read_page({ line_start: at, line_end: at })."),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const AddLinesSchema = z.object({
  page_id: z.number().int().positive(),
  new_text: z.string(),
  expected_hash: z.string().optional().describe("`hash` of the page's last line from read_page."),
  user_prompt: z.string().max(2000).optional().describe(USER_PROMPT_EDIT_NOTE),
});

export const GetExampleSchema = z.object({
  kind: z
    .enum(EXAMPLE_KINDS)
    .optional()
    .describe("Default full: a sample page mixing several blocks."),
  outline_only: z.boolean().optional().describe("Headings and line numbers only."),
  line_start: z.number().int().min(1).optional(),
  line_end: z.number().int().min(1).optional(),
});

// ─────────── Types ───────────

// ─── Project tasks ───

const TASK_ASSIGNEE_NOTE = "me, or a member's name or email.";
const TASK_DATE_NOTE = "YYYY-MM-DD.";

const TASK_COLUMN_NOTE = "Column name in the module; status follows it.";

/** How many comments get_task returns unasked: a long-running task gathers many. */
const DEFAULT_COMMENTS = 20;

const TaskLinkSchema = z.object({
  url: z.string().max(2000).describe("http(s) URL or path like /&3/#12."),
  label: z.string().max(200).optional(),
});

const TaskPlacementSchema = z
  .enum(["top", "bottom"])
  .optional()
  .describe("Queue position within its status.");

export const AddTaskSchema = z.object({
  project: z.string().min(1).max(100),
  title: z.string().min(1).max(300),
  description: z.string().max(20000).optional().describe("Markdown. Link a wiki page for long material."),
  status: z.enum(TASK_STATUSES).optional().describe("Default todo."),
  assignee: z.string().max(200).optional().describe(TASK_ASSIGNEE_NOTE),
  start_date: z.string().optional().describe(TASK_DATE_NOTE),
  due_date: z.string().optional().describe(TASK_DATE_NOTE),
  labels: z.array(z.string().max(50)).max(20).optional(),
  links: z.array(TaskLinkSchema).max(50).optional(),
  session_id: z.string().max(200).optional().describe(SESSION_NOTE),
  position: TaskPlacementSchema,
  module: z.string().min(1).max(50).optional().describe("Module name. Default: the first."),
  column: z.string().min(1).max(50).optional().describe(TASK_COLUMN_NOTE),
  milestone: z.string().min(1).max(100).optional().describe("Milestone name."),
});

export const ListTasksSchema = z
  .object({
    project: z.string().min(1).max(100),
    status: z.array(z.enum(TASK_STATUSES)).optional().describe("Default todo, doing, review."),
    assignee: z.string().max(200).optional().describe(TASK_ASSIGNEE_NOTE),
    label: z.string().max(50).optional(),
    include_archived: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
    module: z.string().min(1).max(50).optional().describe("Only this module."),
    next: z.boolean().optional().describe("Only the next task to claim. Combines only with `module`."),
  })
  .refine(
    (v) =>
      !v.next ||
      (v.status === undefined &&
        v.assignee === undefined &&
        v.label === undefined &&
        v.include_archived === undefined &&
        v.limit === undefined),
    { message: "next cannot be combined with other filters" },
  );

export const EditBoardInstructionsSchema = z.object({
  project: z.string(),
  module: z.string().optional().describe("Default General."),
  text: z.string().describe("Plain text. Replaces all of it; empty clears."),
  expected_version: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("`version` from list_tasks. Needed once the board has instructions."),
});

export const GetTaskSchema = z.object({
  task_id: z.number().int().positive(),
  all_comments: z.boolean().optional().describe(`Default: only the latest ${DEFAULT_COMMENTS}.`),
});

export const AddTaskCommentSchema = z.object({
  task_id: z.number().int().positive(),
  body: z.string().min(1).describe("Markdown."),
});

export const EditTaskSchema = z.object({
  task_id: z.number().int().positive(),
  expected_version: z
    .number()
    .int()
    .positive()
    .describe("`version` from your last task call. STALE if the task changed since."),
  title: z.string().min(1).max(300).optional(),
  description: z.string().max(20000).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  assignee: z.string().max(200).nullable().optional().describe(`${TASK_ASSIGNEE_NOTE} null clears.`),
  start_date: z.string().nullable().optional().describe(`${TASK_DATE_NOTE} null clears.`),
  due_date: z.string().nullable().optional().describe(`${TASK_DATE_NOTE} null clears.`),
  labels: z.array(z.string().max(50)).max(20).optional().describe("Replaces the whole list."),
  session_id: z.string().max(200).nullable().optional().describe(SESSION_NOTE),
  blocked_reason: z
    .string()
    .max(1000)
    .nullable()
    .optional()
    .describe("Why work stopped; `next` skips it. null clears."),
  add_links: z.array(TaskLinkSchema).max(50).optional(),
  remove_link_ids: z.array(z.number().int().positive()).max(50).optional(),
  archived: z.boolean().optional(),
  position: TaskPlacementSchema,
  module: z.string().min(1).max(50).optional().describe("Move to this module."),
  column: z.string().min(1).max(50).nullable().optional().describe(`${TASK_COLUMN_NOTE} null: the built-in column.`),
  milestone: z.string().min(1).max(100).nullable().optional().describe("Milestone name. null clears."),
});

// Lengths and counts are left to NoteStore, which checks them anyway: these
// schemas are sent to every client in every session.
export const AddNoteSchema = z.object({
  project: z.string(),
  title: z.string().optional(),
  body: z.string().optional().describe("Plain text, not markdown."),
  items: z
    .array(z.object({ text: z.string(), checked: z.boolean().optional() }))
    .optional()
    .describe("Makes it a checklist."),
  labels: z.array(z.string()).optional(),
  pinned: z.boolean().optional(),
});

export const ListNotesSchema = z.object({
  project: z.string().optional().describe("Default: every project you can see."),
  query: z.string().optional().describe("Text in the title, body, list items or labels."),
  state: z.enum(NOTE_STATES).optional().describe("Default active."),
  limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
});

export const GetNoteSchema = z.object({
  note_id: z.number().int().positive(),
});

export const EditNoteSchema = z.object({
  note_id: z.number().int().positive(),
  expected_version: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("`version` from your last note call. Needed to change title, body, items or labels; STALE if it changed."),
  title: z.string().optional(),
  body: z.string().optional().describe("Plain text, not markdown."),
  items: z
    .array(
      z.object({
        id: z.number().int().positive().optional().describe("Keep it when editing an item."),
        text: z.string(),
        checked: z.boolean().optional().describe("Default: unchanged."),
      }),
    )
    .nullable()
    .optional()
    .describe("Replaces the whole list, so send every item. null: plain text."),
  labels: z.array(z.string()).optional().describe("Replaces the whole list."),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  trashed: z.boolean().optional().describe("true moves it to the trash; false restores it."),
});

export const ListProjectsSchema = z.object({});

export const EditProjectSchema = z.object({
  project: z.string(),
  icon: z.string().nullable().describe("Lucide icon name, e.g. `credit-card`. null removes it."),
});

export interface ProjectListEntry {
  id: number | null;
  name: string;
  icon: string | null;
  knowledge_count: number;
}

export interface TaskSearchHit {
  id: number;
  project_id: number;
  project: string;
  title: string;
  status: TaskStatus;
  column: string;
  archived: boolean;
  snippet: string;
  matched_terms: string[];
  match_ratio: number;
  url: string;
}

export interface NoteSearchHit {
  id: number;
  project_id: number;
  project: string;
  title: string;
  archived: boolean;
  snippet: string;
  matched_terms: string[];
  match_ratio: number;
  url: string;
}

export interface ProjectItemHits {
  tasks: TaskSearchHit[];
  tasks_total: number;
  notes: NoteSearchHit[];
  notes_total: number;
}

export type NoteResult = Note & { project: string; url: string };

export interface NoteListEntry {
  id: number;
  project: string;
  title: string;
  /** The start of the text or list; get_note has the rest. */
  preview: string;
  labels: string[];
  pinned: boolean;
  version: number;
  updated_at: string;
  url: string;
}

const NOTE_PREVIEW_MAX = 160;

function notePreview(note: Note): string {
  const text = note.items
    ? note.items.map((i) => `[${i.checked ? "x" : " "}] ${i.text}`).join("\n")
    : note.body.trim();
  return text.length > NOTE_PREVIEW_MAX ? `${text.slice(0, NOTE_PREVIEW_MAX)}…` : text;
}

function noteUrl(ctx: HandlerContext, projectId: number, noteId: number): string {
  const base = ctx.publicBaseUrl.replace(/\/$/, "");
  return `${base}/?calendar=${projectId}&view=notes&note=${noteId}`;
}

export interface FileListEntry {
  id: number;
  path: string;
  type: FileType;
  size_bytes: number;
  src: string;
  used_by: { pages: number[]; tasks: number[]; apps: number[] };
  url: string;
}

export interface AppListEntry {
  id: number;
  path: string;
  description: string | null;
  version: number;
  size_bytes: number;
  used_by: { pages: number[]; tasks: number[] };
  url: string;
}

/** An app after it was saved. */
export interface AppResult {
  id: number;
  name: string;
  version: number;
  url: string;
  /** Ready to paste into a page. */
  fence: string;
  files: AppFileEntry[];
  /** What would stop it from working. Empty when nothing was found. */
  problems: string[];
}

/** Where an upload landed in the project's Files, when one was named. */
interface PlacedFile {
  file_id?: number;
  path?: string;
  /** The project already had this content, so `path` is where it was. */
  existing?: true;
}

export type AppDetails = Pick<AppInfo, "id" | "name" | "description" | "folder" | "version" | "files" | "versions" | "used_in"> & {
  project: string;
  url: string;
};

export interface AppFileText {
  id: number;
  path: string;
  version: number;
  total_lines: number;
  line_start: number;
  line_end: number;
  content: string;
}

export type TaskResult = Task & { url: string };

/** The instructions of the boards a reply is about. Left out when there are none. */
interface Governed {
  instructions?: BoardInstructions[];
}

export interface TaskListEntry {
  id: number;
  title: string;
  status: TaskStatus;
  module: string;
  column: string;
  milestone: string | null;
  assignee: TaskMember | null;
  due_date: string | null;
  labels: string[];
  blocked_reason: string | null;
  comment_count: number;
  version: number;
  url: string;
}

/** A comment as an agent reads it: names, not account ids. */
export interface TaskCommentEntry {
  id: number;
  author: string | null;
  /** Written by an agent, acting for `author`. */
  ai: boolean;
  body: string;
  created_at: string;
  edited_at?: string;
}

function taskUrl(ctx: HandlerContext, projectId: number, taskId: number): string {
  const base = ctx.publicBaseUrl.replace(/\/$/, "");
  return `${base}/?calendar=${projectId}&view=board&task=${taskId}`;
}

const DEFAULT_LIST_STATUSES: TaskStatus[] = ["todo", "doing", "review"];
const DEFAULT_LIST_LIMIT = 100;

export type ToolInputs = {
  add_knowledge: z.infer<typeof AddKnowledgeSchema>;
  edit_knowledge: z.infer<typeof EditKnowledgeSchema>;
  list_knowledge: z.infer<typeof ListKnowledgeSchema>;
  get_knowledge: z.infer<typeof GetKnowledgeSchema>;
  delete_knowledge: z.infer<typeof DeleteKnowledgeSchema>;
  get_outline: z.infer<typeof GetOutlineSchema>;
  add_page: z.infer<typeof AddPageSchema>;
  edit_page: z.infer<typeof EditPageSchema>;
  delete_page: z.infer<typeof DeletePageSchema>;
  reorder_pages: z.infer<typeof ReorderPagesSchema>;
  move_page: z.infer<typeof MovePageSchema>;
  move_page_to_knowledge: z.infer<typeof MovePageToKnowledgeSchema>;
  read_page: z.infer<typeof ReadPageSchema>;
  edit_lines: z.infer<typeof EditLinesSchema>;
  edit_section: z.infer<typeof EditSectionSchema>;
  replace_text: z.infer<typeof ReplaceTextSchema>;
  search: z.infer<typeof SearchSchema>;
  get_block: z.infer<typeof GetBlockSchema>;
  find_table_rows: z.infer<typeof FindTableRowsSchema>;
  get_table_rows: z.infer<typeof GetTableRowsSchema>;
  get_table_rows_with_checkbox: z.infer<typeof GetTableRowsWithCheckboxSchema>;
  update_table_rows: z.infer<typeof UpdateTableRowsSchema>;
  append_table_rows: z.infer<typeof AppendTableRowsSchema>;
  insert_table_rows: z.infer<typeof InsertTableRowsSchema>;
  insert_lines: z.infer<typeof InsertLinesSchema>;
  add_lines: z.infer<typeof AddLinesSchema>;
  set_block_caption: z.infer<typeof SetBlockCaptionSchema>;
  add_image: z.infer<typeof AddImageSchema>;
  add_file: z.infer<typeof AddFileSchema>;
  seal_secret: z.infer<typeof SealSecretSchema>;
  reveal_secret: z.infer<typeof RevealSecretSchema>;
  get_image: z.infer<typeof GetImageSchema>;
  get_upload_url: z.infer<typeof GetUploadUrlSchema>;
  list_files: z.infer<typeof ListFilesSchema>;
  edit_file: z.infer<typeof EditFileSchema>;
  add_app: z.infer<typeof AddAppSchema>;
  read_app: z.infer<typeof ReadAppSchema>;
  edit_app: z.infer<typeof EditAppSchema>;
  get_example: z.infer<typeof GetExampleSchema>;
  get_prompt_log: z.infer<typeof GetPromptLogSchema>;
  toggle_task: z.infer<typeof ToggleTaskSchema>;
  list_projects: z.infer<typeof ListProjectsSchema>;
  edit_project: z.infer<typeof EditProjectSchema>;
  add_task: z.infer<typeof AddTaskSchema>;
  list_tasks: z.infer<typeof ListTasksSchema>;
  edit_board_instructions: z.infer<typeof EditBoardInstructionsSchema>;
  get_task: z.infer<typeof GetTaskSchema>;
  add_task_comment: z.infer<typeof AddTaskCommentSchema>;
  edit_task: z.infer<typeof EditTaskSchema>;
  add_note: z.infer<typeof AddNoteSchema>;
  list_notes: z.infer<typeof ListNotesSchema>;
  get_note: z.infer<typeof GetNoteSchema>;
  edit_note: z.infer<typeof EditNoteSchema>;
};

export type StoredImageResult = ImageMetaWithSrc & PlacedFile & {
  /** Ready-to-paste `![alt](src)` — a path, so it survives a domain move. */
  markdown: string;
  /** Reasons the figure may look soft; empty when none apply. */
  warnings: string[];
  /** Absolute link for humans. Never paste into page content. */
  url: string;
};

export interface StoredFileResult extends PlacedFile {
  hash: string;
  ext: string;
  mime: string;
  name: string;
  size_bytes: number;
  created_at: string;
  src: string;
  url: string;
  /** Ready-to-paste ```file block for this attachment. */
  fence: string;
}

export interface ToolHandlers {
  add_knowledge(input: ToolInputs["add_knowledge"]): Promise<{
    id: number;
    url: string;
    created_at: string;
    first_page?: { id: number; position: number };
  }>;
  edit_knowledge(input: ToolInputs["edit_knowledge"]): Promise<{
    id: number;
    url: string;
    version: number;
    updated_at: string;
  }>;
  list_knowledge(
    input: ToolInputs["list_knowledge"],
  ): Promise<(KnowledgeMetadata & { url: string })[]>;
  get_knowledge(input: ToolInputs["get_knowledge"]): Promise<
    KnowledgeMetadata & {
      url: string;
      pages?: (PageWithStats & { url: string })[];
    }
  >;
  delete_knowledge(input: ToolInputs["delete_knowledge"]): Promise<{
    id: number;
    deleted: true;
    removed_images: number;
  }>;
  get_outline(input: ToolInputs["get_outline"]): Promise<{
    knowledge_id: number;
    title: string;
    pages: Array<
      {
        id: number;
        title: string;
        position: number;
        summary: string | null;
        line_count: number;
        url: string;
        headings: { level: number; text: string; line: number; id: string }[];
      } & {
        blocks?: Array<{
          id: number;
          kind: string;
          caption: string | null;
          line_start: number;
          line_end: number;
          row_count?: number;
        }>;
      }
    >;
  }>;

  add_page(input: ToolInputs["add_page"]): Promise<{
    id: number;
    knowledge_id: number;
    position: number;
    url: string;
    created_at: string;
  }>;
  edit_page(input: ToolInputs["edit_page"]): Promise<{
    id: number;
    knowledge_id: number;
    version: number;
    updated_at: string;
    url: string;
  }>;
  delete_page(input: ToolInputs["delete_page"]): Promise<{
    id: number;
    deleted: true;
    removed_images: number;
  }>;
  reorder_pages(input: ToolInputs["reorder_pages"]): Promise<{ ok: true; order: number[] }>;
  move_page(input: ToolInputs["move_page"]): Promise<{
    ok: true;
    order: number[];
    from_knowledge_id?: number;
    to_knowledge_id?: number;
    position?: number;
  }>;
  move_page_to_knowledge(
    input: ToolInputs["move_page_to_knowledge"],
  ): Promise<{
    ok: true;
    from_knowledge_id: number;
    to_knowledge_id: number;
    position: number;
    order: number[];
  }>;

  read_page(input: ToolInputs["read_page"]): Promise<{
    page_id: number;
    knowledge_id: number;
    title: string;
    position: number;
    /** The page's version — what `expected_version` expects. */
    version: number;
    content: string;
    total_lines: number;
    line_start: number;
    line_end: number;
    /** Present in `full` mode ONLY when `include_styles: true` was
     *  requested. Omitted in `summary` mode (skeleton's hash wouldn't
     *  match source) and in default-stripped `full` mode (writing
     *  the stripped content back via `edit_lines` would silently
     *  wipe the user's inline styles — re-read with
     *  `include_styles: true` to get a hash for editing). */
    hash?: string;
    url: string;
    /** Echoes the requested mode. `"full"` when omitted by caller. */
    mode: "full" | "summary";
    /** Present only in `summary` mode — the actual source line count
     *  (skeleton's `total_lines` may be smaller because each rich
     *  block collapses to one placeholder line). */
    source_total_lines?: number;
    /** Present only in `summary` mode — every block summarised in the
     *  skeleton, in source order, with id, kind, optional caption,
     *  and source line range. AI can decide which `@N` to fetch in
     *  full via `get_block({ id })` without re-parsing placeholders. */
    blocks?: Array<{
      id: number;
      kind: string;
      caption: string | null;
      source_line_start: number;
      source_line_end: number;
      url: string;
    }>;
    /** Parent knowledge (&) — title + sibling pages so AI knows where this page sits */
    knowledge: {
      id: number;
      title: string;
      project: string | null;
      version: number;
      updated_at: string;
      url: string;
      pages: {
        id: number;
        title: string;
        position: number;
        line_count: number;
        url: string;
        is_current: boolean;
      }[];
    };
    /** Every internal image referenced in the returned `content`.
     *  Covers three surfaces: ```images fences, `<img src="/img/...">`
     *  inside ```html-embed fences, and plain markdown image refs
     *  `![alt](/img/...)` (or inline `<img>`) anywhere in the page —
     *  paragraphs, list items, markdown table cells. Pre-parsed so
     *  callers can `get_image(src)` without re-scanning the source
     *  themselves. `via` notes which surface the reference came from.
     *  `url` is the absolute, cross-machine URL (relative `src` only works
     *  inside the same-origin portal). Empty array when the page has no
     *  images. */
    images_referenced: {
      src: string;
      url: string;
      alt?: string;
      caption?: string;
      block_id?: number;
      via: "images" | "html-embed" | "markdown";
    }[];
  }>;
  edit_lines(input: ToolInputs["edit_lines"]): Promise<{
    id: number;
    knowledge_id: number;
    version: number;
    new_line_count: number;
    url: string;
  }>;
  edit_section(input: ToolInputs["edit_section"]): Promise<{
    id: number;
    knowledge_id: number;
    version: number;
    new_line_count: number;
    replaced_lines: number;
    url: string;
  }>;
  replace_text(input: ToolInputs["replace_text"]): Promise<{
    replacements: { page_id: number; page_title: string; count: number; url: string }[];
    total: number;
  }>;

  search(input: ToolInputs["search"]): Promise<ProjectItemHits & {
    hits: {
      knowledge_id: number;
      knowledge_title: string;
      project: string | null;
      page_id: number;
      page_position: number;
      page_title: string;
      line: number;
      heading: {
        level: number;
        text: string;
        line: number;
        id: string;
      } | null;
      snippet: string;
      url: string;
      score: number;
      /** Query terms this page matched, rarest first. */
      matched_terms: string[];
      /** Share of the query's terms this page matched, 0–1. A low ratio marks
       *  a hit worth skipping without opening the page. */
      match_ratio: number;
    }[];
    /** Total pages matching the query, which may exceed `hits.length` when
     *  `limit` cut the list short. */
    total: number;
  }>;

  get_block(input: ToolInputs["get_block"]): Promise<{
    block_id: number;
    kind: string;
    /** Optional human-readable caption from the `{@N "caption"}`
     *  annotation. Same idea as an HTML `<figcaption>` — short text
     *  describing what the block IS. Use when probing with
     *  `summary: true` to answer "what is @N?" cheaply. */
    caption: string | null;
    /** Omitted when `summary: true`. */
    source?: string;
    /** Omitted when `summary: true`. */
    inner?: string;
    line_start: number;
    line_end: number;
    page_id: number;
    /** The page's version — what `expected_version` expects. */
    version: number;
    page_position: number;
    page_title: string;
    knowledge_id: number;
    knowledge_title: string;
    project: string | null;
    url: string;
    /** Present when `summary: true` AND `kind === "table"`. */
    columns?: string[];
    /** Present when `summary: true` AND `kind === "table"`. */
    row_count?: number;
  }>;

  find_table_rows(input: ToolInputs["find_table_rows"]): Promise<{
    block_id: number;
    knowledge_id: number;
    page_id: number;
    columns: string[];
    matches: Array<{
      row_index: number;
      columns: Record<string, string>;
      source_line: number;
      url: string;
    }>;
    total_matched: number;
    truncated: boolean;
  }>;

  get_table_rows(input: ToolInputs["get_table_rows"]): Promise<{
    block_id: number;
    knowledge_id: number;
    page_id: number;
    knowledge_title: string;
    page_title: string;
    project: string | null;
    url: string;
    columns: string[];
    row_count: number;
    matches: Array<{
      row_index: number;
      columns: Record<string, string>;
      source_line: number;
      url: string;
    }>;
    truncated: boolean;
  }>;

  get_table_rows_with_checkbox(
    input: ToolInputs["get_table_rows_with_checkbox"],
  ): Promise<{
    block_id: number;
    knowledge_id: number;
    page_id: number;
    knowledge_title: string;
    page_title: string;
    project: string | null;
    url: string;
    columns: string[];
    row_count: number;
    matches: Array<{
      row_index: number;
      columns: Record<string, string>;
      source_line: number;
      url: string;
    }>;
    truncated: boolean;
  }>;

  update_table_rows(input: ToolInputs["update_table_rows"]): Promise<{
    page_id: number;
    knowledge_id: number;
    page_version: number;
    updated_count: number;
    url: string;
  }>;

  append_table_rows(input: ToolInputs["append_table_rows"]): Promise<{
    page_id: number;
    knowledge_id: number;
    page_version: number;
    appended_count: number;
    new_row_indices: number[];
    url: string;
  }>;

  insert_table_rows(input: ToolInputs["insert_table_rows"]): Promise<{
    page_id: number;
    knowledge_id: number;
    page_version: number;
    inserted_count: number;
    new_row_indices: number[];
    url: string;
  }>;

  insert_lines(input: ToolInputs["insert_lines"]): Promise<{
    id: number;
    knowledge_id: number;
    version: number;
    new_line_count: number;
    inserted_lines: number;
    url: string;
  }>;

  add_lines(input: ToolInputs["add_lines"]): Promise<{
    id: number;
    knowledge_id: number;
    version: number;
    new_line_count: number;
    appended_lines: number;
    url: string;
  }>;

  set_block_caption(input: ToolInputs["set_block_caption"]): Promise<{
    block_id: number;
    page_id: number;
    knowledge_id: number;
    caption: string | null;
    version: number;
    url: string;
  }>;

  add_image(input: ToolInputs["add_image"]): Promise<StoredImageResult>;

  /** Not an MCP tool: stores bytes for the upload routes (curl ticket,
   *  browser upload) with the same result as add_image. */
  store_image(
    bytes: Buffer,
    mime: string,
    alt?: string | null,
    opts?: { name?: string | null; place?: UploadPlace | null },
  ): Promise<StoredImageResult>;

  /** Not an MCP tool: stores bytes for the curl upload route with the same
   *  result as add_file. */
  store_file(
    bytes: Buffer,
    name: string,
    opts?: { mime?: string | null; description?: string | null; place?: UploadPlace | null },
  ): Promise<StoredFileResult>;

  get_upload_url(input: ToolInputs["get_upload_url"]): Promise<{
    image_url: string;
    file_url: string;
    expires_at: string;
    image_curl: string;
    file_curl: string;
  }>;

  add_file(input: ToolInputs["add_file"]): Promise<StoredFileResult>;

  list_files(input: ToolInputs["list_files"]): Promise<{
    total: number;
    total_bytes: number;
    files: FileListEntry[];
    /** Left out when there are none. */
    total_apps?: number;
    apps?: AppListEntry[];
  }>;

  edit_file(input: ToolInputs["edit_file"]): Promise<FileListEntry>;

  add_app(input: ToolInputs["add_app"]): Promise<AppResult>;
  read_app(input: ToolInputs["read_app"]): Promise<AppDetails | AppFileText>;
  edit_app(input: ToolInputs["edit_app"]): Promise<AppResult>;

  seal_secret(input: ToolInputs["seal_secret"]): Promise<{
    /** Ready-to-paste ```secret block. */
    fence: string;
    label: string | null;
    key_source: "argument" | "server";
  }>;

  reveal_secret(input: ToolInputs["reveal_secret"]): Promise<{
    text: string;
    label: string | null;
    hint: string | null;
    block_id: number | null;
    page_id: number;
    knowledge_id: number;
    index: number;
    key_source: "argument" | "server";
    url: string;
  }>;

  get_image(input: ToolInputs["get_image"]): Promise<{
    hash: string;
    ext: string;
    mime: string;
    size_bytes: number;
    width: number | null;
    height: number | null;
    alt: string | null;
    src: string;
    url: string;
    embedded: boolean;
    /** Which return mode applied: "meta" (no bytes) or "full" (bytes when under cap). */
    mode: "meta" | "full";
    /** What was inlined when `embedded` — a scaled WebP copy unless the
     *  original was small enough or `original: true` was asked for. */
    served?: {
      mime: string;
      width: number | null;
      height: number | null;
      size_bytes: number;
      resized: boolean;
    };
    /** Present iff `embedded` is true — raw bytes for MCP image content. */
    data_base64?: string;
  }>;

  get_example(input: ToolInputs["get_example"]): Promise<{
    kind: ExampleKind;
    total_lines: number;
    outline: ExampleOutlineEntry[];
    content: string;
    line_start?: number;
    line_end?: number;
  }>;

  get_prompt_log(input: ToolInputs["get_prompt_log"]): Promise<{
    knowledge_id: number;
    total: number;
    entries: PromptLogEntry[];
  }>;

  toggle_task(input: ToolInputs["toggle_task"]): Promise<{
    page_id: number;
    knowledge_id: number;
    index: number;
    done: boolean;
    version: number;
    updated_at: string;
    url: string;
  }>;

  list_projects(input: ToolInputs["list_projects"]): Promise<{ projects: ProjectListEntry[] }>;
  edit_project(input: ToolInputs["edit_project"]): Promise<{ id: number; name: string; icon: string | null }>;
  add_task(input: ToolInputs["add_task"]): Promise<TaskResult>;
  list_tasks(input: ToolInputs["list_tasks"]): Promise<{ tasks: TaskListEntry[] } & Governed>;
  edit_board_instructions(
    input: ToolInputs["edit_board_instructions"],
  ): Promise<{ project: string; module: string; version: number; url: string }>;
  get_task(input: ToolInputs["get_task"]): Promise<TaskResult & Governed & { comments: TaskCommentEntry[] }>;
  add_task_comment(input: ToolInputs["add_task_comment"]): Promise<{ id: number; task_id: number; url: string }>;
  edit_task(input: ToolInputs["edit_task"]): Promise<TaskResult>;
  add_note(input: ToolInputs["add_note"]): Promise<NoteResult>;
  list_notes(input: ToolInputs["list_notes"]): Promise<{ notes: NoteListEntry[]; total: number }>;
  get_note(input: ToolInputs["get_note"]): Promise<NoteResult>;
  edit_note(input: ToolInputs["edit_note"]): Promise<NoteResult>;
}

/** Walk page content and collect every image reference. Three surfaces:
 *   - ```images fence (JSON entries) — via: "images"
 *   - <img src="/img/..."> inside an ```html-embed fence — via: "html-embed"
 *   - plain markdown `![alt](/img/...)` or inline <img> outside any fence
 *     (paragraphs, list items, markdown table cells) — via: "markdown"
 *  so callers can `get_image({ src })` without re-scanning. */
function extractImageRefs(
  content: string,
  base: string,
): {
  src: string;
  url: string;
  alt?: string;
  caption?: string;
  block_id?: number;
  via: "images" | "html-embed" | "markdown";
}[] {
  const refs: {
    src: string;
    alt?: string;
    caption?: string;
    block_id?: number;
    via: "images" | "html-embed" | "markdown";
  }[] = [];
  const lines = content.split("\n");
  let inFence = false;
  let fenceMarker = "";
  let kind: "images" | "html-embed" | "" = "";
  let curBlockId: number | null = null;
  let buf: string[] = [];

  const flushBuffered = () => {
    if (kind === "images") {
      try {
        const parsed = JSON.parse(buf.join("\n")) as unknown;
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const it of items) {
          if (
            it &&
            typeof it === "object" &&
            typeof (it as { src?: unknown }).src === "string"
          ) {
            const r = it as { src: string; alt?: unknown; caption?: unknown };
            refs.push({
              src: r.src,
              alt: typeof r.alt === "string" ? r.alt : undefined,
              caption: typeof r.caption === "string" ? r.caption : undefined,
              block_id: curBlockId ?? undefined,
              via: "images",
            });
          }
        }
      } catch {
        /* skip */
      }
    } else if (kind === "html-embed") {
      // Pull <img src="/img/..."> (and the optional alt) out of the raw HTML.
      const html = buf.join("\n");
      const imgRe = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
      let m: RegExpExecArray | null;
      while ((m = imgRe.exec(html)) !== null) {
        const src = m[1];
        // Only surface internal images — external URLs aren't fetched by get_image.
        if (!/^\/img\/[a-f0-9]{64}\.[a-z0-9]{2,5}$/i.test(src)) continue;
        const altMatch = /\balt\s*=\s*["']([^"']*)["']/i.exec(m[0]);
        refs.push({
          src,
          alt: altMatch?.[1],
          block_id: curBlockId ?? undefined,
          via: "html-embed",
        });
      }
    }
  };

  // Plain markdown `![alt](/img/<hash>.<ext>)` and inline `<img src="/img/...">`
  // outside any fence are also picked up — authors can reference images from
  // paragraphs, list items, or markdown table cells with no wrapper block.
  const INTERNAL = /^\/img\/[a-f0-9]{64}\.[a-z0-9]{2,5}$/i;
  // Allow the optional markdown title slot — `![alt](/img/x.jpg "WxH / caption")`
  // — which is how inline images carry sizing or a caption. Without this the
  // ref was silently dropped (the page's images never reached the caller).
  const mdImgRe =
    /!\[([^\]]*)\]\((\/img\/[a-f0-9]{64}\.[a-z0-9]{2,5})(?:\s+"([^"]*)")?\)/gi;
  const htmlImgRe = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;

  for (const line of lines) {
    if (!inFence) {
      const open = /^(\s*)(```+)\s*([A-Za-z0-9_-]+)(.*)$/.exec(line);
      if (open) {
        inFence = true;
        fenceMarker = open[2];
        const lang = open[3].toLowerCase();
        kind = lang === "images" || lang === "html-embed" ? lang : "";
        const idm = /\{@(\d+)\}/.exec(open[4]);
        curBlockId = idm ? Number(idm[1]) : null;
        buf = [];
      } else {
        let mm: RegExpExecArray | null;
        mdImgRe.lastIndex = 0;
        while ((mm = mdImgRe.exec(line)) !== null) {
          refs.push({
            src: mm[2],
            alt: mm[1] || undefined,
            caption: mm[3] || undefined,
            via: "markdown",
          });
        }
        htmlImgRe.lastIndex = 0;
        while ((mm = htmlImgRe.exec(line)) !== null) {
          if (!INTERNAL.test(mm[1])) continue;
          const altMatch = /\balt\s*=\s*["']([^"']*)["']/i.exec(mm[0]);
          refs.push({ src: mm[1], alt: altMatch?.[1], via: "markdown" });
        }
      }
    } else {
      const closeRe = new RegExp(`^\\s*${fenceMarker}+\\s*$`);
      if (closeRe.test(line)) {
        flushBuffered();
        inFence = false;
        fenceMarker = "";
        kind = "";
        curBlockId = null;
        buf = [];
      } else {
        buf.push(line);
      }
    }
  }
  // Attach an absolute URL to every ref: internal `/img/...` paths resolve
  // against the server's public base URL so the image renders from any
  // machine that can reach the server (relative `/img/...` only works inside
  // the same-origin portal). External URLs (images-fence) pass through.
  return refs.map((r) => ({
    ...r,
    url: /^\//.test(r.src) ? `${base}${r.src}` : r.src,
  }));
}

/** Rewrite every internal `/img/<hash>.<ext>` reference in `content` to an
 *  absolute URL against `base`. Covers all three surfaces at once (markdown
 *  `![](…)`, `<img src>` in html-embed, and images-fence src) since they all
 *  contain the literal `/img/<hash>.<ext>`. Runs once on relative source, so
 *  its own absolute output is never re-rewritten. */
function absolutizeImgUrls(content: string, base: string): string {
  return content.replace(
    /\/img\/([a-f0-9]{64}\.[a-z0-9]{2,5})/gi,
    `${base}/img/$1`,
  );
}

function pageEntryShape(ctx: HandlerContext, p: PageEntry) {
  return { ...p, url: urlFor(ctx, p.knowledge_id, p.id) };
}

export function buildToolHandlers(
  knowledge: KnowledgeStore,
  pages: PageStore,
  images: ImageStore,
  promptLog: PromptLogStore,
  activityLog: ActivityLogStore,
  ctx: HandlerContext,
  permissions: PermissionStore,
  users: UserStore,
  db: Db,
  files: FileStore | null = null,
): ToolHandlers {
  const aclEnabled = ctx.projectAclEnabled ?? true;

  const tasks = new TaskStore(db, activityLog, { aclEnabled });
  const callerId = (): number | null => getCallContext().user_id ?? null;
  const withTaskUrl = (task: Task): TaskResult => ({
    ...task,
    url: taskUrl(ctx, task.project_id, task.id),
  });
  const governing = (projectId: number, moduleId?: number): Governed => {
    const instructions = tasks.modules.instructionsFor(projectId, moduleId);
    return instructions.length > 0 ? { instructions } : {};
  };
  const compactTask = (row: TaskRow): TaskListEntry => ({
    id: row.id,
    title: row.title,
    status: row.status,
    module: row.module,
    column: row.column,
    milestone: row.milestone,
    assignee: row.assignee,
    due_date: row.due_date,
    labels: row.labels,
    blocked_reason: row.blocked_reason,
    comment_count: row.comment_count,
    version: row.version,
    url: taskUrl(ctx, row.project_id, row.id),
  });

  const projectFiles = new ProjectFileStore(db, activityLog);
  const fileEntry = (projectId: number, file: ProjectFile & { path: string }): FileListEntry => ({
    id: file.id,
    path: file.path,
    type: file.type,
    size_bytes: file.size_bytes,
    src: file.src,
    used_by: { pages: file.used_by.pages, tasks: file.used_by.tasks, apps: file.used_by.apps },
    url: `${ctx.publicBaseUrl.replace(/\/$/, "")}/?calendar=${projectId}&view=files&file=${file.id}`,
  });
  const apps = new AppStore(db, activityLog, projectFiles);
  const requireApp = (id: number, gate: (project: string | undefined) => void): AppRow => {
    const app = apps.get(id);
    if (!app) throw new Error(`app ${id} not found`);
    gate(projectFiles.getProject(app.project_id)?.name);
    return app;
  };
  const appLink = (id: number): string => `${ctx.publicBaseUrl.replace(/\/$/, "")}${appUrl(id)}`;
  /** The bytes of files given as text or as an upload. */
  const appFiles = (given: { path: string; content?: string; from?: string }[]): { path: string; content: Buffer }[] => {
    let total = 0;
    return given.map(({ path: file, content, from }) => {
      if (content !== undefined) return { path: file, content: Buffer.from(content) };
      const src = from!.replace(ctx.publicBaseUrl.replace(/\/$/, ""), "");
      const image = images.getBySrc(src);
      const stored = image ?? files?.getBySrc(src);
      if (!stored) throw new Error(`\`from\` of ${file} is not a stored file: ${from}`);
      // Before reading them: an upload can be far larger than an app may be.
      assertFileSize(file, stored.size_bytes);
      assertAppSize((total += stored.size_bytes));
      return { path: file, content: fs.readFileSync((image ? images : files!).filePath(stored.hash, stored.ext)) };
    });
  };
  const appResult = async (app: AppInfo): Promise<AppResult> => ({
    id: app.id,
    name: app.name,
    version: app.version,
    url: appLink(app.id),
    fence: "```app\n" + JSON.stringify({ src: app.url, height: 480 }) + "\n```",
    files: app.files,
    problems: await checkApp(apps.contents(app.id)),
  });

  /** Where `project` and `folder` point, refused now rather than after the bytes are sent. */
  const resolvePlace = (project: string | undefined, folder: string | undefined): UploadPlace | null => {
    if (project === undefined) {
      if (folder !== undefined) throw new Error("`folder` needs `project`");
      return null;
    }
    gateEditByProject(project);
    const { id } = tasks.ensureProject(project);
    projectFiles.checkFolderPath(id, folder ?? "");
    return { project_id: id, folder: folder ?? "" };
  };
  /** An upload link outlives the check above, so access is checked again when it is used. */
  const gatePlace = (place: UploadPlace | null | undefined): void => {
    if (!place) return;
    const project = projectFiles.getProject(place.project_id);
    if (!project) throw new Error("the project of this upload link no longer exists");
    gateEditByProject(project.name);
    projectFiles.checkFolderPath(place.project_id, place.folder);
  };
  const placeStored = (
    place: UploadPlace | null | undefined,
    stored: { kind: "image" | "file"; hash: string; name?: string | null },
  ): PlacedFile => {
    if (!place) {
      recordActivity({ action: "upload", target: stored.kind });
      return {};
    }
    // Recorded by the store, under the project.
    const { file, existing } = projectFiles.putAt(place.project_id, place.folder, stored);
    return { file_id: file.id, path: file.path, ...(existing ? { existing } : {}) };
  };

  const notes = new NoteStore(db, activityLog);
  const noteProjectName = (note: Note): string => notes.getProject(note.project_id)?.name ?? "";
  const withNoteUrl = (note: Note): NoteResult => ({
    ...note,
    project: noteProjectName(note),
    url: noteUrl(ctx, note.project_id, note.id),
  });
  const requireNote = (id: number): Note => {
    const note = notes.get(id);
    if (!note) throw new Error(`note N${id} not found`);
    return note;
  };

  /** The tasks and notes half of `search`. `names` is the project scope, with
   *  null meaning every project. `T12` and `N12` ignore it, as `&N` does for
   *  pages, but never what the caller may see. */
  const searchProjectItems = (
    parsed: z.infer<typeof SearchSchema>,
    visible: Set<string> | null,
    names: string[] | null,
  ): ProjectItemHits => {
    if (parsed.knowledge_id !== undefined) return { tasks: [], tasks_total: 0, notes: [], notes_total: 0 };
    const query = parsed.query.trim();
    const canSee = (project: string): boolean => visible === null || visible.has(project);
    const scope = {
      projectIds: names === null ? undefined : notes.projectIdsNamed(names),
      includeArchived: parsed.include_archived,
    };
    const limit = parsed.limit ?? 50;

    const taskId = /^t(\d+)$/i.exec(query)?.[1];
    const taskById = taskId ? tasks.searchResultById(Number(taskId)) : null;
    const foundTasks = [
      ...(taskById && canSee(taskById.project) ? [taskById] : []),
      ...tasks.searchRanked(query, scope).filter((t) => t.id !== taskById?.id),
    ];

    const noteId = /^n(\d+)$/i.exec(query)?.[1];
    const noteById = noteId ? notes.searchResultById(Number(noteId)) : null;
    const foundNotes = [
      ...(noteById && canSee(noteProjectName(noteById.note)) ? [noteById] : []),
      ...notes.searchRanked(query, scope).filter((n) => n.note.id !== noteById?.note.id),
    ];

    return {
      tasks: foundTasks.slice(0, limit).map((t) => ({
        id: t.id,
        project_id: t.project_id,
        project: t.project,
        title: t.title,
        status: t.status,
        column: t.column,
        archived: t.archived,
        snippet: t.snippet,
        matched_terms: t.matched,
        match_ratio: t.matchRatio,
        url: taskUrl(ctx, t.project_id, t.id),
      })),
      tasks_total: foundTasks.length,
      notes: foundNotes.slice(0, limit).map(({ note, snippet, matched, matchRatio }) => ({
        id: note.id,
        project_id: note.project_id,
        project: noteProjectName(note),
        title: note.title,
        archived: note.archived,
        snippet,
        matched_terms: matched,
        match_ratio: matchRatio,
        url: noteUrl(ctx, note.project_id, note.id),
      })),
      notes_total: foundNotes.length,
    };
  };

  /** Attachment references in a page body, for diff-based cleanup after
   *  an edit. Empty when no file store is wired (tests that never attach). */
  const fileRefs = (content: string | undefined): Set<string> =>
    files && content ? extractFileHashesSet(content) : new Set<string>();
  const gcFileRefs = (before: Set<string>, afterContent: string | undefined, pageId: number): void => {
    if (!files) return;
    const after = fileRefs(afterContent);
    const removed = new Set<string>([...before].filter((h) => !after.has(h)));
    markDroppedRefs(db, "files", removed, pageId);
  };

  /** Orphan sweep, run after a page or a knowledge is deleted. Deletes only
   *  assets that have been unreferenced for the whole grace period — a fresh
   *  upload waiting for its page, or an image mid-move between two pages, is
   *  left alone. */
  const sweepAssets = (): { removed_images: number; removed_files: number } =>
    sweepOrphanedAssets({ db, pages, images, files, graceMs: ctx.orphanGraceMs });

  function resolveCallerForAcl(): { user: User | null } {
    const { user_id } = getCallContext();
    const user = user_id != null ? users.get(user_id) : null;
    return { user };
  }

  function gateReadByKid(kid: number): void {
    const { user } = resolveCallerForAcl();
    if (!user || !aclEnabled || user.is_admin) return;
    const k = knowledge.get(kid);
    if (!k || !k.project) return; // let the handler throw its own not-found
    assertProjectAccess(user, k.project, "view", permissions, {
      enabled: aclEnabled,
    });
  }

  function gateReadByPid(pid: number): void {
    const { user } = resolveCallerForAcl();
    if (!user || !aclEnabled || user.is_admin) return;
    const page = pages.getMetadata(pid);
    if (!page) return;
    const k = knowledge.get(page.knowledge_id);
    if (!k || !k.project) return;
    assertProjectAccess(user, k.project, "view", permissions, {
      enabled: aclEnabled,
    });
  }

  function visibleProjectsForCaller(): Set<string> | null {
    const { user } = resolveCallerForAcl();
    if (!user || !aclEnabled || user.is_admin) return null;
    return new Set(permissions.listVisibleProjects(user.id, false));
  }

  function resolveSecretKey(given: string | undefined): { key: string; key_source: "argument" | "server" } {
    if (given) return { key: given, key_source: "argument" };
    if (ctx.secretKey) return { key: ctx.secretKey, key_source: "server" };
    throw new Error("no key: pass `key` (ask the user) or set WIKIKAI_SECRET_KEY on the server");
  }

  function gateReadByProject(project: string | null | undefined): void {
    const { user } = resolveCallerForAcl();
    if (!user || !aclEnabled || user.is_admin) return;
    if (!project) return;
    assertProjectAccess(user, project, "view", permissions, {
      enabled: aclEnabled,
    });
  }

  function gateEditByKid(kid: number): void {
    const { user } = resolveCallerForAcl();
    if (!user || !aclEnabled || user.is_admin) return;
    const k = knowledge.get(kid);
    if (!k || !k.project) return; // let the handler throw its own not-found
    assertProjectAccess(user, k.project, "edit", permissions, {
      enabled: aclEnabled,
    });
  }

  function gateEditByPid(pid: number): void {
    const { user } = resolveCallerForAcl();
    if (!user || !aclEnabled || user.is_admin) return;
    const page = pages.getMetadata(pid);
    if (!page) return;
    const k = knowledge.get(page.knowledge_id);
    if (!k || !k.project) return;
    assertProjectAccess(user, k.project, "edit", permissions, {
      enabled: aclEnabled,
    });
  }

  function gateEditByProject(project: string | null | undefined): void {
    const { user } = resolveCallerForAcl();
    if (!user || !aclEnabled || user.is_admin) return;
    if (!project) return;
    assertProjectAccess(user, project, "edit", permissions, {
      enabled: aclEnabled,
    });
  }
  // Snapshot title/caption helpers used by the activity-log recorder.
  // Best-effort — if the target doesn't exist (e.g. we're logging a
  // delete that already happened), fall back to null and let the entry
  // carry just the id.
  const titlesFor = (knowledge_id?: number | null, page_id?: number | null) => {
    let knowledge_title: string | null = null;
    let page_title: string | null = null;
    if (knowledge_id != null) {
      try {
        knowledge_title = knowledge.get(knowledge_id)?.title ?? null;
      } catch {
        /* ignore */
      }
    }
    if (page_id != null) {
      try {
        page_title = pages.getMetadata(page_id)?.title ?? null;
      } catch {
        /* ignore */
      }
    }
    return { knowledge_title, page_title };
  };
  const recordActivity = (
    entry: Parameters<ActivityLogStore["record"]>[0],
  ): void => {
    try {
      // Snapshot titles when the caller didn't supply them.
      const filled = { ...entry };
      if (
        (filled.knowledge_title == null || filled.page_title == null) &&
        (filled.knowledge_id != null || filled.page_id != null)
      ) {
        const t = titlesFor(filled.knowledge_id, filled.page_id);
        if (filled.knowledge_title == null) filled.knowledge_title = t.knowledge_title;
        if (filled.page_title == null) filled.page_title = t.page_title;
      }
      activityLog.record(filled);
    } catch {
      // Never let audit logging take down a mutation.
    }
  };
  const logIf = (
    tool: string,
    prompt: string | undefined,
    knowledge_id: number,
    page_id: number | null,
    page_version: number | null,
  ) => {
    if (!prompt) return;
    try {
      promptLog.add({
        knowledge_id,
        page_id,
        page_version,
        tool_name: tool,
        prompt,
      });
    } catch {
      // never let logging take down a mutation
    }
  };

  /** Move a page into another knowledge. Shared by the MCP `move_page` tool
   *  (with `knowledge_id`) and the portal's drag-to-another-document route. */
  function moveToKnowledge(
    parsed: { page_id: number; knowledge_id: number; position?: number; user_prompt?: string },
    toolName: string,
  ) {
    // Gate both ends: edit access on the page's current project AND on the
    // target knowledge's project.
    gateEditByPid(parsed.page_id);
    const target = knowledge.get(parsed.knowledge_id);
    gateEditByProject(target?.project);
    const r = pages.moveToKnowledge(parsed.page_id, parsed.knowledge_id, parsed.position);
    recordActivity({
      action: "reorder",
      target: "knowledge",
      knowledge_id: r.to_knowledge_id,
      page_id: parsed.page_id,
    });
    logIf(toolName, parsed.user_prompt, r.to_knowledge_id, parsed.page_id, null);
    return {
      ok: true as const,
      from_knowledge_id: r.from_knowledge_id,
      to_knowledge_id: r.to_knowledge_id,
      position: r.position,
      order: r.order,
    };
  }

  return {
    async add_knowledge(input) {
      const parsed = AddKnowledgeSchema.parse(input);
      gateEditByProject(parsed.project);
      const k = knowledge.add(parsed);
      let first_page;
      if (parsed.first_page) {
        const p = pages.add({ ...parsed.first_page, knowledge_id: k.id });
        first_page = { id: p.id, position: p.position };
      }
      // The initial user_prompt is *also* the first log entry — gives the
      // popover a uniform timeline (creation + every edit).
      logIf(
        "add_knowledge",
        parsed.user_prompt,
        k.id,
        first_page?.id ?? null,
        first_page ? 1 : null,
      );
      recordActivity({
        action: "add",
        target: "knowledge",
        knowledge_id: k.id,
        knowledge_title: parsed.title,
        page_id: first_page?.id ?? null,
        page_title: parsed.first_page?.title ?? null,
      });
      return { id: k.id, url: urlFor(ctx, k.id), created_at: k.created_at, first_page };
    },

    async edit_knowledge(input) {
      const parsed = EditKnowledgeSchema.parse(input);
      gateEditByKid(parsed.id);
      if (parsed.project) {
        const current = knowledge.get(parsed.id);
        if (current && current.project !== parsed.project) {
          gateEditByProject(parsed.project);
        }
      }
      const r = knowledge.update(parsed.id, parsed);
      logIf("edit_knowledge", parsed.user_prompt, r.id, null, null);
      recordActivity({
        action: "edit",
        target: "knowledge",
        knowledge_id: r.id,
      });
      return { id: r.id, url: urlFor(ctx, r.id), version: r.version, updated_at: r.updated_at };
    },

    async list_knowledge(input) {
      const parsed = ListKnowledgeSchema.parse(input);
      // Filter inside the query so LIMIT/OFFSET page through what the caller
      // can see — filtering afterwards returned short or empty pages.
      const visible = visibleProjectsForCaller();
      const rows = knowledge.list(
        visible === null ? parsed : { ...parsed, projects: [...visible] },
      );
      return rows.map((k) => withUrl(ctx, k));
    },

    async get_knowledge(input) {
      const parsed = GetKnowledgeSchema.parse(input);
      gateReadByKid(parsed.id);
      const meta = knowledge.get(parsed.id);
      if (!meta) throw new Error(`knowledge #${parsed.id} not found`);
      const includePages = parsed.include_pages ?? true;
      const out: KnowledgeMetadata & { url: string; pages?: (PageWithStats & { url: string })[] } =
        withUrl(ctx, meta);
      if (includePages) {
        out.pages = pages.list(parsed.id).map((p) => pageWithUrl(ctx, p));
      }
      return out;
    },

    async delete_knowledge(input) {
      const parsed = DeleteKnowledgeSchema.parse(input);
      gateEditByKid(parsed.id);
      // Snapshot the title BEFORE we drop the row so the audit row stays
      // meaningful after the knowledge is gone.
      const before = knowledge.get(parsed.id);
      if (!before) throw new Error(`knowledge #${parsed.id} not found`);
      pages.purgeKnowledge(parsed.id);
      knowledge.remove(parsed.id);
      const { removed_images } = sweepAssets();
      recordActivity({
        action: "delete",
        target: "knowledge",
        knowledge_id: parsed.id,
        knowledge_title: before?.title ?? null,
      });
      return { id: parsed.id, deleted: true, removed_images };
    },

    async get_outline(input) {
      const parsed = GetOutlineSchema.parse(input);
      gateReadByKid(parsed.knowledge_id);
      const meta = knowledge.get(parsed.knowledge_id);
      if (!meta) throw new Error(`knowledge #${parsed.knowledge_id} not found`);
      const out = pages.outline(parsed.knowledge_id, {
        include_blocks: parsed.include_blocks,
      });
      return {
        knowledge_id: meta.id,
        title: meta.title,
        pages: out.pages.map((p) => ({
          ...p,
          url: urlFor(ctx, meta.id, p.id),
        })),
      };
    },

    // ─── pages ───

    async add_page(input) {
      const parsed = AddPageSchema.parse(input);
      gateEditByKid(parsed.knowledge_id);
      const r = pages.add(parsed);
      logIf("add_page", parsed.user_prompt, parsed.knowledge_id, r.id, 1);
      recordActivity({
        action: "add",
        target: "page",
        knowledge_id: parsed.knowledge_id,
        page_id: r.id,
        page_title: parsed.title,
      });
      return {
        id: r.id,
        knowledge_id: parsed.knowledge_id,
        position: r.position,
        url: urlFor(ctx, parsed.knowledge_id, r.id),
        created_at: r.created_at,
      };
    },

    async edit_page(input) {
      const parsed = EditPageSchema.parse(input);
      gateEditByPid(parsed.page_id);
      const beforePage = pages.get(parsed.page_id);
      if (!beforePage) throw new Error(`page #${parsed.page_id} not found`);
      const before = beforePage;
      const oldHashes = extractImageHashesSet(beforePage.content);
      const oldFiles = fileRefs(beforePage.content);
      const r = pages.update(parsed.page_id, parsed);
      const afterPage = pages.get(parsed.page_id);
      const newHashes = afterPage ? extractImageHashesSet(afterPage.content) : new Set<string>();
      const removed = new Set<string>([...oldHashes].filter((h) => !newHashes.has(h)));
      markDroppedRefs(db, "images", removed, parsed.page_id);
      gcFileRefs(oldFiles, afterPage?.content, parsed.page_id);
      logIf(
        "edit_page",
        parsed.user_prompt,
        before.knowledge_id,
        r.id,
        r.version,
      );
      recordActivity({
        action: "edit",
        target: "page",
        knowledge_id: before.knowledge_id,
        page_id: r.id,
      });
      return {
        id: r.id,
        knowledge_id: before.knowledge_id,
        version: r.version,
        updated_at: r.updated_at,
        url: urlFor(ctx, before.knowledge_id, r.id),
      };
    },

    async delete_page(input) {
      const parsed = DeletePageSchema.parse(input);
      gateEditByPid(parsed.page_id);
      // Snapshot title + parent knowledge BEFORE removing so the audit
      // row keeps human-readable context.
      const before = pages.getMetadata(parsed.page_id);
      if (!before) throw new Error(`page #${parsed.page_id} not found`);
      pages.remove(parsed.page_id);
      const { removed_images } = sweepAssets();
      recordActivity({
        action: "delete",
        target: "page",
        knowledge_id: before?.knowledge_id ?? null,
        page_id: parsed.page_id,
        page_title: before?.title ?? null,
      });
      return { id: parsed.page_id, deleted: true, removed_images };
    },

    async reorder_pages(input) {
      const parsed = ReorderPagesSchema.parse(input);
      gateEditByKid(parsed.knowledge_id);
      pages.reorder(parsed.knowledge_id, parsed.order);
      recordActivity({
        action: "reorder",
        target: "knowledge",
        knowledge_id: parsed.knowledge_id,
      });
      return { ok: true, order: parsed.order };
    },

    async move_page(input) {
      const parsed = MovePageSchema.parse(input);
      const meta = pages.getMetadata(parsed.page_id);
      if (!meta) throw new Error(`page #${parsed.page_id} not found`);
      if (parsed.knowledge_id !== undefined && parsed.knowledge_id !== meta.knowledge_id) {
        if (parsed.before !== undefined || parsed.after !== undefined) {
          throw new Error("moving to another document takes `position` (or nothing, for last), not before/after");
        }
        return moveToKnowledge({
          page_id: parsed.page_id,
          knowledge_id: parsed.knowledge_id,
          position: parsed.position,
          user_prompt: parsed.user_prompt,
        }, "move_page");
      }
      gateEditByPid(parsed.page_id);
      const r =
        parsed.position !== undefined
          ? pages.movePageTo(parsed.page_id, parsed.position)
          : pages.movePage(parsed.page_id, { before: parsed.before, after: parsed.after });
      recordActivity({
        action: "reorder",
        target: "knowledge",
        knowledge_id: r.knowledge_id,
        page_id: parsed.page_id,
      });
      logIf("move_page", parsed.user_prompt, r.knowledge_id, parsed.page_id, null);
      return { ok: true, order: r.order };
    },

    async move_page_to_knowledge(input) {
      return moveToKnowledge(MovePageToKnowledgeSchema.parse(input), "move_page_to_knowledge");
    },

    // ─── line ops ───

    async read_page(input) {
      const parsed = ReadPageSchema.parse(input);
      gateReadByPid(parsed.page_id);
      const meta = pages.getMetadata(parsed.page_id);
      if (!meta) throw new Error(`page #${parsed.page_id} not found`);
      const r = pages.readLines(parsed.page_id, parsed.line_start, parsed.line_end);
      const k = knowledge.get(meta.knowledge_id);
      const siblings = pages.list(meta.knowledge_id);
      const baseEnvelope = {
        page_id: parsed.page_id,
        knowledge_id: meta.knowledge_id,
        title: meta.title,
        position: meta.position,
        version: meta.version,
        knowledge: {
          id: meta.knowledge_id,
          title: k?.title ?? "(unknown)",
          project: k?.project ?? null,
          version: k?.version ?? 0,
          updated_at: k?.updated_at ?? "",
          url: urlFor(ctx, meta.knowledge_id),
          pages: siblings.map((p) => ({
            id: p.id,
            title: p.title,
            position: p.position,
            line_count: p.line_count,
            url: urlFor(ctx, meta.knowledge_id, p.id),
            is_current: p.id === parsed.page_id,
          })),
        },
        url: urlFor(ctx, meta.knowledge_id, parsed.page_id, r.line_start),
      };
      // Default to summary mode for a whole-page read — saves tokens on
      // every navigation/probe read. A line range is almost always read to
      // be edited, so it defaults to full (verbatim + hash).
      const imgBase = ctx.publicBaseUrl.replace(/\/$/, "");
      const ranged = parsed.line_start !== undefined || parsed.line_end !== undefined;
      const mode = parsed.mode ?? (ranged ? "full" : "summary");
      if (mode === "summary") {
        const summary = pages.summarizePageContent(r.content);
        const { skeleton } = summary;
        // summarizePageContent numbers from the start of the slice.
        const shift = r.line_start - 1;
        const blocks = summary.blocks.map((b) => ({
          ...b,
          source_line_start: b.source_line_start + shift,
          source_line_end: b.source_line_end + shift,
        }));
        const skelContent = parsed.absolute_image_urls
          ? absolutizeImgUrls(skeleton, imgBase)
          : skeleton;
        const skelLines = skelContent === "" ? 0 : skelContent.split("\n").length;
        return {
          ...baseEnvelope,
          mode: "summary" as const,
          content: skelContent,
          total_lines: skelLines,
          source_total_lines: r.total_lines,
          line_start: r.line_start,
          line_end: r.line_end,
          // Hash omitted on purpose — skeleton's hash doesn't match
          // the source so it would only mislead `expected_hash`
          // callers. Re-read with `mode: "full"` to get an editable
          // slice + hash.
          blocks: blocks.map((b) => ({
            ...b,
            url: urlFor(
              ctx,
              meta.knowledge_id,
              parsed.page_id,
              b.source_line_start,
            ),
          })),
          images_referenced: extractImageRefs(r.content, imgBase),
        };
      }
      // Full mode: strip inline `style="..."` from every html-embed
      // fence body unless the caller opted in to see them. Keeps the
      // common "AI reading to edit text" path cheap.
      const stripped = parsed.include_styles
        ? r.content
        : stripHtmlEmbedStylesInMarkdown(r.content);
      const fullContent = parsed.absolute_image_urls
        ? absolutizeImgUrls(stripped, imgBase)
        : stripped;
      // Any transform that changed the returned content (style-strip OR
      // absolute-url rewrite) makes it unsafe to write back via
      // `edit_lines` — omit the hash so a stale/edited body can't be
      // committed over the source.
      const contentChanged = fullContent !== r.content;
      return {
        ...baseEnvelope,
        mode: "full" as const,
        content: fullContent,
        total_lines: r.total_lines,
        line_start: r.line_start,
        line_end: r.line_end,
        ...(contentChanged ? {} : { hash: r.hash }),
        // Refs are parsed from the original (relative) source so detection
        // works and `src` stays relative; `url` carries the absolute form.
        images_referenced: extractImageRefs(r.content, imgBase),
      };
    },

    async edit_lines(input) {
      const parsed = EditLinesSchema.parse(input);
      gateEditByPid(parsed.page_id);
      const beforePage = pages.get(parsed.page_id);
      if (!beforePage) throw new Error(`page #${parsed.page_id} not found`);
      const meta = beforePage;
      const oldHashes = extractImageHashesSet(beforePage.content);
      const oldFiles = fileRefs(beforePage.content);
      const r = pages.editLines(
        parsed.page_id,
        parsed.line_start,
        parsed.line_end,
        parsed.new_text,
        parsed.expected_hash,
      );
      const afterPage = pages.get(parsed.page_id);
      const newHashes = afterPage ? extractImageHashesSet(afterPage.content) : new Set<string>();
      const removed = new Set<string>([...oldHashes].filter((h) => !newHashes.has(h)));
      markDroppedRefs(db, "images", removed, parsed.page_id);
      gcFileRefs(oldFiles, afterPage?.content, parsed.page_id);
      logIf(
        "edit_lines",
        parsed.user_prompt,
        meta.knowledge_id,
        r.id,
        r.version,
      );
      recordActivity({
        action: "edit",
        target: "page",
        knowledge_id: meta.knowledge_id,
        page_id: r.id,
      });
      return withFeedback(
        {
          id: r.id,
          knowledge_id: meta.knowledge_id,
          version: r.version,
          new_line_count: r.new_line_count,
          url: urlFor(ctx, meta.knowledge_id, r.id, parsed.line_start),
        },
        r,
      );
    },

    async edit_section(input) {
      const parsed = EditSectionSchema.parse(input);
      gateEditByPid(parsed.page_id);
      const beforePage = pages.get(parsed.page_id);
      if (!beforePage) throw new Error(`page #${parsed.page_id} not found`);
      const meta = beforePage;
      const oldHashes = extractImageHashesSet(beforePage.content);
      const oldFiles = fileRefs(beforePage.content);
      const r = pages.editSection(parsed.page_id, parsed.heading, parsed.new_content);
      const afterPage = pages.get(parsed.page_id);
      const newHashes = afterPage ? extractImageHashesSet(afterPage.content) : new Set<string>();
      const removed = new Set<string>([...oldHashes].filter((h) => !newHashes.has(h)));
      markDroppedRefs(db, "images", removed, parsed.page_id);
      gcFileRefs(oldFiles, afterPage?.content, parsed.page_id);
      logIf(
        "edit_section",
        parsed.user_prompt,
        meta.knowledge_id,
        r.id,
        r.version,
      );
      recordActivity({
        action: "edit",
        target: "page",
        knowledge_id: meta.knowledge_id,
        page_id: r.id,
      });
      return withFeedback(
        {
          id: r.id,
          knowledge_id: meta.knowledge_id,
          version: r.version,
          new_line_count: r.new_line_count,
          replaced_lines: r.replaced_lines,
          url: urlFor(ctx, meta.knowledge_id, r.id),
        },
        r,
      );
    },

    async replace_text(input) {
      const parsed = ReplaceTextSchema.parse(input);
      if (parsed.page_id != null) {
        gateEditByPid(parsed.page_id);
        const page = pages.getMetadata(parsed.page_id);
        if (!page) throw new Error(`page #${parsed.page_id} not found`);
        if (page.knowledge_id !== parsed.knowledge_id) {
          throw new Error(
            `page #${parsed.page_id} is not in knowledge &${parsed.knowledge_id} (it is in &${page.knowledge_id})`,
          );
        }
      } else {
        gateEditByKid(parsed.knowledge_id);
      }
      // Only snapshot when `find` could plausibly contain an image
      // hash — otherwise the diff is provably empty and we skip the
      // overhead. Same heuristic for the rare cross-page rename case.
      const mayAffectImages = /\/(img|file)\//i.test(parsed.find);
      const beforeSnapshots = new Map<number, Set<string>>();
      const beforeFileSnapshots = new Map<number, Set<string>>();
      if (mayAffectImages) {
        const targets =
          parsed.page_id != null
            ? [pages.getMetadata(parsed.page_id)].filter(
                (m): m is NonNullable<typeof m> => m !== null,
              )
            : pages.list(parsed.knowledge_id);
        for (const t of targets) {
          const got = pages.get(t.id);
          if (got) {
            beforeSnapshots.set(t.id, extractImageHashesSet(got.content));
            beforeFileSnapshots.set(t.id, fileRefs(got.content));
          }
        }
      }
      const r = pages.replaceText(
        parsed.knowledge_id,
        parsed.page_id,
        parsed.find,
        parsed.replace,
        parsed.count,
      );
      if (mayAffectImages) {
        for (const rep of r.replacements) {
          const oldHashes = beforeSnapshots.get(rep.page_id) ?? new Set<string>();
          const after = pages.get(rep.page_id);
          const newHashes = after ? extractImageHashesSet(after.content) : new Set<string>();
          const removed = new Set<string>(
            [...oldHashes].filter((h) => !newHashes.has(h)),
          );
          markDroppedRefs(db, "images", removed, rep.page_id);
          gcFileRefs(beforeFileSnapshots.get(rep.page_id) ?? new Set<string>(), after?.content, rep.page_id);
        }
      }
      const total = r.replacements.reduce((sum, it) => sum + it.count, 0);
      // Log once at the knowledge level — the prompt usually intended
      // the change conceptually, not per affected page.
      logIf(
        "replace_text",
        parsed.user_prompt,
        parsed.knowledge_id,
        parsed.page_id ?? null,
        null,
      );
      if (total > 0) {
        recordActivity({
          action: "edit",
          target: parsed.page_id != null ? "page" : "knowledge",
          knowledge_id: parsed.knowledge_id,
          page_id: parsed.page_id ?? null,
        });
      }
      return {
        replacements: r.replacements.map((it) => ({
          ...it,
          url: urlFor(ctx, parsed.knowledge_id, it.page_id),
        })),
        total,
      };
    },

    async search(input) {
      const parsed = SearchSchema.parse(input);
      // Push the caller's visible projects into the query rather than filtering
      // the results afterwards. Filtering after the fact would make `total`
      // count documents the caller may not see, and would silently shrink an
      // already-limited page of results.
      const visible = visibleProjectsForCaller();
      const requested = [parsed.project, ...(parsed.projects ?? [])].filter(
        (p): p is string => !!p,
      );
      let filters: { project?: string; projects?: string[] };
      if (visible === null) {
        filters = { project: parsed.project, projects: parsed.projects };
      } else {
        const allowed = requested.length
          ? requested.filter((p) => visible.has(p))
          : [...visible];
        // No overlap between what was asked for and what is visible — including
        // the case of a caller with no grants at all, where an absent filter
        // would mean "everything".
        if (allowed.length === 0) return { hits: [], total: 0, ...searchProjectItems(parsed, visible, []) };
        filters = { projects: allowed };
      }
      const scope = {
        ...filters,
        knowledge_id: parsed.knowledge_id,
        includeArchived: parsed.include_archived,
      };
      // `&N` / `#N` / `@N` are direct lookups that ignore the project filter
      // on purpose — but never the ACL, so they are gated here per hit.
      if (/^[&#@]\d+$/.test(parsed.query.trim())) {
        const hits = pages
          .search(parsed.query, { limit: parsed.limit })
          .filter((h) => visible === null || !h.project || visible.has(h.project));
        return {
          hits: hits.map((h) => ({
            ...h,
            url: urlFor(ctx, h.knowledge_id, h.page_id, h.line),
          })),
          total: hits.length,
          tasks: [],
          tasks_total: 0,
          notes: [],
          notes_total: 0,
        };
      }
      const { hits, total } = pages.searchWithTotal(parsed.query, { ...scope, limit: parsed.limit });
      const projectNames = visible === null ? (requested.length ? requested : null) : (filters.projects ?? []);
      return {
        hits: hits.map((h) => ({
          ...h,
          url: urlFor(ctx, h.knowledge_id, h.page_id, h.line),
        })),
        total,
        ...searchProjectItems(parsed, visible, projectNames),
      };
    },

    async get_block(input) {
      const parsed = GetBlockSchema.parse(input);
      if (parsed.summary) {
        const s = pages.getBlockSummary(parsed.id);
        if (!s) throw new Error(`block @${parsed.id} not found`);
        gateReadByProject(s.project);
        return {
          ...s,
          version: pages.getMetadata(s.page_id)?.version ?? 0,
          url: urlFor(ctx, s.knowledge_id, s.page_id, s.line_start),
        };
      }
      const b = pages.getBlock(parsed.id);
      if (!b) throw new Error(`block @${parsed.id} not found`);
      gateReadByProject(b.project);
      // For html-embed blocks, strip inline `style="..."` by default
      // so AI editing the body doesn't pay for presentation tokens.
      // `include_styles: true` keeps the raw HTML verbatim.
      const stripped =
        b.kind === "html-embed" && !parsed.include_styles
          ? {
              ...b,
              source: stripInlineStyles(b.source),
              inner: stripInlineStyles(b.inner),
            }
          : b;
      return {
        ...stripped,
        version: pages.getMetadata(b.page_id)?.version ?? 0,
        url: urlFor(ctx, b.knowledge_id, b.page_id, b.line_start),
      };
    },

    async find_table_rows(input) {
      const parsed = FindTableRowsSchema.parse(input);
      const r = pages.findTableRows(parsed.block_id, {
        q: parsed.q,
        where: parsed.where,
        columns: parsed.columns,
        limit: parsed.limit,
      });
      gateReadByKid(r.knowledge_id);
      return {
        ...r,
        matches: r.matches.map((m) => ({
          ...m,
          url: urlFor(ctx, r.knowledge_id, r.page_id, m.source_line),
        })),
      };
    },

    async get_table_rows(input) {
      const parsed = GetTableRowsSchema.parse(input);
      const r = pages.getTableRows(parsed.block_id, {
        start: parsed.start,
        end: parsed.end,
        offset: parsed.offset,
        limit: parsed.limit,
      });
      gateReadByKid(r.knowledge_id);
      return {
        ...r,
        url: urlFor(ctx, r.knowledge_id, r.page_id),
        matches: r.matches.map((m) => ({
          ...m,
          url: urlFor(ctx, r.knowledge_id, r.page_id, m.source_line),
        })),
      };
    },

    async get_table_rows_with_checkbox(input) {
      const parsed = GetTableRowsWithCheckboxSchema.parse(input);
      const r = pages.getTableRowsWithCheckbox(parsed.block_id, {
        checked: parsed.checked,
        limit: parsed.limit,
      });
      gateReadByKid(r.knowledge_id);
      return {
        ...r,
        url: urlFor(ctx, r.knowledge_id, r.page_id),
        matches: r.matches.map((m) => ({
          ...m,
          url: urlFor(ctx, r.knowledge_id, r.page_id, m.source_line),
        })),
      };
    },

    async update_table_rows(input) {
      const parsed = UpdateTableRowsSchema.parse(input);
      // Project-edit gate via the owning page.
      const summary = pages.getBlockSummary(parsed.block_id);
      if (summary) gateEditByProject(summary.project);
      const r = pages.updateTableRows(parsed.block_id, {
        start: parsed.start,
        end: parsed.end,
        offset: parsed.offset,
        newRows: parsed.new_rows,
        expectedVersion: parsed.expected_version,
      });
      logIf(
        "update_table_rows",
        parsed.user_prompt,
        r.knowledge_id,
        r.page_id,
        r.page_version,
      );
      recordActivity({
        action: "edit",
        target: "block",
        knowledge_id: r.knowledge_id,
        page_id: r.page_id,
        block_id: parsed.block_id,
      });
      return {
        page_id: r.page_id,
        knowledge_id: r.knowledge_id,
        page_version: r.page_version,
        updated_count: r.updated_count,
        url: urlFor(ctx, r.knowledge_id, r.page_id),
      };
    },

    async append_table_rows(input) {
      const parsed = AppendTableRowsSchema.parse(input);
      const summary = pages.getBlockSummary(parsed.block_id);
      if (summary) gateEditByProject(summary.project);
      const r = pages.appendTableRows(parsed.block_id, {
        newRows: parsed.new_rows,
        expectedVersion: parsed.expected_version,
      });
      logIf(
        "append_table_rows",
        parsed.user_prompt,
        r.knowledge_id,
        r.page_id,
        r.page_version,
      );
      recordActivity({
        action: "edit",
        target: "block",
        knowledge_id: r.knowledge_id,
        page_id: r.page_id,
        block_id: parsed.block_id,
      });
      return {
        page_id: r.page_id,
        knowledge_id: r.knowledge_id,
        page_version: r.page_version,
        appended_count: r.appended_count,
        new_row_indices: r.new_row_indices,
        url: urlFor(ctx, r.knowledge_id, r.page_id),
      };
    },

    async insert_table_rows(input) {
      const parsed = InsertTableRowsSchema.parse(input);
      const summary = pages.getBlockSummary(parsed.block_id);
      if (summary) gateEditByProject(summary.project);
      const r = pages.insertTableRows(parsed.block_id, {
        at: parsed.at,
        newRows: parsed.new_rows,
        expectedVersion: parsed.expected_version,
      });
      logIf(
        "insert_table_rows",
        parsed.user_prompt,
        r.knowledge_id,
        r.page_id,
        r.page_version,
      );
      recordActivity({
        action: "edit",
        target: "block",
        knowledge_id: r.knowledge_id,
        page_id: r.page_id,
        block_id: parsed.block_id,
      });
      return {
        page_id: r.page_id,
        knowledge_id: r.knowledge_id,
        page_version: r.page_version,
        inserted_count: r.inserted_count,
        new_row_indices: r.new_row_indices,
        url: urlFor(ctx, r.knowledge_id, r.page_id),
      };
    },

    async insert_lines(input) {
      const parsed = InsertLinesSchema.parse(input);
      gateEditByPid(parsed.page_id);
      const meta = pages.getMetadata(parsed.page_id);
      if (!meta) throw new Error(`page #${parsed.page_id} not found`);
      const r = pages.insertLines(
        parsed.page_id,
        parsed.at,
        parsed.new_text,
        parsed.expected_hash,
      );
      logIf(
        "insert_lines",
        parsed.user_prompt,
        meta.knowledge_id,
        r.id,
        r.version,
      );
      recordActivity({
        action: "edit",
        target: "page",
        knowledge_id: meta.knowledge_id,
        page_id: r.id,
      });
      return withFeedback(
        {
          id: r.id,
          knowledge_id: meta.knowledge_id,
          version: r.version,
          new_line_count: r.new_line_count,
          inserted_lines: r.inserted_lines,
          url: urlFor(ctx, meta.knowledge_id, r.id, parsed.at),
        },
        r,
      );
    },

    async add_lines(input) {
      const parsed = AddLinesSchema.parse(input);
      gateEditByPid(parsed.page_id);
      const meta = pages.getMetadata(parsed.page_id);
      if (!meta) throw new Error(`page #${parsed.page_id} not found`);
      const r = pages.addLines(
        parsed.page_id,
        parsed.new_text,
        parsed.expected_hash,
      );
      logIf(
        "add_lines",
        parsed.user_prompt,
        meta.knowledge_id,
        r.id,
        r.version,
      );
      recordActivity({
        action: "edit",
        target: "page",
        knowledge_id: meta.knowledge_id,
        page_id: r.id,
      });
      return withFeedback(
        {
          id: r.id,
          knowledge_id: meta.knowledge_id,
          version: r.version,
          new_line_count: r.new_line_count,
          appended_lines: r.appended_lines,
          url: urlFor(ctx, meta.knowledge_id, r.id),
        },
        r,
      );
    },

    async set_block_caption(input) {
      const parsed = SetBlockCaptionSchema.parse(input);
      const summary = pages.getBlockSummary(parsed.id);
      if (summary) gateEditByProject(summary.project);
      const r = pages.setBlockCaption(parsed.id, parsed.caption);
      logIf(
        "set_block_caption",
        parsed.user_prompt,
        r.knowledge_id,
        r.page_id,
        null,
      );
      recordActivity({
        action: "caption",
        target: "block",
        knowledge_id: r.knowledge_id,
        page_id: r.page_id,
        block_id: r.block_id,
        block_caption: r.caption,
      });
      return {
        ...r,
        url: urlFor(ctx, r.knowledge_id, r.page_id),
      };
    },

    async add_image(input) {
      const parsed = AddImageSchema.parse(input);
      // Without `project` nothing is gated: the image sits in the shared pool
      // until a page embeds it, and that edit enforces per-project access.
      const place = resolvePlace(parsed.project, parsed.folder);
      let bytes: Buffer;
      let mime: string;
      let name = parsed.filename;
      if (parsed.path !== undefined && parsed.path.length > 0) {
        // Local-path branch: server reads bytes off its own disk so no
        // base64 ever travels through the MCP request. Gated + sandboxed
        // in readLocalImageFile.
        const file = readLocalImageFile(parsed.path, ctx, parsed.mime_type);
        bytes = file.buffer;
        mime = file.mime;
        name = path.basename(parsed.path);
      } else {
        const raw = parsed.data_base64!.replace(/^data:[^,]+,/, ""); // strip data: URI if present
        try {
          bytes = Buffer.from(raw, "base64");
        } catch (e) {
          throw new Error(`base64 decode failed: ${(e as Error).message}`);
        }
        mime = parsed.mime_type!; // superRefine guarantees presence with base64
      }
      return this.store_image(bytes, mime, parsed.alt ?? null, { name, place });
    },

    async store_image(bytes, mime, alt, opts) {
      gatePlace(opts?.place);
      const meta = images.add(bytes, mime, alt ?? null, opts?.name ?? null);
      const base = ctx.publicBaseUrl.replace(/\/$/, "");
      const placed = placeStored(opts?.place, { kind: "image", hash: meta.hash, name: opts?.name ?? alt });
      return {
        ...meta,
        ...placed,
        markdown: imageMarkdown(meta.src, meta.alt),
        warnings: imageWarnings(meta),
        url: `${base}${meta.src}`,
      };
    },

    async store_file(bytes, name, opts) {
      if (!files) throw new Error("file attachments are not enabled on this server");
      gatePlace(opts?.place);
      const meta = files.add(bytes, name, opts?.mime ?? null);
      const base = ctx.publicBaseUrl.replace(/\/$/, "");
      const entry: Record<string, unknown> = {
        src: meta.src,
        name: meta.name,
        size_bytes: meta.size_bytes,
        mime: meta.mime,
      };
      if (opts?.description) entry.description = opts.description;
      const placed = placeStored(opts?.place, { kind: "file", hash: meta.hash, name });
      return {
        ...meta,
        ...placed,
        url: `${base}${meta.src}`,
        fence: "```file\n" + JSON.stringify(entry) + "\n```",
      };
    },

    async get_upload_url(input) {
      const parsed = GetUploadUrlSchema.parse(input);
      if (!ctx.uploadTickets) throw new Error("uploads are not enabled on this server");
      const place = resolvePlace(parsed.project, parsed.folder);
      const ticket = ctx.uploadTickets.issue(getCallContext().user_id ?? null, place);
      const root = `${ctx.publicBaseUrl.replace(/\/$/, "")}/api/upload/${ticket.token}`;
      return {
        image_url: `${root}/image`,
        file_url: `${root}/file`,
        expires_at: new Date(ticket.expires_at).toISOString(),
        image_curl: `curl -sS --data-binary @<FILE> '${root}/image?alt=<URL-ENCODED ALT>&name=<FILENAME>'`,
        file_curl: `curl -sS --data-binary @<FILE> '${root}/file?name=<URL-ENCODED NAME>&description=<OPTIONAL>'`,
      };
    },

    async add_file(input) {
      const parsed = AddFileSchema.parse(input);
      if (!files) throw new Error("file attachments are not enabled on this server");
      const place = resolvePlace(parsed.project, parsed.folder);
      let bytes: Buffer;
      let name: string;
      if (parsed.path !== undefined && parsed.path.length > 0) {
        const local = readLocalBytes(parsed.path, ctx, FILE_MAX_BYTES, "file");
        bytes = local.buffer;
        name = parsed.name ?? path.basename(local.resolved);
      } else {
        const raw = parsed.data_base64!.replace(/^data:[^,]+,/, "");
        try {
          bytes = Buffer.from(raw, "base64");
        } catch (e) {
          throw new Error(`base64 decode failed: ${(e as Error).message}`);
        }
        name = parsed.name!; // superRefine guarantees presence with base64
      }
      return this.store_file(bytes, name, {
        mime: parsed.mime_type ?? null,
        description: parsed.description ?? null,
        place,
      });
    },

    async list_files(input) {
      const { project: name, limit, type, ...filter } = ListFilesSchema.parse(input);
      gateReadByProject(name);
      const project = tasks.ensureProject(name);
      const found = type === "app" ? [] : projectFiles.search(project.id, { ...filter, type });
      const foundApps = type === undefined || type === "app" ? apps.search(project.id, filter) : [];
      return {
        total: found.length,
        total_bytes: found.reduce((sum, file) => sum + file.size_bytes, 0),
        files: found.slice(0, limit ?? DEFAULT_LIST_LIMIT).map((file) => fileEntry(project.id, file)),
        ...(foundApps.length > 0 && {
          total_apps: foundApps.length,
          apps: foundApps.slice(0, limit ?? DEFAULT_LIST_LIMIT).map((app) => ({
            id: app.id,
            path: app.path,
            description: app.description,
            version: app.version,
            size_bytes: app.size_bytes,
            used_by: { pages: app.used_by.pages, tasks: app.used_by.tasks },
            url: appLink(app.id),
          })),
        }),
      };
    },

    async add_app(input) {
      const parsed = AddAppSchema.parse(input);
      gateEditByProject(parsed.project);
      const project = tasks.ensureProject(parsed.project);
      const given = appFiles(parsed.files);
      const app = db.transaction(() =>
        apps.add(project.id, {
          name: parsed.name,
          description: parsed.description,
          folder_id: projectFiles.folderAt(project.id, parsed.folder ?? "", { create: true }),
          files: given,
        }),
      )();
      return appResult(app);
    },

    async read_app(input) {
      const { id, path: file, version, line_start, line_end } = ReadAppSchema.parse(input);
      const row = requireApp(id, gateReadByProject);
      const at = version ?? row.version;
      if (file === undefined) {
        const { name, description, folder, versions, used_in } = apps.info(id);
        const project = projectFiles.getProject(row.project_id)?.name ?? "";
        return { id, name, project, folder, description, version: at, url: appLink(id), files: apps.files(id, at), versions, used_in };
      }
      const content = apps.contents(id, at).get(file);
      if (!content) throw new Error(`${file} is not in version ${at} of app ${id}`);
      const text = textOf(content);
      if (text === null) throw new Error(`${file} is not text (${content.length} bytes)`);
      const lines = text.split("\n");
      const start = Math.min(line_start ?? 1, lines.length);
      const end = Math.min(line_end ?? lines.length, lines.length);
      return {
        id,
        path: file,
        version: at,
        total_lines: lines.length,
        line_start: start,
        line_end: end,
        content: lines.slice(start - 1, end).join("\n"),
      };
    },

    async edit_app(input) {
      const { id, folder, write, ...change } = EditAppSchema.parse(input);
      const row = requireApp(id, gateEditByProject);
      const given = write && appFiles(write);
      const app = db.transaction(() =>
        apps.edit(id, {
          ...change,
          write: given,
          folder_id: folder === undefined ? undefined : projectFiles.folderAt(row.project_id, folder, { create: true }),
        }),
      )();
      return appResult(app);
    },

    async edit_file(input) {
      const { id, ...change } = EditFileSchema.parse(input);
      const file = projectFiles.get(id);
      if (!file) throw new Error(`file ${id} not found`);
      gateEditByProject(projectFiles.getProject(file.project_id)?.name);
      return fileEntry(file.project_id, projectFiles.editAt(id, change));
    },

    async seal_secret(input) {
      const parsed = SealSecretSchema.parse(input);
      const { key, key_source } = resolveSecretKey(parsed.key);
      const env = await sealSecret(parsed.text, key, { label: parsed.label, hint: parsed.hint });
      return { fence: formatSecretFence(env), label: env.label ?? null, key_source };
    },

    async reveal_secret(input) {
      const parsed = RevealSecretSchema.parse(input);
      let pageId: number;
      let wantBlock: number | null = null;
      if (parsed.block_id != null) {
        const b = pages.getBlockSummary(parsed.block_id);
        if (!b) throw new Error(`block @${parsed.block_id} not found`);
        if (b.kind !== "secret") throw new Error(`block @${parsed.block_id} is a ${b.kind} block, not a secret`);
        pageId = b.page_id;
        wantBlock = parsed.block_id;
      } else {
        pageId = parsed.page_id!;
      }
      gateReadByPid(pageId);
      const meta = pages.getMetadata(pageId);
      if (!meta) throw new Error(`page #${pageId} not found`);
      const all = findSecretFences(pages.get(pageId)!.content);
      if (all.length === 0) throw new Error(`page #${pageId} has no secret blocks`);
      let candidates = wantBlock == null ? all : all.filter((f) => f.block_id === wantBlock);
      if (parsed.label !== undefined) {
        const want = parsed.label.trim().toLowerCase();
        candidates = candidates.filter((f) => (f.label ?? "").trim().toLowerCase() === want);
        if (candidates.length === 0) throw new Error(`no secret labelled "${parsed.label}" on page #${pageId}`);
      }
      if (parsed.index !== undefined) {
        candidates = candidates.filter((f) => f.index === parsed.index);
        if (candidates.length === 0) throw new Error(`no secret at index ${parsed.index} on page #${pageId}`);
      }
      if (candidates.length > 1) {
        const list = candidates.map((f) => `${f.index}: "${f.label ?? ""}"${f.block_id != null ? ` (@${f.block_id})` : ""}`).join(", ");
        throw new Error(`page #${pageId} has ${candidates.length} secrets — pass label or index: ${list}`);
      }
      const hit = candidates[0];
      const { key, key_source } = resolveSecretKey(parsed.key);
      const text = await unsealSecret(hit.envelope, key);
      recordActivity({
        action: "reveal",
        target: "secret",
        knowledge_id: meta.knowledge_id,
        page_id: pageId,
        block_id: hit.block_id,
        block_caption: hit.label,
      });
      return {
        text,
        label: hit.label,
        hint: hit.envelope.hint ?? null,
        block_id: hit.block_id,
        page_id: pageId,
        knowledge_id: meta.knowledge_id,
        index: hit.index,
        key_source,
        url: urlFor(ctx, meta.knowledge_id, pageId, hit.line),
      };
    },

    async get_image(input) {
      const parsed = GetImageSchema.parse(input);
      const meta = parsed.hash
        ? images.get(parsed.hash)
        : images.getBySrc(parsed.src!);
      if (!meta) throw new Error(`image not found`);
      const base = ctx.publicBaseUrl.replace(/\/$/, "");
      const url = `${base}${meta.src}`;
      // `mode: "meta"` never reads bytes — cheapest path, lets an agent
      // decide what an image is without dragging base64 into context.
      // Omitted mode keeps the legacy "inline when under cap" behavior so
      // existing callers don't break (default flips to "meta" in a future
      // major — &50 #325).
      if (parsed.mode === "meta") {
        return { ...meta, url, embedded: false, mode: "meta" as const };
      }
      const readEdge = parsed.max_edge ?? ctx.imageReadMaxEdge ?? DEFAULT_IMAGE_READ_MAX_EDGE;
      // An SVG original is text no model host can display, so it is always
      // rasterized — `original` only lifts the size cap for rasters.
      const maxEdge = parsed.original && meta.ext !== "svg" ? null : readEdge;
      const v =
        maxEdge == null
          ? {
              bytes: images.readBytes(meta.hash, meta.ext),
              mime: meta.mime,
              width: meta.width,
              height: meta.height,
              resized: false,
            }
          : await images.variant(meta, maxEdge);
      const served = {
        mime: v.mime,
        width: v.width,
        height: v.height,
        size_bytes: v.bytes.length,
        resized: v.resized,
      };
      const cap = parsed.max_bytes ?? 6 * 1024 * 1024;
      if (v.bytes.length > cap) {
        return { ...meta, url, embedded: false, mode: "full" as const, served };
      }
      return {
        ...meta,
        url,
        embedded: true,
        mode: "full" as const,
        served,
        data_base64: v.bytes.toString("base64"),
      };
    },

    async get_example(input) {
      const parsed = GetExampleSchema.parse(input);
      const kind = (parsed.kind ?? "full") as ExampleKind;
      const full = readExample(kind);
      const lines = full.split("\n");
      const total = lines.length;
      const outline = exampleOutline(full);

      if (parsed.outline_only) {
        return { kind, total_lines: total, outline, content: "" };
      }
      if (parsed.line_start !== undefined || parsed.line_end !== undefined) {
        const start = Math.max(1, parsed.line_start ?? 1);
        const end = Math.min(total, parsed.line_end ?? total);
        const slice = start > end ? "" : lines.slice(start - 1, end).join("\n");
        return {
          kind,
          total_lines: total,
          outline,
          content: slice,
          line_start: start,
          line_end: end,
        };
      }
      return { kind, total_lines: total, outline, content: full };
    },

    async get_prompt_log(input) {
      const parsed = GetPromptLogSchema.parse(input);
      gateReadByKid(parsed.knowledge_id);
      const meta = knowledge.get(parsed.knowledge_id);
      if (!meta) throw new Error(`knowledge #${parsed.knowledge_id} not found`);
      const entries = promptLog.listForKnowledge(parsed.knowledge_id, {
        limit: parsed.limit,
        offset: parsed.offset,
      });
      return {
        knowledge_id: parsed.knowledge_id,
        total: promptLog.countForKnowledge(parsed.knowledge_id),
        entries,
      };
    },

    async toggle_task(input) {
      const parsed = ToggleTaskSchema.parse(input);
      gateEditByPid(parsed.page_id);
      const meta = pages.getMetadata(parsed.page_id);
      if (!meta) throw new Error(`page #${parsed.page_id} not found`);
      const r = pages.toggleTaskAtIndex(parsed.page_id, parsed.index, {
        expectedVersion: parsed.expected_version,
      });
      logIf(
        "toggle_task",
        parsed.user_prompt,
        meta.knowledge_id,
        parsed.page_id,
        r.version,
      );
      recordActivity({
        action: "toggle",
        target: "task",
        knowledge_id: meta.knowledge_id,
        page_id: parsed.page_id,
      });
      return {
        page_id: parsed.page_id,
        knowledge_id: meta.knowledge_id,
        index: r.index,
        done: r.done,
        version: r.version,
        updated_at: r.updated_at,
        url: urlFor(ctx, meta.knowledge_id, parsed.page_id),
      };
    },

    async list_projects() {
      const visible = visibleProjectsForCaller();
      return {
        projects: knowledge
          .listProjects()
          .filter((p) => visible === null || visible.has(p.name))
          .map(({ id, name, icon, count }) => ({ id, name, icon, knowledge_count: count })),
      };
    },

    async edit_project(input) {
      const parsed = EditProjectSchema.parse(input);
      gateEditByProject(parsed.project);
      return knowledge.setProjectIcon(parsed.project, parsed.icon);
    },

    async add_task(input) {
      const parsed = AddTaskSchema.parse(input);
      gateEditByProject(parsed.project);
      const project = tasks.ensureProject(parsed.project);
      const { project: _project, assignee, module, column, milestone, ...fields } = parsed;
      return withTaskUrl(
        tasks.add(project.id, {
          ...fields,
          ...tasks.placementByName(project.id, null, { module, column, status: parsed.status }),
          ...(milestone === undefined ? {} : { milestone_id: tasks.milestones.resolve(project.id, milestone).id }),
          assignee_id: assignee === undefined ? undefined : tasks.resolveAssignee(project.name, assignee, callerId()),
        }),
      );
    },

    async list_tasks(input) {
      const parsed = ListTasksSchema.parse(input);
      gateReadByProject(parsed.project);
      const project = tasks.ensureProject(parsed.project);
      const moduleId = parsed.module === undefined ? undefined : tasks.modules.resolveModule(project.id, parsed.module).id;
      if (parsed.next) {
        const next = tasks.next(project.id, callerId(), moduleId);
        return { ...governing(project.id, next?.module_id ?? moduleId), tasks: next ? [compactTask(next)] : [] };
      }
      const rows = tasks.list(project.id, {
        statuses: parsed.status ?? DEFAULT_LIST_STATUSES,
        assigneeId:
          parsed.assignee === undefined ? undefined : tasks.resolveAssignee(project.name, parsed.assignee, callerId()),
        label: parsed.label,
        includeArchived: parsed.include_archived,
        limit: parsed.limit ?? DEFAULT_LIST_LIMIT,
        moduleId,
      });
      return { ...governing(project.id, moduleId), tasks: rows.map(compactTask) };
    },

    async edit_board_instructions(input) {
      const parsed = EditBoardInstructionsSchema.parse(input);
      gateEditByProject(parsed.project);
      const project = tasks.ensureProject(parsed.project);
      const { id } =
        parsed.module === undefined
          ? tasks.modules.generalModule(project.id)
          : tasks.modules.resolveModule(project.id, parsed.module);
      const saved = tasks.modules.setInstructions(id, parsed);
      return {
        project: project.name,
        module: saved.name,
        version: saved.instructions_version,
        url: `${ctx.publicBaseUrl.replace(/\/$/, "")}/?calendar=${project.id}&view=board&module=${id}`,
      };
    },

    async get_task(input) {
      const parsed = GetTaskSchema.parse(input);
      const task = tasks.get(parsed.task_id);
      if (!task) throw new Error(`task T${parsed.task_id} not found`);
      gateReadByProject(task.project);
      const comments = tasks.comments.list(task.id, parsed.all_comments ? undefined : DEFAULT_COMMENTS);
      return {
        ...governing(task.project_id, task.module_id),
        ...withTaskUrl(task),
        comments: comments.map((c) => ({
          id: c.id,
          author: c.author?.display_name ?? null,
          ai: c.ai,
          body: c.body,
          created_at: c.created_at,
          ...(c.edited_at === null ? {} : { edited_at: c.edited_at }),
        })),
      };
    },

    async add_task_comment(input) {
      const parsed = AddTaskCommentSchema.parse(input);
      const task = tasks.get(parsed.task_id);
      if (!task) throw new Error(`task T${parsed.task_id} not found`);
      gateEditByProject(task.project);
      const { id } = tasks.comments.add(task.id, parsed.body);
      return { id, task_id: task.id, url: taskUrl(ctx, task.project_id, task.id) };
    },

    async edit_task(input) {
      const parsed = EditTaskSchema.parse(input);
      const current = tasks.get(parsed.task_id);
      if (!current) throw new Error(`task T${parsed.task_id} not found`);
      gateEditByProject(current.project);
      const { task_id, assignee, module, column, milestone, ...fields } = parsed;
      return withTaskUrl(
        tasks.edit(task_id, {
          ...fields,
          ...tasks.placementByName(current.project_id, current.module_id, { module, column, status: parsed.status }),
          ...(milestone === undefined
            ? {}
            : { milestone_id: milestone === null ? null : tasks.milestones.resolve(current.project_id, milestone).id }),
          ...(assignee === undefined
            ? {}
            : { assignee_id: assignee === null ? null : tasks.resolveAssignee(current.project, assignee, callerId()) }),
        }),
      );
    },

    async add_note(input) {
      const parsed = AddNoteSchema.parse(input);
      gateEditByProject(parsed.project);
      const project = tasks.ensureProject(parsed.project);
      const { project: _project, ...fields } = parsed;
      return withNoteUrl(notes.add(project.id, fields));
    },

    async list_notes(input) {
      const parsed = ListNotesSchema.parse(input);
      let projectIds: number[] | undefined;
      if (parsed.project !== undefined) {
        gateReadByProject(parsed.project);
        projectIds = [tasks.ensureProject(parsed.project).id];
      } else {
        // Pushed into the query for the same reason as `search`: filtering after
        // the limit would miscount `total` and silently shrink the page.
        const visible = visibleProjectsForCaller();
        if (visible !== null) projectIds = notes.projectIdsNamed([...visible]);
      }
      const found = notes.search({
        projectIds,
        query: parsed.query,
        state: parsed.state,
        limit: parsed.limit ?? DEFAULT_LIST_LIMIT,
      });
      return {
        total: found.total,
        notes: found.notes.map((note) => ({
          id: note.id,
          project: noteProjectName(note),
          title: note.title,
          preview: notePreview(note),
          labels: note.labels,
          pinned: note.pinned,
          version: note.version,
          updated_at: note.updated_at,
          url: noteUrl(ctx, note.project_id, note.id),
        })),
      };
    },

    async get_note(input) {
      const parsed = GetNoteSchema.parse(input);
      const note = requireNote(parsed.note_id);
      gateReadByProject(noteProjectName(note));
      return withNoteUrl(note);
    },

    async edit_note(input) {
      const parsed = EditNoteSchema.parse(input);
      gateEditByProject(noteProjectName(requireNote(parsed.note_id)));
      const { note_id, ...fields } = parsed;
      return withNoteUrl(notes.edit(note_id, fields));
    },
  };
}

export { pageEntryShape };
