import crypto from "node:crypto";
import type { ActivityAction, ActivityLogStore } from "./activityLog.js";
import type { Db } from "./db.js";
import { APP_ENTRY, findAppFile, textOf } from "../lib/appFiles.js";
import { getCallContext } from "../lib/callContext.js";
import { emitEvent } from "../lib/events.js";
import { NO_USES, appUses, linkPagesTo, saveAppAssets, tasksShowing, type AppUses } from "./appPlacement.js";
import { FileNotFoundError, assertUnused, type ProjectFileStore } from "./projectFiles.js";

/**
 * Apps: a set of files (HTML, scripts, styles, data) opened as one thing at
 * `/app/<id>`. A change to the files is a new version, and the last few stay.
 *
 * - A file is stored once for as many versions as it stays the same.
 * - Each version has a random key. Its files are served at `/app/<id>/<key>/`,
 *   because the sandboxed page that asks for them sends no login.
 */

export const APP_FILE_MAX_BYTES = 2 * 1024 * 1024;
export const APP_MAX_BYTES = 10 * 1024 * 1024;
export const APP_MAX_FILES = 200;
export const APP_KEPT_VERSIONS = 50;
const NAME_MAX = 200;
const PATH_MAX = 200;

export interface AppRow {
  id: number;
  project_id: number;
  folder_id: number | null;
  name: string;
  description: string | null;
  version: number;
}

/** One line of the Files tab. */
export interface AppSummary extends AppRow {
  file_count: number;
  size_bytes: number;
  added_by: string | null;
  created_at: string;
  updated_at: string;
  used_by: { documents: number[]; pages: number[]; tasks: number[]; elsewhere: number };
}

export interface AppFileEntry {
  path: string;
  size_bytes: number;
}

export interface AppVersion {
  version: number;
  note: string | null;
  by: string | null;
  created_at: string;
}

export interface AppInfo extends AppSummary {
  /** The folder it is in, as `payment/mockups`. */
  folder: string;
  /** The fixed link. Needs a login. */
  url: string;
  /** Where the current version runs. Anyone who has it can open it. */
  view_url: string;
  files: AppFileEntry[];
  /** Newest first. */
  versions: AppVersion[];
  used_in: AppUses;
}

export interface AppChange {
  name?: string;
  description?: string | null;
  folder_id?: number | null;
  /** What changed, for the list of versions. */
  note?: string | null;
  /** Start from the files of this version. The changes below come on top. */
  restore?: number;
  remove?: string[];
  write?: { path: string; content: Buffer }[];
  replace?: { path: string; find: string; replace: string; all?: boolean }[];
}

/** What a document needs to show an app. */
export interface AppEmbed {
  name: string;
  /** Where it runs. */
  src: string;
  /** Where its link leads. */
  href: string;
}

export function appUrl(id: number): string {
  return `/app/${id}`;
}

export function appViewUrl(id: number, key: string): string {
  return `/app/${id}/${key}/`;
}

export function isUnusedApp(app: Pick<AppSummary, "used_by">): boolean {
  const { documents, tasks, elsewhere } = app.used_by;
  return documents.length + tasks.length + elsewhere === 0;
}

function cleanName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  if (!name || name.length > NAME_MAX) throw new Error(`an app's name must be 1 to ${NAME_MAX} characters`);
  return name;
}

/** Paths go into addresses and imports, so they stay plain. */
function assertPath(path: string): void {
  const ok = path.length <= PATH_MAX && /^[\w@+-][\w.@+-]*(?:\/[\w@+-][\w.@+-]*)*$/.test(path);
  if (!ok) throw new Error(`"${path}" is not a valid path: use names like src/app.js, with letters, digits and . _ - @ + only`);
}

const SELECT_APPS = `
  SELECT a.*, u.display_name AS added_by,
         (SELECT COUNT(*) FROM app_files f WHERE f.app_id = a.id AND f.until IS NULL) AS file_count,
         (SELECT COALESCE(SUM(LENGTH(f.content)), 0) FROM app_files f WHERE f.app_id = a.id AND f.until IS NULL) AS size_bytes
  FROM apps a LEFT JOIN users u ON u.id = a.created_by`;

type AppDbRow = Omit<AppSummary, "used_by"> & { created_by: number | null };

export class AppStore {
  constructor(
    private readonly db: Db,
    private readonly activityLog: ActivityLogStore,
    private readonly projectFiles: ProjectFileStore,
  ) {}

  // ─── Reads ───

  get(id: number): AppRow | null {
    const row = this.db
      .prepare(`SELECT id, project_id, folder_id, name, description, version FROM apps WHERE id = ?`)
      .get(id) as AppRow | undefined;
    return row ?? null;
  }

  list(projectId: number): AppSummary[] {
    const uses = appUses(this.db, projectId);
    const rows = this.db
      .prepare(`${SELECT_APPS} WHERE a.project_id = ? ORDER BY a.name COLLATE NOCASE, a.id`)
      .all(projectId) as AppDbRow[];
    return rows.map((row) => toSummary(row, uses.get(row.id) ?? NO_USES));
  }

  /** Apps matching every filter given. `folder` includes what is below it. */
  search(
    projectId: number,
    filter: { folder?: string; query?: string; unused?: boolean },
  ): (AppSummary & { path: string })[] {
    const paths = this.projectFiles.folderPaths(projectId);
    const inside = filter.folder === undefined ? null : this.projectFiles.foldersBelow(projectId, filter.folder);
    const words = filter.query?.trim().toLowerCase() ?? "";
    return this.list(projectId)
      .map((app) => {
        const folder = app.folder_id === null ? undefined : paths.get(app.folder_id);
        return { ...app, path: folder ? `${folder}/${app.name}` : app.name };
      })
      .filter(
        (app) =>
          (inside === null || (app.folder_id !== null && inside.has(app.folder_id))) &&
          (filter.unused === undefined || isUnusedApp(app) === filter.unused) &&
          app.path.toLowerCase().includes(words),
      );
  }

  info(id: number): AppInfo {
    const row = this.db.prepare(`${SELECT_APPS} WHERE a.id = ?`).get(id) as AppDbRow | undefined;
    if (!row) throw new FileNotFoundError(`app ${id}`);
    const used = appUses(this.db, row.project_id).get(id) ?? NO_USES;
    const folder = row.folder_id === null ? undefined : this.projectFiles.folderPaths(row.project_id).get(row.folder_id);
    return {
      ...toSummary(row, used),
      folder: folder ?? "",
      url: appUrl(id),
      view_url: this.viewUrl(id) ?? "",
      files: this.files(id, row.version),
      versions: this.db
        .prepare(
          `SELECT v.version, v.note, u.display_name AS by, v.created_at FROM app_versions v
           LEFT JOIN users u ON u.id = v.created_by WHERE v.app_id = ? ORDER BY v.version DESC`,
        )
        .all(id) as AppVersion[],
      used_in: used,
    };
  }

  files(id: number, version: number): AppFileEntry[] {
    this.requireVersion(id, version);
    return this.db
      .prepare(
        `SELECT path, LENGTH(content) AS size_bytes FROM app_files
         WHERE app_id = ? AND since <= ? AND (until IS NULL OR until > ?) ORDER BY path`,
      )
      .all(id, version, version) as AppFileEntry[];
  }

  /** The current version's files, or those of `version`. */
  contents(id: number, version?: number): Map<string, Buffer> {
    const at = version ?? this.requireApp(id).version;
    this.requireVersion(id, at);
    const rows = this.db
      .prepare(
        `SELECT path, content FROM app_files
         WHERE app_id = ? AND since <= ? AND (until IS NULL OR until > ?) ORDER BY path`,
      )
      .all(id, at, at) as { path: string; content: Buffer }[];
    return new Map(rows.map((r) => [r.path, r.content]));
  }

  /** Where a version runs, the current one by default. Null when it is gone. */
  viewUrl(id: number, version?: number): string | null {
    const key = this.db
      .prepare(`SELECT v.key FROM app_versions v JOIN apps a ON a.id = v.app_id WHERE a.id = ? AND v.version = COALESCE(?, a.version)`)
      .pluck()
      .get(id, version ?? null) as string | undefined;
    return key === undefined ? null : appViewUrl(id, key);
  }

  /** One file for a browser that holds the key of a version. */
  open(id: number, key: string, wanted: string): { path: string; content: Buffer } | null {
    const version = this.db.prepare(`SELECT version FROM app_versions WHERE app_id = ? AND key = ?`).pluck().get(id, key) as
      | number
      | undefined;
    if (version === undefined) return null;
    const names = new Set(this.files(id, version).map((f) => f.path));
    const path = findAppFile(wanted, (file) => names.has(file));
    if (path === null) return null;
    const content = this.db
      .prepare(`SELECT content FROM app_files WHERE app_id = ? AND path = ? AND since <= ? AND (until IS NULL OR until > ?)`)
      .pluck()
      .get(id, path, version, version) as Buffer;
    return { path, content };
  }

  // ─── Changes ───

  add(
    projectId: number,
    input: { name: string; description?: string | null; folder_id?: number | null; files: { path: string; content: Buffer }[]; note?: string | null },
  ): AppInfo {
    const name = cleanName(input.name);
    const id = this.db.transaction(() => {
      this.projectFiles.assertHoldsApps(projectId, input.folder_id ?? null);
      const now = new Date().toISOString();
      const info = this.db
        .prepare(
          `INSERT INTO apps (project_id, folder_id, name, description, version, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, (SELECT id FROM users WHERE id = ?), ?, ?)`,
        )
        .run(projectId, input.folder_id ?? null, name, input.description?.trim() || null, getCallContext().user_id ?? null, now, now);
      const appId = Number(info.lastInsertRowid);
      const files = new Map<string, Buffer>();
      for (const { path, content } of input.files) {
        if (files.has(path)) throw new Error(`${path} is given twice`);
        files.set(path, content);
      }
      this.saveVersion(appId, projectId, new Map(), files, input.note);
      linkPagesTo(this.db, appId);
      return appId;
    })();
    this.afterChange("add", projectId, id, name);
    return this.info(id);
  }

  edit(id: number, change: AppChange): AppInfo {
    const { projectId, name } = this.db.transaction(() => {
      const cur = this.requireApp(id);
      const next = {
        name: change.name === undefined ? cur.name : cleanName(change.name),
        description: change.description === undefined ? cur.description : change.description?.trim() || null,
        folder_id: change.folder_id === undefined ? cur.folder_id : change.folder_id,
      };
      if (next.folder_id !== cur.folder_id) this.projectFiles.assertHoldsApps(cur.project_id, next.folder_id);

      const before = this.contents(id);
      const after = changedFiles(change.restore === undefined ? before : this.contents(id, change.restore), change);
      const filesChanged = !sameFiles(before, after);
      if (filesChanged) {
        const note = change.note ?? (change.restore === undefined ? null : `Restored version ${change.restore}`);
        this.saveVersion(id, cur.project_id, before, after, note);
      } else if (next.name === cur.name && next.description === cur.description && next.folder_id === cur.folder_id) {
        throw new Error("nothing to change: the app already looks like this");
      }
      this.db
        .prepare(`UPDATE apps SET name = ?, description = ?, folder_id = ?, updated_at = ? WHERE id = ?`)
        .run(next.name, next.description, next.folder_id, new Date().toISOString(), id);
      return { projectId: cur.project_id, name: next.name };
    })();
    this.afterChange("edit", projectId, id, name);
    return this.info(id);
  }

  /** With all its versions, unless a document or a task of its project uses it. One
   *  in another project does not stop it, or anybody could keep an app from being
   *  deleted by naming it somewhere its owners cannot see. The portal says so first. */
  remove(id: number): void {
    const app = this.requireApp(id);
    const used = appUses(this.db, app.project_id).get(id);
    if (used) assertUnused([{ ...used, apps: [] }], `"${app.name}"`);
    this.db.prepare(`DELETE FROM apps WHERE id = ?`).run(id);
    this.afterChange("delete", app.project_id, id, app.name);
  }

  // ─── Internals ───

  private requireApp(id: number): AppRow {
    const app = this.get(id);
    if (!app) throw new FileNotFoundError(`app ${id}`);
    return app;
  }

  private requireVersion(id: number, version: number): void {
    const found = this.db.prepare(`SELECT 1 FROM app_versions WHERE app_id = ? AND version = ?`).get(id, version);
    if (!found) throw new FileNotFoundError(`version ${version} of app ${id}`);
  }

  private saveVersion(
    id: number,
    projectId: number,
    before: ReadonlyMap<string, Buffer>,
    after: ReadonlyMap<string, Buffer>,
    note: string | null | undefined,
  ): void {
    assertLimits(after);
    const version = this.requireApp(id).version + 1;
    const close = this.db.prepare(`UPDATE app_files SET until = ? WHERE app_id = ? AND path = ? AND until IS NULL`);
    const insert = this.db.prepare(`INSERT INTO app_files (app_id, path, since, content) VALUES (?, ?, ?, ?)`);
    for (const [path, content] of before) if (!after.get(path)?.equals(content)) close.run(version, id, path);
    for (const [path, content] of after) if (!before.get(path)?.equals(content)) insert.run(id, path, version, content);

    this.db
      .prepare(
        `INSERT INTO app_versions (app_id, version, key, note, created_by, created_at)
         VALUES (?, ?, ?, ?, (SELECT id FROM users WHERE id = ?), ?)`,
      )
      .run(id, version, crypto.randomBytes(18).toString("base64url"), note?.trim() || null, getCallContext().user_id ?? null, new Date().toISOString());
    this.db.prepare(`UPDATE apps SET version = ? WHERE id = ?`).run(version, id);

    const oldest = version - APP_KEPT_VERSIONS + 1;
    this.db.prepare(`DELETE FROM app_versions WHERE app_id = ? AND version < ?`).run(id, oldest);
    this.db.prepare(`DELETE FROM app_files WHERE app_id = ? AND until <= ?`).run(id, oldest);

    saveAppAssets(this.db, id, projectId, [...after.values()].map((content) => textOf(content) ?? "").join("\n"));
  }

  private afterChange(action: ActivityAction, projectId: number, id: number, name: string): void {
    try {
      this.activityLog.record({ action, target: "app", project_id: projectId, task_title: name });
    } catch (e) {
      // The change has already committed, so it must not throw.
      // eslint-disable-next-line no-console
      console.error(`[wikikai] could not log app change: ${action} app ${id}`, e);
    }
    emitEvent({ type: "file-changed", project_id: projectId });
    // An open document shows the new version without a reload.
    const pages = this.db
      .prepare(`SELECT p.id, p.knowledge_id FROM page_apps u JOIN pages p ON p.id = u.page_id WHERE u.app_id = ?`)
      .all(id) as { id: number; knowledge_id: number }[];
    for (const page of pages) emitEvent({ type: "page-changed", page_id: page.id, knowledge_id: page.knowledge_id });
    for (const task of tasksShowing(this.db, id)) emitEvent({ type: "task-changed", project_id: task.project_id, task_id: task.task_id });
  }
}

function changedFiles(from: ReadonlyMap<string, Buffer>, change: AppChange): Map<string, Buffer> {
  const files = new Map(from);
  for (const path of change.remove ?? []) {
    if (!files.delete(path)) throw new FileNotFoundError(path);
  }
  for (const { path, content } of change.write ?? []) files.set(path, content);
  for (const { path, find, replace, all } of change.replace ?? []) {
    const content = files.get(path);
    if (!content) throw new FileNotFoundError(path);
    const text = textOf(content);
    if (text === null) throw new Error(`${path} is not text, so it can only be replaced whole`);
    if (!find) throw new Error("`find` is empty");
    const parts = text.split(find);
    if (text.length + (parts.length - 1) * (replace.length - find.length) > APP_FILE_MAX_BYTES) throw tooLarge(path);
    if (parts.length === 1) throw new Error(`the text to find is not in ${path}: "${find.slice(0, 80)}"`);
    if (parts.length > 2 && !all) {
      throw new Error(`the text to find is in ${path} ${parts.length - 1} times. Include more around it, or set \`all\`: "${find.slice(0, 80)}"`);
    }
    files.set(path, Buffer.from(parts.join(replace)));
  }
  return files;
}

function sameFiles(a: ReadonlyMap<string, Buffer>, b: ReadonlyMap<string, Buffer>): boolean {
  return a.size === b.size && [...a].every(([path, content]) => b.get(path)?.equals(content));
}

function assertLimits(files: ReadonlyMap<string, Buffer>): void {
  if (!files.has(APP_ENTRY)) throw new Error(`an app needs an ${APP_ENTRY} at its top level: it is what opens`);
  if (files.size > APP_MAX_FILES) throw new Error(`an app holds at most ${APP_MAX_FILES} files`);
  let total = 0;
  for (const [path, content] of files) {
    assertPath(path);
    total += content.length;
    assertFileSize(path, content.length);
  }
  assertAppSize(total);
}

export function assertFileSize(path: string, bytes: number): void {
  if (bytes > APP_FILE_MAX_BYTES) throw tooLarge(path);
}

export function assertAppSize(bytes: number): void {
  if (bytes > APP_MAX_BYTES) throw new Error(`an app holds at most ${APP_MAX_BYTES / 1024 / 1024} MB`);
}

function tooLarge(path: string): Error {
  return new Error(`${path} is over ${APP_FILE_MAX_BYTES / 1024 / 1024} MB. Keep large media in the project's Files and link to its /img/ or /file/ address`);
}

function toSummary({ created_by: _, ...row }: AppDbRow, used: AppUses): AppSummary {
  return {
    ...row,
    used_by: {
      documents: [...new Set(used.pages.map((p) => p.knowledge_id))],
      pages: used.pages.map((p) => p.page_id),
      tasks: used.tasks.map((t) => t.id),
      elsewhere: used.elsewhere,
    },
  };
}
