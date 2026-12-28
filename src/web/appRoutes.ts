import express, { type Express, type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { serveAppFile } from "../lib/appFiles.js";
import { APP_LIB_PATH, BUILD_ID_FILE } from "../lib/appLibs.js";
import { PAGE_SANDBOX } from "../lib/fileView.js";
import { assertProjectAccess, type AccessLevel } from "../lib/permissions.js";
import type { AppEmbed, AppRow, AppStore } from "../store/apps.js";
import type { PermissionStore } from "../store/permissions.js";
import { FileConflictError, FileNotFoundError, type ProjectFileStore } from "../store/projectFiles.js";
import { appFrame, escapeHtml } from "../render/markdown.js";

export interface AppRouteOptions {
  apps: AppStore;
  projectFiles: ProjectFileStore;
  permissions: PermissionStore;
  aclEnabled: boolean;
}

const here = path.dirname(fileURLToPath(import.meta.url));
/** Built by `npm run build:app-lib`. */
const libDir = path.resolve(here, "..", "..", "app-lib");

const PatchAppBody = z.object({
  name: z.string().optional(),
  description: z.string().nullable().optional(),
  folder_id: z.number().int().positive().nullable().optional(),
  restore: z.number().int().positive().optional(),
});

/** `/app/12/<key>/…`, which needs no login: the key is what gives access. */
export function isAppContentPath(p: string): boolean {
  return /^\/app\/\d+\/[\w-]{24}(?:\/|$)/.test(p) || p.startsWith(APP_LIB_PATH);
}

function parseId(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error("invalid id");
  return n;
}

export function attachAppRoutes(app: Express, opts: AppRouteOptions): void {
  const { apps, projectFiles, permissions, aclEnabled } = opts;
  const buildIdFile = path.join(libDir, BUILD_ID_FILE);
  const libBuild = fs.existsSync(buildIdFile) ? fs.readFileSync(buildIdFile, "utf8").trim() : undefined;

  const gate = (req: Request, need: AccessLevel): { row: AppRow; project: string } => {
    const id = parseId(req.params.id);
    const row = apps.get(id);
    if (!row) throw new FileNotFoundError(`app ${id}`);
    const project = projectFiles.getProject(row.project_id)?.name ?? "";
    if (req.user && aclEnabled && !req.user.is_admin) {
      assertProjectAccess(req.user, project, need, permissions, { enabled: aclEnabled });
    }
    return { row, project };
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

  // ─── What an app runs from ───

  // Any origin, because the sandbox an app runs in is an origin of its own, and a
  // module has to be allowed across origins to load.
  app.use(
    APP_LIB_PATH,
    express.static(libDir, {
      index: false,
      setHeaders: (res, file) => {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("X-Content-Type-Options", "nosniff");
        // Chunks are named by content. The others keep their name, so they are asked for again.
        res.setHeader("Cache-Control", file.includes(`${path.sep}chunks${path.sep}`) ? "public, max-age=31536000, immutable" : "public, no-cache");
      },
    }),
    (_req, res) => {
      res.status(404).type("text/plain").send("library not found (built by npm run build:app-lib)");
    },
  );

  /** The files of one version. Its content never changes, but what is added to an
   *  HTML page can, so pages are asked for again. */
  app.get(/^\/app\/(\d+)\/([\w-]{24})(\/.*)?$/, async (req, res, next) => {
    try {
      const [id, key, wanted] = [req.params[0], req.params[1], req.params[2] as string | undefined];
      if (wanted === undefined) {
        // Relative addresses in the page need the slash.
        res.redirect(301, `/app/${id}/${key}/`);
        return;
      }
      const file = apps.open(Number(id), key, wanted.slice(1));
      res.set({
        "Access-Control-Allow-Origin": "*",
        // Never allow-same-origin: an app must not act as the person who opens it.
        "Content-Security-Policy": `sandbox ${PAGE_SANDBOX}`,
        "X-Content-Type-Options": "nosniff",
        // The address is what gives access, so other sites must not see it.
        "Referrer-Policy": "no-referrer",
      });
      if (!file) {
        res.status(404).set("Cache-Control", "no-store").type("text/plain").send("not in this app");
        return;
      }
      const { type, body, failed } = await serveAppFile(file.path, file.content, libBuild);
      // setHeader, because res.set() would add a charset of its own.
      res.setHeader("Content-Type", type);
      // Compiling can work the next time, so a failure is not kept.
      const caching = failed ? "no-store" : type.startsWith("text/html") ? "no-cache" : "max-age=31536000, immutable";
      res.set("Cache-Control", `private, ${caching}, no-transform`);
      res.send(body);
    } catch (e) {
      next(e);
    }
  });

  /** The link people use: the app fills the window, at an address that stays. */
  app.get("/app/:id(\\d+)", (req, res, next) => {
    try {
      const { row } = gate(req, "view");
      const version = req.query.version === undefined ? undefined : parseId(String(req.query.version));
      const src = apps.viewUrl(row.id, version);
      if (!src) throw new FileNotFoundError(`version ${version} of app ${row.id}`);
      res.set("Cache-Control", "no-store, no-transform").type("text/html").send(standalone(row.name, src));
    } catch (e) {
      if (e instanceof FileNotFoundError) res.status(404).type("text/plain").send(e.message);
      else next(e);
    }
  });

  // ─── The portal ───

  app.get("/api/apps/:id", (req, res, next) => {
    try {
      const { row, project } = gate(req, "view");
      res.json({ can_edit: canEdit(req, project), app: apps.info(row.id) });
    } catch (e) {
      fail(e, res, next);
    }
  });

  app.patch("/api/apps/:id", (req, res, next) => {
    try {
      const { row } = gate(req, "edit");
      res.json(apps.edit(row.id, PatchAppBody.parse(req.body)));
    } catch (e) {
      fail(e, res, next);
    }
  });

  app.delete("/api/apps/:id", (req, res, next) => {
    try {
      apps.remove(gate(req, "edit").row.id);
      res.json({ deleted: true });
    } catch (e) {
      fail(e, res, next);
    }
  });
}

function standalone(name: string, src: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(name)}</title>
<link rel="icon" type="image/png" href="/favicon-32.png">
<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100vh;height:100dvh}</style>
</head>
<body>${appFrame({ name, src })}</body>
</html>`;
}

/** Shows the apps of a document to someone who may see each app's project. */
export function appsForReader(opts: AppRouteOptions, req: Request): (id: number) => AppEmbed | null {
  const { apps, projectFiles, permissions, aclEnabled } = opts;
  return (id) => {
    const row = apps.get(id);
    const src = row && apps.viewUrl(id);
    if (!row || !src) return null;
    if (req.user && aclEnabled && !req.user.is_admin) {
      const project = projectFiles.getProject(row.project_id)?.name ?? "";
      if (!permissions.get(req.user.id, project)) return null;
    }
    return { name: row.name, src, href: `/app/${id}` };
  };
}

/** Shows the apps of a publicly shared document: only those of its own project, or
 *  whoever writes the document could publish an app they may not even see. */
export function appsForShare(opts: AppRouteOptions, project: string | null): (id: number) => AppEmbed | null {
  const { apps, projectFiles } = opts;
  return (id) => {
    const row = apps.get(id);
    const src = row && apps.viewUrl(id);
    if (!row || !src || projectFiles.getProject(row.project_id)?.name !== project) return null;
    return { name: row.name, src, href: src };
  };
}
