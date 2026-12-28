import express, { type Express, type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import { z } from "zod";
import { assertProjectAccess, type AccessLevel } from "../lib/permissions.js";
import { FILE_MAX_BYTES, extForFileName, sanitizeFileName, type FileStore } from "../store/files.js";
import { IMAGE_MAX_BYTES, sniffImageMime, type ImageStore } from "../store/images.js";
import type { AppStore } from "../store/apps.js";
import type { PermissionStore } from "../store/permissions.js";
import {
  FileConflictError,
  FileNotFoundError,
  type ProjectFileStore,
  type StoredEntry,
} from "../store/projectFiles.js";
import { disposition, sendStored } from "./sendStored.js";

export interface FileRouteOptions {
  projectFiles: ProjectFileStore;
  /** Listed with the files. Their own routes are in appRoutes.ts. */
  apps?: AppStore;
  images: ImageStore;
  files: FileStore;
  permissions: PermissionStore;
  aclEnabled: boolean;
}

// Shapes only. Limits and meaning are enforced by ProjectFileStore.
const FolderId = z.number().int().positive().nullable();
const AddFolderBody = z.object({ name: z.string(), parent_id: FolderId.optional() });
const PatchFolderBody = z.object({ name: z.string().optional(), parent_id: FolderId.optional() });
const PatchFileBody = z.object({ name: z.string().optional(), folder_id: FolderId.optional() });

function parseId(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error("invalid id");
  return n;
}

/** The image type to store an upload as, or null for an attachment. SVG has no
 *  signature, so it goes by its extension: an HTML page can contain `<svg` too. */
function imageMimeOf(bytes: Buffer, name: string): string | null {
  if (bytes.length > IMAGE_MAX_BYTES) return null;
  const sniffed = sniffImageMime(bytes);
  if (sniffed) return sniffed;
  const isSvg = extForFileName(name) === "svg" && /<svg[\s>]/i.test(bytes.subarray(0, 4096).toString("utf8"));
  return isSvg ? "image/svg+xml" : null;
}

export function attachFileRoutes(app: Express, opts: FileRouteOptions): void {
  const { projectFiles, apps, images, files, permissions, aclEnabled } = opts;

  const gate = (req: Request, project: string, need: AccessLevel): void => {
    if (!req.user || !aclEnabled || req.user.is_admin) return;
    assertProjectAccess(req.user, project, need, permissions, { enabled: aclEnabled });
  };

  const canEdit = (req: Request, project: string): boolean => {
    if (!req.user || !aclEnabled || req.user.is_admin) return true;
    return permissions.get(req.user.id, project)?.level === "edit";
  };

  const fail = (e: unknown, res: Response, next: NextFunction): void => {
    if (e instanceof FileConflictError) res.status(409).json({ error: e.message });
    else if (e instanceof FileNotFoundError) res.status(404).json({ error: e.message });
    else next(e);
  };

  /** Check access to the project in the path and return its id. */
  const project = (req: Request, need: AccessLevel): { id: number; name: string } => {
    const id = parseId(req.params.id);
    const found = projectFiles.getProject(id);
    if (!found) throw new FileNotFoundError(`project ${id}`);
    gate(req, found.name, need);
    return found;
  };

  const gateProjectId = (req: Request, projectId: number, need: AccessLevel): string => {
    const name = projectFiles.getProject(projectId)?.name ?? "";
    gate(req, name, need);
    return name;
  };

  const entry = (req: Request, need: AccessLevel): { file: StoredEntry; project: string } => {
    const id = parseId(req.params.id);
    const file = projectFiles.get(id);
    if (!file) throw new FileNotFoundError(`file ${id}`);
    return { file, project: gateProjectId(req, file.project_id, need) };
  };

  const folder = (req: Request): number => {
    const id = parseId(req.params.id);
    gateProjectId(req, projectFiles.folderProject(id), "edit");
    return id;
  };

  app.get("/api/projects/:id/files", (req, res, next) => {
    try {
      const { id, name } = project(req, "view");
      res.json({ can_edit: canEdit(req, name), ...projectFiles.tree(id), apps: apps?.list(id) ?? [] });
    } catch (e) {
      fail(e, res, next);
    }
  });

  // One file per request, as the raw body, so the portal can show progress and
  // one bad file cannot fail the others. Access is checked before the body is read.
  const rawBody = express.raw({ type: () => true, limit: FILE_MAX_BYTES });
  app.post(
    "/api/projects/:id/files",
    (req, res, next) => {
      try {
        project(req, "edit");
      } catch (e) {
        fail(e, res, next);
        return;
      }
      rawBody(req, res, (err?: unknown) => {
        if (!err) return next();
        const tooLarge = (err as { type?: string }).type === "entity.too.large";
        res
          .status(tooLarge ? 413 : 400)
          .json({ error: tooLarge ? `the file is over ${FILE_MAX_BYTES / 1024 / 1024} MB` : "the upload was cut short" });
      });
    },
    (req, res, next) => {
      try {
        const { id } = project(req, "edit");
        const rawName = typeof req.query.name === "string" ? req.query.name.trim() : "";
        if (!rawName) throw new Error("name is required: ?name=<filename>");
        const name = sanitizeFileName(rawName);
        const folderId = req.query.folder ? parseId(String(req.query.folder)) : null;
        const bytes: unknown = req.body;
        if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new Error("the file is empty");
        const mime = imageMimeOf(bytes, name);
        const stored = mime
          ? { kind: "image" as const, hash: images.add(bytes, mime, null, name).hash }
          : { kind: "file" as const, hash: files.add(bytes, name).hash };
        const result = projectFiles.put(id, { ...stored, name, folderId });
        res.status(result.existing ? 200 : 201).json(result);
      } catch (e) {
        fail(e, res, next);
      }
    },
  );

  app.post("/api/projects/:id/folders", (req, res, next) => {
    try {
      const { id } = project(req, "edit");
      const body = AddFolderBody.parse(req.body);
      res.status(201).json(projectFiles.addFolder(id, body.parent_id ?? null, body.name));
    } catch (e) {
      fail(e, res, next);
    }
  });

  app.patch("/api/folders/:id", (req, res, next) => {
    try {
      const id = folder(req);
      res.json(projectFiles.editFolder(id, PatchFolderBody.parse(req.body)));
    } catch (e) {
      fail(e, res, next);
    }
  });

  app.delete("/api/folders/:id", (req, res, next) => {
    try {
      projectFiles.removeFolder(folder(req));
      res.json({ deleted: true });
    } catch (e) {
      fail(e, res, next);
    }
  });

  app.get("/api/files/:id", (req, res, next) => {
    try {
      const { file, project: name } = entry(req, "view");
      // Reading the image fills in a pixel size that was not recorded at upload.
      if (file.kind === "image") images.get(file.hash);
      res.json({ can_edit: canEdit(req, name), file: projectFiles.info(file.id) });
    } catch (e) {
      fail(e, res, next);
    }
  });

  app.patch("/api/files/:id", (req, res, next) => {
    try {
      const { file } = entry(req, "edit");
      res.json(projectFiles.edit(file.id, PatchFileBody.parse(req.body)));
    } catch (e) {
      fail(e, res, next);
    }
  });

  app.delete("/api/files/:id", (req, res, next) => {
    try {
      projectFiles.remove(entry(req, "edit").file.id);
      res.json({ deleted: true });
    } catch (e) {
      fail(e, res, next);
    }
  });

  // Under the project's own name for the file, always as a download: the bytes
  // are an upload and must never open as a page of this site.
  app.get("/api/files/:id/download", (req, res, next) => {
    try {
      const { file } = entry(req, "view");
      const pool = file.kind === "image" ? images : files;
      const meta = pool.get(file.hash);
      const onDisk = meta && pool.filePath(meta.hash, meta.ext);
      if (!onDisk || !fs.existsSync(onDisk)) throw new FileNotFoundError(`the bytes of file ${file.id}`);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", disposition("attachment", file.name));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-cache");
      sendStored(res, onDisk);
    } catch (e) {
      fail(e, res, next);
    }
  });
}
