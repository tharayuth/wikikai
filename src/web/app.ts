import express, { type Express, type Request, type Response, type NextFunction, type ErrorRequestHandler } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderMarkdown, type RenderOptions } from "../render/markdown.js";
import type { KnowledgeStore } from "../store/knowledge.js";
import type { PageStore } from "../store/pages.js";
import {
  type ImageStore,
  IMAGE_MAX_BYTES,
  mimeForExt,
  parseImageSrc,
  sniffImageMime,
} from "../store/images.js";
import { FILE_MAX_BYTES } from "../store/files.js";
import type { UploadTicketStore } from "../lib/uploadTickets.js";
import type { PromptLogStore } from "../store/promptLog.js";
import type { ActivityLogStore } from "../store/activityLog.js";
import type { UserStore, SessionStore } from "../store/users.js";
import type { PermissionStore } from "../store/permissions.js";
import type { ToolHandlers } from "../mcp/handlers.js";
import { extractMermaidFences, mermaidViewerHtml } from "./mermaidViewer.js";
import { extractChartConfigs, chartViewerHtml } from "./chartViewer.js";
import { getRecentToolCall, onEvent } from "../lib/events.js";
import { withCallContext } from "../lib/callContext.js";
import { parseSecretEnvelope, unsealSecret } from "../lib/secret.js";
import {
  attachAuthRoutes,
  requireAuth,
  sessionMiddleware,
} from "./auth.js";
import { ForbiddenError, assertProjectAccess } from "../lib/permissions.js";
import { findProjectIcon, searchProjectIcons } from "../lib/projectIcons.js";
import type { ShareUserStore } from "../store/shareUsers.js";
import {
  TEXT_PREVIEW_MAX_BYTES,
  inlineViewMime,
  isProbablyText,
  parseFileSrc,
  type FileStore,
} from "../store/files.js";
import {
  ShareLoginLimiter,
  clearShareCookie,
  resolveShareViewer,
  setShareCookie,
} from "./shareAccess.js";
import {
  ProjectHasMilestonesError,
  ProjectHasNotesError,
  ProjectHasTasksError,
  type KnowledgeMetadata,
} from "../store/knowledge.js";
import { ProjectHasFilesError } from "../store/filePlacement.js";
import type { NoteStore } from "../store/notes.js";
import type { AppStore } from "../store/apps.js";
import type { ProjectFileStore } from "../store/projectFiles.js";
import type { TaskStore } from "../store/tasks.js";
import { attachFileRoutes } from "./fileRoutes.js";
import { attachNoteRoutes } from "./noteRoutes.js";
import { PAGE_SANDBOX, isHtmlFile } from "../lib/fileView.js";
import { appsForReader, appsForShare, attachAppRoutes, type AppRouteOptions } from "./appRoutes.js";
import { disposition, sendStored } from "./sendStored.js";
import { attachTaskRoutes } from "./taskRoutes.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDistDir = path.resolve(here, "..", "..", "client", "dist");

export interface BuildAppOptions {
  knowledge: KnowledgeStore;
  pages: PageStore;
  images: ImageStore;
  promptLog: PromptLogStore;
  activityLog: ActivityLogStore;
  users: UserStore;
  sessions: SessionStore;
  permissions: PermissionStore;
  /** Per-knowledge throwaway credentials for password-protected share links. */
  shareUsers: ShareUserStore;
  /** Attachments (`add_file`). Optional so lightweight test apps can skip it. */
  files?: FileStore;
  /** Project tasks. Optional so lightweight test apps can skip it. */
  tasks?: TaskStore;
  notes?: NoteStore;
  /** The Files tab. Needs `files` as well. */
  projectFiles?: ProjectFileStore;
  /** Apps. Needs `projectFiles` as well. */
  apps?: AppStore;
  /** Defaults to true. When false, project-level ACL is bypassed. */
  projectAclEnabled?: boolean;
  handlers: ToolHandlers;
  publicBaseUrl: string;
  mcpHandler?: express.RequestHandler;
  /** When set, /mcp requires `Authorization: Bearer <token>` */
  mcpToken?: string | null;
  /** When true, every web route (SPA + /api) requires a session
   *  cookie; unauthenticated visitors get bounced to /login. */
  webAuth?: boolean;
  /** User id used to tag MCP-source activity-log rows. */
  mcpDefaultUserId?: number | null;
  /** Links issued by the `get_upload_url` tool. Without it the curl upload
   *  route answers 404 for every ticket. */
  uploadTickets?: UploadTicketStore;
}

/** Longest side of a list thumbnail: a 40px square stays sharp on a 2x screen. */
const THUMB_EDGE = 160;

/** Enough to choose from in the portal's icon picker without drawing the whole set. */
const ICON_SEARCH_LIMIT = 60;

export function buildApp(opts: BuildAppOptions): Express {
  const app = express();
  app.use(express.json({ limit: "16mb" }));
  app.disable("x-powered-by");

  const aclEnabled = opts.projectAclEnabled ?? true;

  /**
   * Throw `ForbiddenError` if the caller can't edit the affected
   * project. Admins, anonymous calls, and ACL-disabled mode bypass.
   * Pass a number (knowledge id, resolved via `opts.knowledge.get`)
   * or a project name string directly.
   */
  function gateEdit(req: Request, kidOrProject: number | string): void {
    if (!req.user || !aclEnabled || req.user.is_admin) return;
    let project: string;
    if (typeof kidOrProject === "number") {
      const k = opts.knowledge.get(kidOrProject);
      if (!k) throw new Error(`knowledge ${kidOrProject} not found`);
      project = k.project ?? "";
    } else {
      project = kidOrProject;
    }
    assertProjectAccess(req.user, project, "edit", opts.permissions, {
      enabled: aclEnabled,
    });
  }

  /** Admin-only guard for project-registry mutations. */
  function gateAdmin(req: Request): void {
    if (!aclEnabled) return;
    if (req.user && !req.user.is_admin) {
      throw new ForbiddenError("admin only");
    }
  }

  const authOpts = {
    users: opts.users,
    sessions: opts.sessions,
    permissions: opts.permissions,
    enabled: !!opts.webAuth,
  };

  // Read the session cookie + populate `req.user` AND tag the call
  // context for the activity-log recorder. Runs for every request so
  // both /api and the static SPA can see who's asking.
  app.use(sessionMiddleware(authOpts));
  // Gate guard — when WIKIKAI_WEB_AUTH=1, anonymous /api calls get 401
  // and anonymous SPA loads get redirected to /login.
  app.use(requireAuth(authOpts));
  attachAuthRoutes(app, authOpts);
  const appOpts: AppRouteOptions | null =
    opts.apps && opts.projectFiles
      ? { apps: opts.apps, projectFiles: opts.projectFiles, permissions: opts.permissions, aclEnabled }
      : null;
  if (appOpts) attachAppRoutes(app, appOpts);
  /** For rendering what a signed-in reader opens. */
  const forReader = (req: Request): RenderOptions => (appOpts ? { app: appsForReader(appOpts, req) } : {});
  if (opts.tasks) {
    attachTaskRoutes(app, { tasks: opts.tasks, permissions: opts.permissions, aclEnabled, forReader });
  }
  if (opts.notes && opts.permissions) {
    attachNoteRoutes(app, { notes: opts.notes, permissions: opts.permissions, aclEnabled });
  }
  if (opts.projectFiles && opts.files) {
    attachFileRoutes(app, {
      projectFiles: opts.projectFiles,
      apps: opts.apps,
      images: opts.images,
      files: opts.files,
      permissions: opts.permissions,
      aclEnabled,
    });
  }

  // ─── Images: content-addressed binary serving ───
  // Path is /img/<sha256>.<ext>; hash + ext are validated so no traversal
  // and the file is immutable, so we set a year-long cache header.
  // `?thumb=1` answers a small copy for the Files tab's list.
  app.get("/img/:filename", async (req, res, next) => {
    try {
      const parsed = parseImageSrc(`/img/${req.params.filename}`);
      if (!parsed) {
        res.status(400).type("text/plain").send("bad image filename");
        return;
      }
      const meta = opts.images.get(parsed.hash);
      if (!meta) {
        res.status(404).type("text/plain").send("image not found");
        return;
      }
      const file = opts.images.filePath(meta.hash, meta.ext);
      if (!fs.existsSync(file)) {
        res.status(404).type("text/plain").send("image file missing");
        return;
      }
      res.set("Cache-Control", "public, max-age=31536000, immutable");
      if (req.query.thumb === "1") {
        // An image the scaler cannot read is still worth showing as it is.
        const thumb = await opts.images.variant(meta, THUMB_EDGE).catch(() => null);
        if (thumb?.resized) {
          res.type(thumb.mime).end(thumb.bytes);
          return;
        }
      }
      res.type(mimeForExt(meta.ext) ?? meta.mime);
      // Opened on its own, an SVG is a document that can run scripts here.
      if (meta.ext === "svg") {
        res.set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:");
      }
      sendStored(res, file);
    } catch (e) {
      next(e);
    }
  });

  // ─── Files: attachment download ───
  // /file/<sha256>.<ext> — the hash is the whole credential (unguessable,
  // immutable), so this is open like /img/. Served as an attachment under
  // the ORIGINAL filename with a generic binary type by default: the bytes
  // are arbitrary user uploads and must never execute as a page in our
  // origin. `?view=1` shows it inline instead: PDF / images / audio / video
  // by extension, and ANY file whose bytes are text (sniffed, ≤ 5MB) as
  // text/plain under a sandboxing CSP — so `.http` or `.sql` previews work.
  // `?view=page` renders an HTML file, in a sandbox that gives it an origin of
  // its own, so its scripts run without the reader's session.
  // Everything else silently falls back to the download.
  app.get("/file/:filename", (req, res, next) => {
    try {
      const parsed = parseFileSrc(`/file/${req.params.filename}`);
      if (!parsed || !opts.files) {
        res.status(404).type("text/plain").send("file not found");
        return;
      }
      const meta = opts.files.get(parsed.hash);
      if (!meta || meta.ext !== parsed.ext) {
        res.status(404).type("text/plain").send("file not found");
        return;
      }
      const fp = opts.files.filePath(meta.hash, meta.ext);
      if (!fs.existsSync(fp)) {
        res.status(404).type("text/plain").send("file missing");
        return;
      }
      if (req.query.view === "page" && isHtmlFile(meta.ext)) {
        // A charset here beats the file's own <meta>, so only claim what is true.
        // setHeader, because Express's own res.set() would always add one.
        const utf8 = meta.size_bytes <= TEXT_PREVIEW_MAX_BYTES && isProbablyText(fs.readFileSync(fp));
        res.setHeader("Content-Type", utf8 ? "text/html; charset=utf-8" : "text/html");
        res.set({
          "Content-Disposition": disposition("inline", meta.name),
          "Content-Security-Policy": `sandbox ${PAGE_SANDBOX}`,
          "X-Content-Type-Options": "nosniff",
          // The address is what gives access to the file, so other sites must not see it.
          "Referrer-Policy": "no-referrer",
          // Revalidated, so a change to these headers reaches files already opened.
          // no-transform for the same reason as sendPageHtml: a proxy must not edit it.
          "Cache-Control": "private, no-cache, no-transform",
        });
        sendStored(res, fp);
        return;
      }
      const wantInline = req.query.view === "1" || req.query.view === "page";
      let inlineType = wantInline ? inlineViewMime(meta.ext) : null;
      let textBody: Buffer | null = null;
      if (wantInline && !inlineType && meta.size_bytes <= TEXT_PREVIEW_MAX_BYTES) {
        const bytes = fs.readFileSync(fp);
        if (isProbablyText(bytes)) {
          inlineType = "text/plain; charset=utf-8";
          textBody = bytes;
        }
      }
      res.setHeader("Content-Disposition", disposition(inlineType ? "inline" : "attachment", meta.name));
      res.setHeader("Content-Type", inlineType ?? "application/octet-stream");
      if (inlineType) res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.set("Cache-Control", "private, max-age=31536000, immutable");
      if (textBody) {
        res.setHeader("Content-Length", String(textBody.length));
        res.end(textBody);
        return;
      }
      sendStored(res, fp);
    } catch (e) {
      next(e);
    }
  });

  // Browser-friendly image upload — accepts base64 JSON (same shape as
  // the MCP `add_image` tool). Reuses the handler so dedup + alt + path
  // generation stay in one place.
  app.post("/api/images", async (req, res, next) => {
    try {
      const kidRaw = req.body?.knowledge_id;
      if (typeof kidRaw === "number" && Number.isInteger(kidRaw) && kidRaw > 0) {
        gateEdit(req, kidRaw);
      }
      // Only base64 fields are forwarded — `path` is intentionally NOT
      // accepted here. Local-path import must stay reachable solely via the
      // token-gated /mcp tool, never the un-auth-gated browser surface,
      // otherwise it becomes a file-exfiltration (LFI) vector.
      const result = await opts.handlers.add_image({
        data_base64: req.body?.data_base64,
        mime_type: req.body?.mime_type,
        alt: req.body?.alt,
        filename: req.body?.filename,
      });
      res.status(201).json(result);
    } catch (e) {
      const msg = (e as Error).message;
      if (
        msg.startsWith("base64 decode failed") ||
        msg.includes("Invalid enum value") ||
        msg.includes("Required") ||
        msg.includes("exactly one of") ||
        msg.includes("is required when sending")
      ) {
        res.status(400).json({ error: msg });
        return;
      }
      next(e);
    }
  });

  // ─── Curl upload (get_upload_url) ───
  // The bytes travel as the raw request body — `curl --data-binary @file` —
  // so an agent never writes a file out as base64. The unguessable ticket in
  // the path is the credential (the agent cannot see its MCP token); the
  // login wall lets /api/upload/ through for that reason.
  const rawBody = express.raw({ type: () => true, limit: FILE_MAX_BYTES });
  app.post(
    "/api/upload/:ticket/:kind",
    (req, res, next) =>
      rawBody(req, res, (err?: unknown) => {
        if (!err) return next();
        const e = err as { type?: string; message?: string };
        res.status(e.type === "entity.too.large" ? 413 : 400).json({
          error: e.type === "entity.too.large" ? "file too large (max 50MB)" : (e.message ?? "bad body"),
        });
      }),
    async (req, res, next) => {
      try {
        const ticket = opts.uploadTickets?.resolve(req.params.ticket) ?? null;
        const kind = req.params.kind;
        if (!ticket || (kind !== "image" && kind !== "file")) {
          res.status(404).json({
            error: "unknown or expired upload link — call get_upload_url for a new one",
          });
          return;
        }
        const body: unknown = req.body;
        if (!Buffer.isBuffer(body) || body.length === 0) {
          res.status(400).json({
            error: "empty body — send the file as the raw body: curl --data-binary @<file> '<url>'",
          });
          return;
        }
        const ctx = { source: "mcp" as const, tool_name: "get_upload_url", user_id: ticket.user_id };
        if (kind === "image") {
          if (body.length > IMAGE_MAX_BYTES) {
            res.status(413).json({ error: `image too large (max ${IMAGE_MAX_BYTES / 1024 / 1024}MB)` });
            return;
          }
          const mime =
            sniffImageMime(body) ??
            (/<svg[\s>]/i.test(body.subarray(0, 2048).toString("utf8")) ? "image/svg+xml" : null);
          if (!mime) {
            res.status(415).json({
              error: "not a PNG, JPEG, GIF, WebP or SVG image — upload other files to the /file link",
            });
            return;
          }
          const alt = optional(req.query.alt) ?? null;
          const result = await withCallContext(ctx, () =>
            opts.handlers.store_image(body, mime, alt, { name: optional(req.query.name), place: ticket.place }),
          );
          res.status(201).json(result);
          return;
        }
        const name = optional(req.query.name);
        if (!name) {
          res.status(400).json({ error: "name is required: ?name=<original filename>" });
          return;
        }
        // curl labels --data-binary as form data; that says nothing about the file.
        const declared = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        const mime =
          declared && declared !== "application/x-www-form-urlencoded" && declared !== "application/octet-stream"
            ? declared
            : null;
        const result = await withCallContext(ctx, () =>
          opts.handlers.store_file(body, name, {
            mime,
            description: optional(req.query.description) ?? null,
            place: ticket.place,
          }),
        );
        res.status(201).json(result);
      } catch (e) {
        next(e);
      }
    },
  );

  // ─── Server-Sent Events ───
  // One persistent text/event-stream per client; the server fans out
  // store mutations from src/lib/events.ts so every open tab can
  // invalidate the right RTK Query tags in real time. Lightweight —
  // 25s keep-alive ping, JSON-encoded payload. Gated like the rest of /api:
  // requireAuth above does not exempt this path, so when web auth is on an
  // anonymous client gets 401. It is not filtered per user, but payloads
  // carry ids and a tool name, never content.
  app.get("/api/events", (req, res) => {
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write(`: connected\n\n`);
    // Catch this tab up on the tool badge. Without the replay, a tab
    // opened moments after a tool call would show nothing while every
    // tab already open shows the name.
    const recentTool = getRecentToolCall();
    if (recentTool) {
      res.write(
        `data: ${JSON.stringify({ type: "tool-called", ...recentTool })}\n\n`,
      );
    }
    const ping = setInterval(() => {
      try {
        res.write(`: ping\n\n`);
      } catch {
        /* socket closed */
      }
    }, 25000);
    const off = onEvent((e) => {
      try {
        res.write(`data: ${JSON.stringify(e)}\n\n`);
      } catch {
        /* socket closed */
      }
    });
    req.on("close", () => {
      clearInterval(ping);
      off();
    });
  });

  // ─── Knowledge API ───
  // Lightweight index of every page (id, kid, position, title) for
  // client-side filter / quick navigation. No content reads, single query.
  app.get("/api/page-titles", (_req, res, next) => {
    try {
      res.json(opts.pages.listAllTitles());
    } catch (e) {
      next(e);
    }
  });

  /** Tag each row with whether a public share link is currently enabled, so
   *  the sidebar can flag shared documents. Web-only: the MCP
   *  `list_knowledge` shape is left alone. One query for the whole page of
   *  results rather than one per row. */
  function withSharedFlag<T extends { id: number }>(items: T[]): (T & {
    shared: boolean;
  })[] {
    const sharedIds = opts.knowledge.listSharedIds();
    return items.map((k) => ({ ...k, shared: sharedIds.has(k.id) }));
  }

  app.get("/api/knowledge", async (req, res, next) => {
    try {
      if (req.user && aclEnabled && !req.user.is_admin) {
        const visible = new Set(
          opts.permissions.listVisibleProjects(req.user.id, false),
        );
        const all = await opts.handlers.list_knowledge({});
        res.json(
          withSharedFlag(
            all.filter(
              (k: { project: string | null }) =>
                k.project != null && visible.has(k.project),
            ),
          ),
        );
        return;
      }
      const items = await opts.handlers.list_knowledge({
        project: optional(req.query.project),
        session_id: optional(req.query.session_id),
        tag: optional(req.query.tag),
        search: optional(req.query.search),
        limit: optionalInt(req.query.limit),
        offset: optionalInt(req.query.offset),
      });
      res.json(withSharedFlag(items));
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/knowledge", async (req, res, next) => {
    try {
      if (typeof req.body?.project !== "string" || !req.body.project.trim()) {
        res.status(400).json({ error: "project is required" });
        return;
      }
      gateEdit(req, req.body.project.trim());
      const result = await opts.handlers.add_knowledge(req.body);
      res.status(201).json(result);
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/knowledge/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const k = opts.knowledge.get(id);
      if (!k) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      if (req.user && aclEnabled && !req.user.is_admin) {
        assertProjectAccess(req.user, k.project ?? "", "view", opts.permissions, { enabled: aclEnabled });
      }
      const out = await opts.handlers.get_knowledge({ id, include_pages: true });
      res.json({ ...out, shared: opts.knowledge.getShareToken(id) != null });
    } catch (e) {
      if (isNotFound(e)) {
        res.status(404).json({ error: (e as Error).message });
        return;
      }
      next(e);
    }
  });

  app.patch("/api/knowledge/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (
        req.body?.project !== undefined &&
        (typeof req.body.project !== "string" || !req.body.project.trim())
      ) {
        res.status(400).json({ error: "project is required" });
        return;
      }
      const existing = opts.knowledge.get(id);
      if (!existing) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id); // edit on old project
      if (
        typeof req.body?.project === "string" &&
        req.body.project.trim() &&
        req.body.project.trim() !== existing.project
      ) {
        gateEdit(req, req.body.project.trim()); // edit on new project too
      }
      const result = await opts.handlers.edit_knowledge({ id, ...req.body });
      res.json(result);
    } catch (e) {
      if (isNotFound(e)) {
        res.status(404).json({ error: (e as Error).message });
        return;
      }
      next(e);
    }
  });

  app.delete("/api/knowledge/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      const result = await opts.handlers.delete_knowledge({ id });
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  // ─── Public share link management (authenticated, edit-gated) ───
  // A non-null share_token makes a knowledge readable, read-only, without a
  // login via /share/<token>. Enabling/rotating/disabling requires edit
  // access to the knowledge's project — same gate as any other mutation.
  const shareStatus = (id: number) => {
    const token = opts.knowledge.getShareToken(id);
    return {
      shared: !!token,
      share_token: token,
      url: token
        ? `${opts.publicBaseUrl.replace(/\/$/, "")}/share/${token}`
        : null,
      /** True when the link asks for one of `users` before showing anything. */
      protected: opts.knowledge.isShareProtected(id),
      users: opts.shareUsers.list(id),
    };
  };

  app.get("/api/knowledge/:id/share", (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      res.json(shareStatus(id));
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/knowledge/:id/share", (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      opts.knowledge.enableShare(id);
      res.json(shareStatus(id));
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/knowledge/:id/share/rotate", (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      opts.knowledge.rotateShare(id);
      res.json(shareStatus(id));
    } catch (e) {
      next(e);
    }
  });

  app.delete("/api/knowledge/:id/share", (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      opts.knowledge.disableShare(id);
      res.json(shareStatus(id));
    } catch (e) {
      next(e);
    }
  });

  // ─── Share password gate management (authenticated, edit-gated) ───
  // Optional second layer on top of the token: when `protected` is on, the
  // link first asks for one of the knowledge's share users. Those users are
  // unrelated to portal accounts — see `share_users` in schema.sql.
  app.put("/api/knowledge/:id/share/protected", (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      const on = (req.body ?? {}).protected;
      if (typeof on !== "boolean") {
        res.status(400).json({ error: "protected must be a boolean" });
        return;
      }
      opts.knowledge.setShareProtected(id, on);
      res.json(shareStatus(id));
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/knowledge/:id/share/users", (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      const body = (req.body ?? {}) as {
        username?: unknown;
        password?: unknown;
        expires_in_days?: unknown;
      };
      if (typeof body.username !== "string" || typeof body.password !== "string") {
        res.status(400).json({ error: "username and password are required" });
        return;
      }
      const days = body.expires_in_days;
      if (days != null && typeof days !== "number") {
        res.status(400).json({ error: "expires_in_days must be a number or null" });
        return;
      }
      try {
        opts.shareUsers.add({
          knowledge_id: id,
          username: body.username,
          password: body.password,
          expires_in_days: days ?? null,
        });
      } catch (e) {
        res.status(400).json({ error: (e as Error).message });
        return;
      }
      res.json(shareStatus(id));
    } catch (e) {
      next(e);
    }
  });

  app.delete("/api/knowledge/:id/share/users/:uid", (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      const uid = parseId(req.params.uid);
      if (!opts.shareUsers.remove(id, uid)) {
        res.status(404).json({ error: `share user #${uid} not found` });
        return;
      }
      res.json(shareStatus(id));
    } catch (e) {
      next(e);
    }
  });

  /**
   * Send HTML that carries page content. Cloudflare's Email Address
   * Obfuscation rewrites every address in a text/html response into a
   * `[email protected]` link plus a decode script; the SPA inserts rendered
   * pages with innerHTML, so that script never runs and the reader sees the
   * placeholder. `no-transform` is the documented opt-out, and it travels
   * with the app instead of depending on a zone setting.
   */
  function sendPageHtml(res: Response, html: string): void {
    res.set("Cache-Control", "no-transform").type("text/html").send(html);
  }

  /**
   * Resolve `req.params.token` to its knowledge AND enforce the password
   * gate. Writes the 404 / 401 itself and returns null when the caller must
   * stop; otherwise hands back the knowledge plus who unlocked it (null on
   * an open link). `kind` picks the error body shape for JSON APIs vs the
   * HTML viewer windows.
   */
  const loginLimiter = new ShareLoginLimiter();
  function openShare(
    req: Request,
    res: Response,
    kind: "json" | "html",
  ): { k: KnowledgeMetadata; viewer: string | null } | null {
    const token = String(req.params.token);
    const k = opts.knowledge.findByShareToken(token);
    if (!k) {
      if (kind === "json") res.status(404).json({ error: "share link not found" });
      else res.status(404).type("text/html").send("<p>not found</p>");
      return null;
    }
    if (!opts.knowledge.isShareProtected(k.id)) return { k, viewer: null };
    const viewer = resolveShareViewer(req, token, k.id, opts.shareUsers);
    if (viewer) return { k, viewer: viewer.username };
    if (kind === "json") {
      res.status(401).json({ error: "login required", protected: true });
    } else {
      const back = `/share/${encodeURIComponent(token)}`;
      res
        .status(401)
        .type("text/html")
        .send(`<p>login required — <a href="${back}">open the document</a> and sign in first</p>`);
    }
    return null;
  }

  // Share-user login. Body: { username, password }. Sets the per-link
  // cookie on success. 400 on an unprotected link (nothing to log into),
  // 401 `invalid` / `expired`, 429 after repeated misses.
  app.post("/api/share/:token/login", (req, res, next) => {
    try {
      const token = String(req.params.token);
      const k = opts.knowledge.findByShareToken(token);
      if (!k) {
        res.status(404).json({ error: "share link not found" });
        return;
      }
      if (!opts.knowledge.isShareProtected(k.id)) {
        res.status(400).json({ error: "this link is not password protected" });
        return;
      }
      const { username, password } = (req.body ?? {}) as {
        username?: unknown;
        password?: unknown;
      };
      if (typeof username !== "string" || typeof password !== "string") {
        res.status(400).json({ error: "username and password are required" });
        return;
      }
      if (loginLimiter.isBlocked(req, token)) {
        res.status(429).json({ error: "too many attempts — try again later" });
        return;
      }
      const result = opts.shareUsers.verify(k.id, username, password);
      if (result === null) {
        loginLimiter.fail(req, token);
        res.status(401).json({ error: "invalid" });
        return;
      }
      if (result === "expired") {
        res.status(401).json({ error: "expired" });
        return;
      }
      loginLimiter.reset(req, token);
      const full = opts.shareUsers.getWithHash(result.id);
      if (!full) {
        res.status(401).json({ error: "invalid" });
        return;
      }
      const { exp } = setShareCookie(res, token, full);
      res.json({
        ok: true,
        username: result.username,
        expires_at: result.expires_at,
        cookie_expires_at: new Date(exp).toISOString(),
      });
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/share/:token/logout", (req, res) => {
    clearShareCookie(res, String(req.params.token));
    res.json({ ok: true });
  });

  // ─── Public share read endpoints (NO auth — scoped by the token itself) ───
  // Reachable without a session because the unguessable token IS the
  // credential. Strictly read-only and strictly scoped to the one knowledge
  // the token resolves to — a page id from any other document 404s.
  app.get("/api/share/:token", (req, res, next) => {
    try {
      const access = openShare(req, res, "json");
      if (!access) return;
      const { k, viewer } = access;
      const pages = opts.pages.list(k.id).map((p) => ({
        id: p.id,
        title: p.title,
        position: p.position,
        line_count: p.line_count,
      }));
      res.json({
        knowledge: {
          id: k.id,
          title: k.title,
          project: k.project,
          updated_at: k.updated_at,
          version: k.version,
        },
        pages,
        protected: opts.knowledge.isShareProtected(k.id),
        viewer,
      });
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/share/:token/pages/:pid/rendered", async (req, res, next) => {
    try {
      const access = openShare(req, res, "html");
      if (!access) return;
      const k = access.k;
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      // Scope guard: the page must belong to the shared knowledge.
      if (!meta || meta.knowledge_id !== k.id) {
        res.status(404).type("text/html").send("<p>not found</p>");
        return;
      }
      const html = await renderMarkdown(
        opts.pages.readLines(pid).content,
        appOpts ? { app: appsForShare(appOpts, k.project ?? null) } : {},
      );
      sendPageHtml(res, html);
    } catch (e) {
      next(e);
    }
  });

  // Reorder pages within a knowledge. Body: { order: number[] } — full
  // permutation of every existing page id. Used by the Sidebar's drag-drop UI.
  app.post("/api/knowledge/:id/reorder", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      const order = Array.isArray(req.body?.order) ? req.body.order : null;
      if (
        !order ||
        order.length === 0 ||
        !order.every((n: unknown) => Number.isInteger(n) && (n as number) > 0)
      ) {
        res
          .status(400)
          .json({ error: "order must be a non-empty array of positive page ids" });
        return;
      }
      const result = await opts.handlers.reorder_pages({
        knowledge_id: id,
        order,
      });
      res.json(result);
    } catch (e) {
      if (isNotFound(e)) {
        res.status(404).json({ error: (e as Error).message });
        return;
      }
      next(e);
    }
  });

  // Add a new (empty) page to a knowledge — powers the sidebar "+"
  // add-page button. `content` defaults to empty so the user lands on a
  // blank page ready to edit.
  app.post("/api/knowledge/:id/pages", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!opts.knowledge.get(id)) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      gateEdit(req, id);
      if (typeof req.body?.title !== "string" || !req.body.title.trim()) {
        res.status(400).json({ error: "title is required" });
        return;
      }
      const result = await opts.handlers.add_page({
        content: "",
        ...req.body,
        knowledge_id: id,
      });
      res.status(201).json(result);
    } catch (e) {
      if (isNotFound(e)) {
        res.status(404).json({ error: (e as Error).message });
        return;
      }
      next(e);
    }
  });

  // ─── Projects: registry + derived names ───
  app.get("/api/projects", (req, res, next) => {
    try {
      const summaries = opts.tasks?.taskSummaries();
      const milestoneCounts = opts.tasks?.milestones.counts();
      const noteCounts = opts.notes?.activeCounts();
      const fileCounts = opts.projectFiles?.counts();
      const all = opts.knowledge.listProjects().map((p) => {
        const summary = p.id != null ? summaries?.get(p.id) : undefined;
        return {
          ...p,
          icon_svg: (p.icon && findProjectIcon(p.icon)?.svg) || null,
          open_tasks: summary?.open_tasks ?? 0,
          done_tasks: summary?.done_tasks ?? 0,
          earliest_due: summary?.earliest_due ?? null,
          earliest_start: summary?.earliest_start ?? null,
          milestone_count: p.id != null ? (milestoneCounts?.get(p.id) ?? 0) : 0,
          note_count: p.id != null ? (noteCounts?.get(p.id) ?? 0) : 0,
          file_count: p.id != null ? (fileCounts?.get(p.id) ?? 0) : 0,
        };
      });
      if (!req.user || !aclEnabled || req.user.is_admin) {
        res.json({ projects: all });
        return;
      }
      const visible = new Set(
        opts.permissions.listVisibleProjects(req.user.id, false),
      );
      res.json({
        projects: all.filter((p: { name: string }) => visible.has(p.name)),
      });
    } catch (e) {
      next(e);
    }
  });
  app.post("/api/projects", (req, res, next) => {
    try {
      gateAdmin(req);
      const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
      if (!name) {
        res.status(400).json({ error: "name is required" });
        return;
      }
      if (name.length > 100) {
        res.status(400).json({ error: "name must be ≤ 100 chars" });
        return;
      }
      const row = opts.knowledge.registerProject(name);
      res.status(201).json(row);
    } catch (e) {
      next(e);
    }
  });
  // The icon is how a project looks, not who may see it, so editing the project is
  // enough; adding, renaming and deleting one stay with admins.
  app.put("/api/projects/:name/icon", (req, res, next) => {
    try {
      gateEdit(req, req.params.name);
      const icon: unknown = req.body?.icon;
      if (icon !== null && typeof icon !== "string") {
        res.status(400).json({ error: "icon must be a name, or null for none" });
        return;
      }
      res.json(opts.knowledge.setProjectIcon(req.params.name, icon));
    } catch (e) {
      next(e);
    }
  });
  app.get("/api/project-icons", (req, res) => {
    res.json({ icons: searchProjectIcons(optional(req.query.q) ?? "", ICON_SEARCH_LIMIT) });
  });
  app.delete("/api/projects/:name", (req, res, next) => {
    try {
      gateAdmin(req);
      const result = opts.knowledge.unregisterProject(req.params.name);
      res.json(result);
    } catch (e) {
      if (
        e instanceof ProjectHasTasksError ||
        e instanceof ProjectHasNotesError ||
        e instanceof ProjectHasMilestonesError ||
        e instanceof ProjectHasFilesError
      ) {
        res.status(409).json({ error: e.message });
        return;
      }
      next(e);
    }
  });
  // Month calendar of one project: pages created / edited per local day.
  // `from` / `to` are inclusive local dates; `tz` is an IANA zone name
  // (the browser's), so a day boundary means the viewer's midnight.
  app.get("/api/projects/:id/calendar", (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const project = opts.knowledge.listProjects().find((p) => p.id === id);
      if (!project) {
        res.status(404).json({ error: `project ${id} not found` });
        return;
      }
      if (req.user && aclEnabled && !req.user.is_admin) {
        assertProjectAccess(req.user, project.name, "view", opts.permissions, {
          enabled: aclEnabled,
        });
      }
      const from = optional(req.query.from);
      const to = optional(req.query.to);
      if (!from || !to) {
        res.status(400).json({ error: "from and to are required" });
        return;
      }
      const tz = optional(req.query.tz) ?? "UTC";
      const days = opts.activityLog.calendar({
        project: project.name,
        from,
        to,
        tz,
      });
      res.json({
        project: { id, name: project.name },
        from,
        to,
        tz,
        days,
      });
    } catch (e) {
      next(e);
    }
  });
  // Rename a project (keeps its id). Re-points all knowledge + permissions.
  app.patch("/api/projects/:name", (req, res, next) => {
    try {
      gateAdmin(req);
      const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
      if (!name) {
        res.status(400).json({ error: "name is required" });
        return;
      }
      const result = opts.knowledge.renameProject(req.params.name, name);
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  // Concatenated `text/plain` of every page in this knowledge, in
  // sidebar order. Pages are separated by `\n\n---\n\n` and each is
  // prefixed with `## <page title>\n\n` so a copied knowledge round-trips
  // as readable markdown. Same view-level ACL as `/outline`.
  //
  // No hard cap right now — knowledges are usually a few dozen pages of
  // markdown so the payload stays in the low-MB range. If a huge
  // knowledge starts hurting clients we can stream this instead.
  app.get("/api/knowledge/:id/content", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const k = opts.knowledge.get(id);
      if (!k) {
        res.status(404).type("text/plain").send("not found");
        return;
      }
      if (req.user && aclEnabled && !req.user.is_admin) {
        assertProjectAccess(req.user, k.project ?? "", "view", opts.permissions, { enabled: aclEnabled });
      }
      const pages = opts.pages.list(id);
      const parts = pages.map((p) => {
        const body = opts.pages.readLines(p.id).content;
        return `## ${p.title}\n\n${body}`;
      });
      res.type("text/plain").send(parts.join("\n\n---\n\n"));
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/knowledge/:id/outline", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const k = opts.knowledge.get(id);
      if (!k) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      if (req.user && aclEnabled && !req.user.is_admin) {
        assertProjectAccess(req.user, k.project ?? "", "view", opts.permissions, { enabled: aclEnabled });
      }
      const out = await opts.handlers.get_outline({ knowledge_id: id });
      res.json(out);
    } catch (e) {
      if (isNotFound(e)) {
        res.status(404).json({ error: (e as Error).message });
        return;
      }
      next(e);
    }
  });

  // Activity log — chronological audit trail of every mutating action
  // (add / edit / delete / toggle / caption / upload / reorder / resize).
  // Snapshots titles + captions at the time of the action so entries
  // stay readable even after the target is renamed or deleted. Used
  // by the "View activity log" dialog in the topbar.
  app.get("/api/activity", (req, res, next) => {
    try {
      const limit = optionalInt(req.query.limit);
      const offset = optionalInt(req.query.offset);
      const kidRaw = optional(req.query.knowledge_id);
      const knowledge_id = kidRaw ? Number(kidRaw) : undefined;
      const visibleProjects =
        !req.user || !aclEnabled || req.user.is_admin
          ? null
          : opts.permissions.listVisibleProjects(req.user.id, false);
      const r = opts.activityLog.list({
        limit,
        offset,
        knowledge_id,
        visibleProjects,
      });
      res.json(r);
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/knowledge/:id/prompts", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const meta = opts.knowledge.get(id);
      if (!meta) {
        res.status(404).json({ error: `knowledge #${id} not found` });
        return;
      }
      const limit = optionalInt(req.query.limit);
      const offset = optionalInt(req.query.offset);
      const entries = opts.promptLog.listForKnowledge(id, { limit, offset });
      res.json({ knowledge_id: id, total: entries.length, entries });
    } catch (e) {
      next(e);
    }
  });

  // ─── Pages API ───
  app.get("/api/pages/:pid", async (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).json({ error: "page not found" });
        return;
      }
      if (req.user && aclEnabled && !req.user.is_admin) {
        const k = opts.knowledge.get(meta.knowledge_id);
        assertProjectAccess(req.user, k?.project ?? "", "view", opts.permissions, { enabled: aclEnabled });
      }
      const r = opts.pages.readLines(pid);
      res.json({
        id: pid,
        knowledge_id: meta.knowledge_id,
        title: meta.title,
        summary: meta.summary,
        keywords: meta.keywords,
        version: meta.version,
        created_at: meta.created_at,
        updated_at: meta.updated_at,
        total_lines: r.total_lines,
        content: r.content,
        archived: meta.archived,
      });
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/pages/:pid/rendered", async (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).type("text/html").send("<p>not found</p>");
        return;
      }
      if (req.user && aclEnabled && !req.user.is_admin) {
        const k = opts.knowledge.get(meta.knowledge_id);
        assertProjectAccess(req.user, k?.project ?? "", "view", opts.permissions, { enabled: aclEnabled });
      }
      // Optional ?version=N — render that historical revision instead.
      const versionParam = optionalInt(req.query.version);
      let content: string;
      if (versionParam !== undefined && versionParam !== meta.version) {
        const rev = opts.pages.getRevision(pid, versionParam);
        if (!rev) {
          res.status(404).type("text/html").send("<p>revision not found</p>");
          return;
        }
        content = rev.content;
      } else {
        content = opts.pages.readLines(pid).content;
      }
      const html = await renderMarkdown(content, forReader(req));
      sendPageHtml(res, html);
    } catch (e) {
      next(e);
    }
  });

  // List the revision history of a page (no content payload).
  app.get("/api/pages/:pid/revisions", (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).json({ error: "page not found" });
        return;
      }
      if (req.user && aclEnabled && !req.user.is_admin) {
        const k = opts.knowledge.get(meta.knowledge_id);
        assertProjectAccess(req.user, k?.project ?? "", "view", opts.permissions, { enabled: aclEnabled });
      }
      res.json({
        page_id: pid,
        current_version: meta.version,
        revisions: opts.pages.listRevisions(pid),
      });
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/pages/:pid/raw", async (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).type("text/plain").send("not found");
        return;
      }
      if (req.user && aclEnabled && !req.user.is_admin) {
        const k = opts.knowledge.get(meta.knowledge_id);
        assertProjectAccess(req.user, k?.project ?? "", "view", opts.permissions, { enabled: aclEnabled });
      }
      const versionParam = optionalInt(req.query.version);
      if (versionParam !== undefined && versionParam !== meta.version) {
        const rev = opts.pages.getRevision(pid, versionParam);
        if (!rev) {
          res.status(404).type("text/plain").send("revision not found");
          return;
        }
        res.type("text/plain").send(rev.content);
        return;
      }
      res.type("text/plain").send(opts.pages.readLines(pid).content);
    } catch (e) {
      next(e);
    }
  });

  // Return the raw inner content of a block (`{@N}`) as `text/plain`.
  // For fenced blocks this is the fence body without the ``` markers;
  // for markdown tables it's the full source (header + separator +
  // rows) so a "Copy content" UI in the client can paste a usable
  // chunk back. ACL: viewer-level on the owning project, same as the
  // page raw endpoint.
  app.get("/api/blocks/:id/content", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const block = opts.pages.getBlock(id);
      if (!block) {
        res.status(404).type("text/plain").send("not found");
        return;
      }
      if (req.user && aclEnabled && !req.user.is_admin) {
        const k = opts.knowledge.get(block.knowledge_id);
        assertProjectAccess(
          req.user,
          k?.project ?? "",
          "view",
          opts.permissions,
          { enabled: aclEnabled },
        );
      }
      // For tables, `inner` strips the header — return `source` so the
      // copied markdown is self-contained. For every fenced kind,
      // `inner` is exactly the body between ``` markers, which is what
      // a "Copy content" action wants.
      const content = block.kind === "table" ? block.source : block.inner;
      res.type("text/plain").send(content);
    } catch (e) {
      next(e);
    }
  });

  // Delete a `{@N}` block by removing its source lines from the owning
  // page. Resolves block → (page_id, line_start, line_end) via getBlock,
  // then calls `editLines` with `new_text: ""` so the rest of the page
  // shifts up. Returns the new page version.
  //
  // ACL: edit-level on the block's knowledge project — same as a manual
  // page edit. Reuses the same gate used by PATCH /api/pages/:pid.
  app.delete("/api/blocks/:id", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const block = opts.pages.getBlock(id);
      if (!block) {
        res.status(404).json({ error: `block @${id} not found` });
        return;
      }
      gateEdit(req, block.knowledge_id);
      const r = opts.pages.editLines(
        block.page_id,
        block.line_start,
        block.line_end,
        "",
      );
      res.json({
        block_id: id,
        page_id: block.page_id,
        version: r.version,
        new_line_count: r.new_line_count,
        deleted: true,
      });
    } catch (e) {
      next(e);
    }
  });

  // Persist a diagram's dragged display height onto its `{@N}` annotation.
  // Body: { height: number | null } — null restores the natural size.
  // ACL: edit-level, same as any other change to the page source.
  app.post("/api/blocks/:id/height", async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const block = opts.pages.getBlock(id);
      if (!block) {
        res.status(404).json({ error: `block @${id} not found` });
        return;
      }
      gateEdit(req, block.knowledge_id);
      const raw = (req.body ?? {}).height;
      if (raw !== null && (typeof raw !== "number" || !Number.isFinite(raw))) {
        res.status(400).json({ error: "height must be a number or null" });
        return;
      }
      // Clamp rather than reject: the value comes from a mouse drag, so an
      // out-of-range number means the pointer went somewhere odd, not that
      // the caller is wrong.
      const height =
        raw === null ? null : Math.max(80, Math.min(1600, Math.round(raw)));
      const r = opts.pages.setBlockHeight(id, height);
      const meta = opts.pages.getMetadata(block.page_id);
      opts.activityLog.record({
        action: "resize",
        target: "block",
        knowledge_id: block.knowledge_id,
        knowledge_title: opts.knowledge.get(block.knowledge_id)?.title ?? null,
        page_id: block.page_id,
        page_title: meta?.title ?? null,
        block_id: id,
      });
      res.json(r);
    } catch (e) {
      next(e);
    }
  });

  app.patch("/api/pages/:pid", async (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).json({ error: "page not found" });
        return;
      }
      gateEdit(req, meta.knowledge_id);
      const r = await opts.handlers.edit_page({ page_id: pid, ...req.body });
      res.json(r);
    } catch (e) {
      if (isNotFound(e)) {
        res.status(404).json({ error: (e as Error).message });
        return;
      }
      next(e);
    }
  });

  app.delete("/api/pages/:pid", async (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).json({ error: "page not found" });
        return;
      }
      gateEdit(req, meta.knowledge_id);
      const r = await opts.handlers.delete_page({ page_id: pid });
      res.json(r);
    } catch (e) {
      next(e);
    }
  });

  // Soft-archive / restore a page (keeps content). `{ archived: boolean }`.
  app.patch("/api/pages/:pid/archive", (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).json({ error: "page not found" });
        return;
      }
      gateEdit(req, meta.knowledge_id);
      const archived = req.body?.archived !== false; // default true
      const r = opts.pages.setArchived(pid, archived);
      res.json(r);
    } catch (e) {
      next(e);
    }
  });

  // Move a page into a DIFFERENT knowledge — powers sidebar drag-and-drop of
  // a page onto another topic. `position` optional (defaults to the end).
  app.post("/api/pages/:pid/move", async (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).json({ error: "page not found" });
        return;
      }
      const targetKid = Number(req.body?.knowledge_id);
      if (!Number.isInteger(targetKid) || targetKid < 1) {
        res
          .status(400)
          .json({ error: "knowledge_id (positive integer) is required" });
        return;
      }
      if (targetKid === meta.knowledge_id) {
        res
          .status(400)
          .json({ error: "page is already in that knowledge" });
        return;
      }
      if (!opts.knowledge.get(targetKid)) {
        res.status(404).json({ error: `knowledge #${targetKid} not found` });
        return;
      }
      // Gate edit access on both the source and the destination project.
      gateEdit(req, meta.knowledge_id);
      gateEdit(req, targetKid);
      const position =
        req.body?.position == null ? undefined : Number(req.body.position);
      const result = await opts.handlers.move_page_to_knowledge({
        page_id: pid,
        knowledge_id: targetKid,
        position,
      });
      res.json(result);
    } catch (e) {
      if (isNotFound(e)) {
        res.status(404).json({ error: (e as Error).message });
        return;
      }
      next(e);
    }
  });

  // Prune historical revisions, keep only the current/live version snapshot.
  app.delete("/api/pages/:pid/revisions", (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).json({ error: "page not found" });
        return;
      }
      gateEdit(req, meta.knowledge_id);
      res.json(opts.pages.pruneRevisions(pid));
    } catch (e) {
      next(e);
    }
  });

  // Flip the Nth GFM task checkbox (- [ ] / - [x]) in a page's source.
  // Index is 0-based, page-wide, in document order, skipping any task
  // syntax inside fenced code blocks.
  app.post("/api/pages/:pid/tasks/:index/toggle", (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const idx = Number(req.params.index);
      if (!Number.isInteger(idx) || idx < 0) {
        res.status(400).json({ error: "invalid task index" });
        return;
      }
      const meta = opts.pages.getMetadata(pid);
      if (!meta) {
        res.status(404).json({ error: "page not found" });
        return;
      }
      gateEdit(req, meta.knowledge_id);
      const result = opts.pages.toggleTaskAtIndex(pid, idx);
      if (meta) {
        opts.activityLog.record({
          action: "toggle",
          target: "task",
          knowledge_id: meta.knowledge_id,
          knowledge_title: opts.knowledge.get(meta.knowledge_id)?.title ?? null,
          page_id: pid,
          page_title: meta.title,
        });
      }
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  // Decrypt a ```secret envelope for a browser that has no WebCrypto —
  // `crypto.subtle` only exists in secure contexts, and the portal is often
  // reached over plain http on a LAN/VPN address. The normal path decrypts in
  // the browser and never sends the key; this one is the fallback the client
  // takes only when `crypto.subtle` is missing. Nothing is stored or logged.
  app.post("/api/secrets/reveal", async (req, res) => {
    const body = req.body as { envelope?: unknown; key?: unknown };
    if (typeof body.key !== "string" || !body.key) {
      res.status(400).json({ error: "key is required" });
      return;
    }
    try {
      const env = parseSecretEnvelope(JSON.stringify(body.envelope ?? null));
      res.json({ text: await unsealSecret(env, body.key) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // Resize an image via the client-side drag handles. Two flavours:
  //
  //   • Inline markdown img — pass `{ src, occurrence, width?, height? }`.
  //     Persists to the title slot (`![alt](src "WxH")`), keeping `alt`
  //     available for screen-reader / FTS text.
  //   • <img> inside an `html-embed` fence — pass `{ block_id, index,
  //     width?, height? }`. Persists to the `<img>` tag's inline
  //     `style` attribute (`max-width:Npx;max-height:Mpx`), leaving
  //     other style properties intact.
  //
  // Pass `null`/undefined for either dimension to remove that constraint;
  // pass both empty to clear sizing entirely.
  app.post("/api/pages/:pid/image-size", (req, res, next) => {
    try {
      const pid = parseId(req.params.pid);
      const metaForGate = opts.pages.getMetadata(pid);
      if (!metaForGate) {
        res.status(404).json({ error: "page not found" });
        return;
      }
      gateEdit(req, metaForGate.knowledge_id);
      const body = req.body as {
        src?: unknown;
        occurrence?: unknown;
        block_id?: unknown;
        index?: unknown;
        width?: unknown;
        height?: unknown;
      };
      const toDim = (v: unknown): number | undefined => {
        if (v == null) return undefined;
        if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
        if (v <= 0) return undefined;
        return Math.round(v);
      };
      const dims = { width: toDim(body.width), height: toDim(body.height) };

      // html-embed path takes precedence when block_id is present
      if (body.block_id != null) {
        const blockId =
          typeof body.block_id === "number" ? body.block_id : Number(body.block_id);
        if (!Number.isInteger(blockId) || blockId <= 0) {
          res.status(400).json({ error: "invalid block_id" });
          return;
        }
        const imgIndex = typeof body.index === "number" ? body.index : 0;
        if (!Number.isInteger(imgIndex) || imgIndex < 0) {
          res.status(400).json({ error: "invalid index" });
          return;
        }
        const result = opts.pages.setHtmlEmbedImageSize(
          pid,
          blockId,
          imgIndex,
          dims,
        );
        logImageResize(pid, blockId);
        res.json(result);
        return;
      }

      const src = typeof body.src === "string" ? body.src : "";
      if (!src) {
        res.status(400).json({ error: "src or block_id is required" });
        return;
      }
      const occRaw = body.occurrence;
      const occurrence = typeof occRaw === "number" ? occRaw : 0;
      if (!Number.isInteger(occurrence) || occurrence < 0) {
        res.status(400).json({ error: "invalid occurrence" });
        return;
      }
      const result = opts.pages.setInlineImageSize(pid, src, occurrence, dims);
      logImageResize(pid, null);
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  // Helper for the resize route — keeps the activity-log call out of
  // both branches without duplicating the metadata lookup.
  function logImageResize(pid: number, blockId: number | null): void {
    const meta = opts.pages.getMetadata(pid);
    if (!meta) return;
    opts.activityLog.record({
      action: "resize",
      target: "image",
      knowledge_id: meta.knowledge_id,
      knowledge_title: opts.knowledge.get(meta.knowledge_id)?.title ?? null,
      page_id: pid,
      page_title: meta.title,
      block_id: blockId,
    });
  }

  // ─── Search ───
  app.get("/api/search", async (req, res, next) => {
    try {
      const q = optional(req.query.q);
      if (!q) {
        res.json({ hits: [], total: 0, tasks: [], tasks_total: 0, notes: [], notes_total: 0 });
        return;
      }
      const r = await opts.handlers.search({
        query: q,
        project: optional(req.query.project),
        projects: parseProjects(req.query.projects),
        knowledge_id: optionalInt(req.query.knowledge_id),
        limit: optionalInt(req.query.limit),
        include_archived: req.query.include_archived === "1",
      });
      res.json(r);
    } catch (e) {
      next(e);
    }
  });

  // ─── Standalone mermaid viewer (opens in a new tab from rendered pages) ───
  /** Render the standalone mermaid viewer for one fence of one page.
   *  `scopeKnowledgeId`, when given, restricts the page to that knowledge —
   *  the share-token routes pass it so a public link cannot be edited into a
   *  peek at diagrams on pages that were never shared. */
  function sendMermaidViewer(
    req: Request,
    res: Response,
    scopeKnowledgeId?: number,
  ): void {
      const pid = parseId(req.params.pid);
      const idx = Number(req.params.idx);
      if (!Number.isInteger(idx) || idx < 0) {
        res.status(400).type("text/plain").send("invalid index");
        return;
      }
      const meta = opts.pages.getMetadata(pid);
      if (!meta || (scopeKnowledgeId != null && meta.knowledge_id !== scopeKnowledgeId)) {
        res.status(404).type("text/html").send("<p>page not found</p>");
        return;
      }
      const content = opts.pages.readLines(pid).content;
      const fences = extractMermaidFences(content);
      if (idx >= fences.length) {
        res
          .status(404)
          .type("text/html")
          .send(
            `<p>mermaid #${idx + 1} not found in page #${pid} (only ${fences.length} mermaid block${fences.length === 1 ? "" : "s"})</p>`,
          );
        return;
      }
      const knowledge = opts.knowledge.get(meta.knowledge_id);
      sendPageHtml(
        res,
        mermaidViewerHtml({
          pageTitle: meta.title,
          knowledgeTitle: knowledge?.title ?? `&${meta.knowledge_id}`,
          source: fences[idx],
        }),
      );
  }

  app.get("/mermaid/:pid/:idx", (req, res, next) => {
    try {
      sendMermaidViewer(req, res);
    } catch (e) {
      next(e);
    }
  });

  // ─── Standalone chart viewer ───
  /** Chart counterpart of `sendMermaidViewer` — same scoping contract. */
  function sendChartViewer(
    req: Request,
    res: Response,
    scopeKnowledgeId?: number,
  ): void {
      const pid = parseId(req.params.pid);
      const idx = Number(req.params.idx);
      if (!Number.isInteger(idx) || idx < 0) {
        res.status(400).type("text/plain").send("invalid index");
        return;
      }
      const meta = opts.pages.getMetadata(pid);
      if (!meta || (scopeKnowledgeId != null && meta.knowledge_id !== scopeKnowledgeId)) {
        res.status(404).type("text/html").send("<p>page not found</p>");
        return;
      }
      const content = opts.pages.readLines(pid).content;
      const charts = extractChartConfigs(content);
      if (idx >= charts.length) {
        res
          .status(404)
          .type("text/html")
          .send(
            `<p>chart #${idx + 1} not found in page #${pid} (only ${charts.length} chart${charts.length === 1 ? "" : "s"})</p>`,
          );
        return;
      }
      const knowledge = opts.knowledge.get(meta.knowledge_id);
      const c = charts[idx];
      sendPageHtml(
        res,
        chartViewerHtml({
          pageTitle: meta.title,
          knowledgeTitle: knowledge?.title ?? `&${meta.knowledge_id}`,
          config: c.config,
          chartTitle: c.title,
        }),
      );
  }

  app.get("/chart/:pid/:idx", (req, res, next) => {
    try {
      sendChartViewer(req, res);
    } catch (e) {
      next(e);
    }
  });

  // ─── Share-scoped viewers ───
  // Same fullscreen mermaid / chart windows the signed-in app opens, reachable
  // by a public share visitor. They live under /share/ so requireAuth already
  // lets them through, and each resolves the token first so the page must
  // belong to the knowledge that token shares.
  app.get("/share/:token/mermaid/:pid/:idx", (req, res, next) => {
    try {
      const access = openShare(req, res, "html");
      if (!access) return;
      const k = access.k;
      sendMermaidViewer(req, res, k.id);
    } catch (e) {
      next(e);
    }
  });

  app.get("/share/:token/chart/:pid/:idx", (req, res, next) => {
    try {
      const access = openShare(req, res, "html");
      if (!access) return;
      const k = access.k;
      sendChartViewer(req, res, k.id);
    } catch (e) {
      next(e);
    }
  });

  // ─── MCP transport mount (Bearer token → per-user identification) ───
  // Two token sources, checked in order:
  //   1. The user's personal mcp_token (recommended) — resolves to that
  //      user. Every activity-log row written during the call gets
  //      stamped with their user_id + display_name.
  //   2. The legacy `WIKIKAI_TOKEN` env var (when set) — falls back to
  //      tagging with `mcpDefaultUserId` (usually the bootstrap admin).
  // Anonymous calls are rejected when EITHER token source is present.
  if (opts.mcpHandler) {
    const legacyToken = opts.mcpToken;
    app.all("/mcp", (req, res, next) => {
      const header = req.header("authorization") ?? "";
      const m = /^Bearer\s+(.+)$/i.exec(header.trim());
      const presented = m?.[1].trim() ?? null;

      let userId: number | null = null;
      if (presented) {
        const user = opts.users.getByMcpToken(presented);
        if (user) {
          userId = user.id;
        } else if (legacyToken && presented === legacyToken) {
          userId = opts.mcpDefaultUserId ?? null;
        } else {
          res.status(401).json({ error: "unauthorized" });
          return;
        }
      } else if (legacyToken) {
        // Env requires a token but none was presented
        res.status(401).json({ error: "unauthorized" });
        return;
      }

      // Tag the call context with the acting user — the Proxy in
      // createMcpServer will read this when wrapping each tool call.
      withCallContext({ source: "web", user_id: userId }, () => {
        opts.mcpHandler!(req, res, next);
      });
    });
  }

  // ─── Static client (production) ───
  // In dev, Vite dev server runs on :5173 and proxies /api + /mcp here, so
  // we don't need to serve any HTML. In prod, `npm run build` populates
  // client/dist/ and Express serves it (with SPA fallback for hash routes).
  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir, { index: false, maxAge: "1h" }));
    // A missing /assets/ file must stay a 404: answering index.html (200,
    // text/html) for an old build's chunk hides the real error from the
    // client's stale-build reload.
    app.get(/^(?!\/api|\/mcp|\/assets\/).*/, (_req, res, next) => {
      const indexHtml = path.join(clientDistDir, "index.html");
      if (!fs.existsSync(indexHtml)) return next();
      res.type("text/html").sendFile(indexHtml);
    });
  } else {
    // Friendly hint when no build exists
    app.get("/", (_req, res) => {
      res
        .status(200)
        .type("text/html")
        .send(
          `<!doctype html><meta charset="utf-8"><title>wikikai</title>
          <h1>wikikai backend running</h1>
          <p>No client build found at <code>${clientDistDir}</code>.</p>
          <p>Run <code>npm run dev</code> (Vite at <a href="http://localhost:5173">:5173</a>) or <code>npm run build:client</code> for production.</p>
          <p>API base: <code>/api</code> · MCP: <code>/mcp</code></p>`,
        );
    });
  }

  // ─── Error handlers ───
  // ForbiddenError → 403 JSON response
  app.use(((err, _req, res, next) => {
    if (err instanceof ForbiddenError) {
      res.status(403).json({ error: err.message });
      return;
    }
    next(err);
  }) as ErrorRequestHandler);

  // Generic error handler → 400 JSON response
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  });

  return app;
}

function optional(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function parseProjects(v: unknown): string[] | undefined {
  if (Array.isArray(v)) {
    return v.filter((x): x is string => typeof x === "string" && x.length > 0);
  }
  if (typeof v === "string" && v.length > 0) {
    return v.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return undefined;
}
function optionalInt(v: unknown): number | undefined {
  if (typeof v !== "string") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
function parseId(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error("invalid id");
  return n;
}
function isNotFound(e: unknown): boolean {
  return e instanceof Error && /not found/i.test(e.message);
}
