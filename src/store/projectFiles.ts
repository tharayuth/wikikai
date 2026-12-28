import type { ActivityAction, ActivityLogStore } from "./activityLog.js";
import type { Db } from "./db.js";
import { getCallContext } from "../lib/callContext.js";
import { emitEvent } from "../lib/events.js";
import { appUses } from "./appPlacement.js";
import {
  DOCUMENTS_FOLDER,
  FILE_NAME_MAX,
  FOLDER_NAME_MAX,
  TASK_TEXTS,
  assetRefs,
  cleanFileName,
  dropEmptyDocumentFolders,
  dropEmptyDocumentsFolder,
  freeFileName,
  imageFileName,
  insertEntry,
  isHeld,
  splitFileName,
  storedName,
  type AssetKind,
} from "./filePlacement.js";

/**
 * A project's Files tab: listing, folders, and what people and agents do to
 * files on purpose. What happens by itself (saving a page, moving a document)
 * is in filePlacement.ts.
 *
 * - A file one of the project's documents, apps or tasks uses cannot be deleted,
 *   nor can a folder holding one. Use in another project is never mentioned: that
 *   project has its own entry, which keeps the bytes.
 * - Deleting removes the entry. The bytes go through the ordinary cleanup once
 *   no project holds them (orphanGc.ts).
 */

export const FILE_TYPES = ["image", "video", "pdf", "other"] as const;
export type FileType = (typeof FILE_TYPES)[number];

export interface FileFolder {
  id: number;
  parent_id: number | null;
  name: string;
  /** `Documents` and the folder of each document: not renamed, moved or deleted. */
  locked: boolean;
  /** Set on a document's own folder. */
  knowledge_id: number | null;
}

export interface ProjectFile {
  id: number;
  folder_id: number | null;
  name: string;
  type: FileType;
  kind: AssetKind;
  mime: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  src: string;
  added_by: string | null;
  created_at: string;
  /** Documents, their pages, tasks and apps of this project that mention it. */
  used_by: { documents: number[]; pages: number[]; tasks: number[]; apps: number[] };
}

export interface FileTotals {
  count: number;
  bytes: number;
  by_type: Record<FileType, { count: number; bytes: number }>;
  unused: { count: number; bytes: number };
}

export interface FileTree {
  folders: FileFolder[];
  files: ProjectFile[];
  totals: FileTotals;
}

export interface FilePageUse {
  page_id: number;
  page_title: string;
  knowledge_id: number;
  knowledge_title: string;
  archived: boolean;
}

export interface ProjectFileInfo extends ProjectFile {
  project_id: number;
  path: string;
  /** Where the bytes are, relative to the data directory. */
  storage_path: string;
  used_in: { pages: FilePageUse[]; tasks: { id: number; title: string }[]; apps: { id: number; name: string }[] };
}

/** What a route needs to serve a file. */
export interface StoredEntry {
  id: number;
  project_id: number;
  folder_id: number | null;
  kind: AssetKind;
  hash: string;
  name: string;
}

export class FileNotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = "FileNotFoundError";
  }
}

/** The request is well formed but the current state refuses it. */
export class FileConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileConflictError";
  }
}

interface FolderDbRow {
  id: number;
  project_id: number;
  parent_id: number | null;
  name: string;
  role: "documents" | "document" | null;
  knowledge_id: number | null;
}

interface FileDbRow extends StoredEntry {
  created_at: string;
  ext: string | null;
  mime: string | null;
  size_bytes: number | null;
  width: number | null;
  height: number | null;
  added_by: string | null;
}

const VIDEO_EXT = new Set(["mp4", "webm", "mov", "m4v", "mkv", "avi", "mpg", "mpeg", "wmv", "3gp"]);
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "tif", "tiff", "heic", "avif", "ico"]);

export function fileTypeOf(kind: AssetKind, ext: string, mime: string): FileType {
  if (kind === "image" || IMAGE_EXT.has(ext) || mime.startsWith("image/")) return "image";
  if (VIDEO_EXT.has(ext) || mime.startsWith("video/")) return "video";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  return "other";
}

function cleanFolderName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > FOLDER_NAME_MAX) {
    throw new Error(`a folder name must be 1 to ${FOLDER_NAME_MAX} characters`);
  }
  assertSegment(name);
  return name;
}

function assertSegment(name: string): void {
  // eslint-disable-next-line no-control-regex
  if (/[/\x00-\x1f\x7f]/.test(name) || name === "." || name === "..") {
    throw new Error(`"${name}" is not a valid name: no "/" or control characters`);
  }
}

/** `payment/slips` as its folder names. An empty path is the top level. */
function pathNames(path: string): string[] {
  return path
    .split("/")
    .map((name) => name.trim())
    .filter(Boolean);
}

function sameName(a: string, b: string): boolean {
  // As SQLite's NOCASE compares them, so this agrees with the unique index.
  const fold = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  return fold(a) === fold(b);
}

const SELECT_FILES = `
  SELECT f.id, f.project_id, f.folder_id, f.kind, f.hash, f.name, f.created_at,
         COALESCE(i.ext, a.ext) AS ext, COALESCE(i.mime, a.mime) AS mime,
         COALESCE(i.size_bytes, a.size_bytes) AS size_bytes,
         i.width, i.height, u.display_name AS added_by
  FROM project_files f
  LEFT JOIN images i ON f.kind = 'image' AND i.hash = f.hash
  LEFT JOIN files a ON f.kind = 'file' AND a.hash = f.hash
  LEFT JOIN users u ON u.id = f.created_by`;

export class ProjectFileStore {
  constructor(
    private readonly db: Db,
    private readonly activityLog: ActivityLogStore,
  ) {}

  // ─── Reads ───

  getProject(id: number): { id: number; name: string } | null {
    const row = this.db.prepare(`SELECT id, name FROM projects WHERE id = ?`).get(id) as
      | { id: number; name: string }
      | undefined;
    return row ?? null;
  }

  /** Per project, how many files and apps it holds. A project with none has no entry. */
  counts(): Map<number, number> {
    const rows = this.db
      .prepare(
        `SELECT project_id, COUNT(*) AS count
         FROM (SELECT project_id FROM project_files UNION ALL SELECT project_id FROM apps) GROUP BY project_id`,
      )
      .all() as { project_id: number; count: number }[];
    return new Map(rows.map((r) => [r.project_id, r.count]));
  }

  tree(projectId: number): FileTree {
    const uses = this.uses(projectId);
    const files = (
      this.db.prepare(`${SELECT_FILES} WHERE f.project_id = ? ORDER BY f.name COLLATE NOCASE, f.id`).all(projectId) as FileDbRow[]
    ).map((row) => toFile(row, uses.get(row.hash)));
    return { folders: this.folderRows(projectId).map(toFolder), files, totals: totalsOf(files) };
  }

  /** Where each folder is, as `payment/slips`. */
  folderPaths(projectId: number): Map<number, string> {
    const folders = new Map(this.folderRows(projectId).map((f) => [f.id, f]));
    const paths = new Map<number, string>();
    const at = (folder: FolderDbRow): string => {
      const known = paths.get(folder.id);
      if (known !== undefined) return known;
      const parent = folder.parent_id === null ? undefined : folders.get(folder.parent_id);
      const path = parent ? `${at(parent)}/${folder.name}` : folder.name;
      paths.set(folder.id, path);
      return path;
    };
    for (const folder of folders.values()) at(folder);
    return paths;
  }

  get(id: number): StoredEntry | null {
    const row = this.db
      .prepare(`SELECT id, project_id, folder_id, kind, hash, name FROM project_files WHERE id = ?`)
      .get(id) as StoredEntry | undefined;
    return row ?? null;
  }

  info(id: number): ProjectFileInfo {
    const row = this.db.prepare(`${SELECT_FILES} WHERE f.id = ?`).get(id) as FileDbRow | undefined;
    if (!row) throw new FileNotFoundError(`file ${id}`);
    const used = this.usedIn(row.project_id, row.hash);
    const folder = row.folder_id === null ? undefined : this.folderPaths(row.project_id).get(row.folder_id);
    return {
      ...toFile(row, {
        documents: [...new Set(used.pages.map((p) => p.knowledge_id))],
        pages: used.pages.map((p) => p.page_id),
        tasks: used.tasks.map((t) => t.id),
        apps: used.apps.map((a) => a.id),
      }),
      project_id: row.project_id,
      path: folder ? `${folder}/${row.name}` : row.name,
      storage_path: `${row.kind === "image" ? "images" : "files"}/${row.hash.slice(0, 2)}/${row.hash}.${row.ext ?? ""}`,
      used_in: used,
    };
  }

  /** The folder a file is in, for the access check and for messages. */
  folderProject(id: number): number {
    return this.requireFolder(id).project_id;
  }

  // ─── Files ───

  /** List stored bytes in a project. Content the project already holds keeps its
   *  place and name, and comes back with `existing: true`. */
  put(
    projectId: number,
    input: { kind: AssetKind; hash: string; name?: string | null; folderId: number | null },
  ): { file: ProjectFileInfo; existing: boolean } {
    const held = this.db
      .prepare(`SELECT id FROM project_files WHERE project_id = ? AND hash = ?`)
      .pluck()
      .get(projectId, input.hash) as number | undefined;
    if (held !== undefined) return { file: this.info(held), existing: true };

    const id = this.db.transaction(() => {
      this.assertHoldsFiles(projectId, input.folderId);
      const stored = storedName(this.db, { kind: input.kind, hash: input.hash });
      if (stored === null) throw new FileNotFoundError("stored file");
      let name = stored;
      if (input.name) {
        name = input.kind === "image" ? imageFileName(input.name, splitFileName(stored).ext.slice(1)) : cleanFileName(input.name);
      }
      return insertEntry(this.db, {
        projectId,
        folderId: input.folderId,
        ref: { kind: input.kind, hash: input.hash },
        name,
        createdBy: getCallContext().user_id,
      });
    })();
    const file = this.info(id);
    this.afterChange(projectId, "upload", file.path);
    return { file, existing: false };
  }

  /** `put` and `edit` by folder path, making the folders that are missing. */
  putAt(
    projectId: number,
    path: string,
    input: { kind: AssetKind; hash: string; name?: string | null },
  ): { file: ProjectFileInfo; existing: boolean } {
    return this.db.transaction(() => {
      // Asked first, so content that stays where it is leaves no empty folder.
      const held = this.db
        .prepare(`SELECT 1 FROM project_files WHERE project_id = ? AND hash = ?`)
        .get(projectId, input.hash);
      return this.put(projectId, {
        ...input,
        folderId: held ? null : this.folderAt(projectId, path, { create: true }),
      });
    })();
  }

  editAt(id: number, input: { name?: string; folder?: string }): ProjectFileInfo {
    return this.db.transaction(() => {
      const { project_id } = this.requireFile(id);
      return this.edit(id, {
        name: input.name,
        folder_id: input.folder === undefined ? undefined : this.folderAt(project_id, input.folder, { create: true }),
      });
    })();
  }

  /** Rename, move, or both. Renaming keeps the extension: it decides how the
   *  file opens, and a slip would leave a photo nobody can open. */
  edit(id: number, input: { name?: string; folder_id?: number | null }): ProjectFileInfo {
    if (input.name === undefined && input.folder_id === undefined) throw new Error("nothing to change");
    const projectId = this.db.transaction(() => {
      const cur = this.requireFile(id);
      let name = cur.name;
      if (input.name !== undefined) {
        const { ext } = splitFileName(cur.name);
        const wanted = input.name.trim();
        assertSegment(wanted);
        const stem = ext && wanted.toLowerCase().endsWith(ext.toLowerCase()) ? wanted.slice(0, -ext.length).trimEnd() : wanted;
        if (!stem) throw new Error("a file needs a name");
        name = stem + ext;
        if (name.length > FILE_NAME_MAX) throw new Error(`a file name must be at most ${FILE_NAME_MAX} characters`);
      }
      const folderId = input.folder_id === undefined ? cur.folder_id : input.folder_id;
      if (folderId !== cur.folder_id) this.assertHoldsFiles(cur.project_id, folderId);
      this.db
        .prepare(`UPDATE project_files SET name = ?, folder_id = ?, updated_at = ? WHERE id = ?`)
        .run(freeFileName(this.db, cur.project_id, folderId, name, id), folderId, new Date().toISOString(), id);
      if (folderId !== cur.folder_id) dropEmptyDocumentFolders(this.db, cur.project_id, [cur.folder_id]);
      return cur.project_id;
    })();
    const file = this.info(id);
    this.afterChange(projectId, "edit", file.path);
    return file;
  }

  remove(id: number): void {
    const file = this.info(id);
    assertUnused([file.used_in], `"${file.name}"`);
    this.db.transaction(() => this.dropEntries([this.requireFile(id)]))();
    this.afterChange(file.project_id, "delete", file.path);
  }

  // ─── Folders ───

  addFolder(projectId: number, parentId: number | null, rawName: string): FileFolder {
    const name = cleanFolderName(rawName);
    this.assertTakesFolders(projectId, parentId);
    this.assertFolderNameFree(projectId, parentId, name);
    const info = this.db
      .prepare(`INSERT INTO file_folders (project_id, parent_id, name, created_at) VALUES (?, ?, ?, ?)`)
      .run(projectId, parentId, name, new Date().toISOString());
    const id = Number(info.lastInsertRowid);
    this.afterChange(projectId, "add", `${this.folderPaths(projectId).get(id) ?? name}/`);
    return toFolder(this.requireFolder(id));
  }

  editFolder(id: number, input: { name?: string; parent_id?: number | null }): FileFolder {
    if (input.name === undefined && input.parent_id === undefined) throw new Error("nothing to change");
    const projectId = this.db.transaction(() => {
      const cur = this.requireFolder(id);
      this.assertUnlocked(cur);
      const name = input.name === undefined ? cur.name : cleanFolderName(input.name);
      const parentId = input.parent_id === undefined ? cur.parent_id : input.parent_id;
      if (parentId !== cur.parent_id) {
        this.assertTakesFolders(cur.project_id, parentId);
        if (parentId !== null && this.withDescendants(cur).some((f) => f.id === parentId)) {
          throw new FileConflictError(`"${cur.name}" cannot go inside itself`);
        }
      }
      this.assertFolderNameFree(cur.project_id, parentId, name, id);
      this.db.prepare(`UPDATE file_folders SET name = ?, parent_id = ? WHERE id = ?`).run(name, parentId, id);
      dropEmptyDocumentsFolder(this.db, cur.project_id);
      return cur.project_id;
    })();
    this.afterChange(projectId, "edit", `${this.folderPaths(projectId).get(id) ?? ""}/`);
    return toFolder(this.requireFolder(id));
  }

  /** With everything in it, apps too, as long as nothing in it is in use. */
  removeFolder(id: number): void {
    const folder = this.requireFolder(id);
    this.assertUnlocked(folder);
    const path = this.folderPaths(folder.project_id).get(id) ?? folder.name;
    this.db.transaction(() => {
      const ids = JSON.stringify(this.withDescendants(folder).map((f) => f.id));
      const inside = this.db
        .prepare(
          `SELECT id, project_id, folder_id, kind, hash, name FROM project_files
           WHERE folder_id IN (SELECT value FROM json_each(?))`,
        )
        .all(ids) as StoredEntry[];
      const apps = this.db
        .prepare(`SELECT id FROM apps WHERE folder_id IN (SELECT value FROM json_each(?))`)
        .pluck()
        .all(ids) as number[];
      const uses = this.uses(folder.project_id);
      const used = inside
        .filter((f) => uses.has(f.hash))
        .map((f) => this.usedIn(folder.project_id, f.hash))
        // An app that goes at the same time does not hold on to its pictures.
        .map((by) => ({ ...by, apps: by.apps.filter((app) => !apps.includes(app.id)) }));
      const usesOfApps = appUses(this.db, folder.project_id);
      for (const id of apps) {
        const by = usesOfApps.get(id);
        if (by) used.push({ ...by, apps: [] });
      }
      assertUnused(used, `the folder "${folder.name}"`);
      this.dropEntries(inside);
      this.db.prepare(`DELETE FROM apps WHERE id IN (SELECT value FROM json_each(?))`).run(JSON.stringify(apps));
      this.db.prepare(`DELETE FROM file_folders WHERE id = ?`).run(id);
      dropEmptyDocumentsFolder(this.db, folder.project_id);
    })();
    this.afterChange(folder.project_id, "delete", `${path}/`);
  }

  /** Files matching every filter given, by path. `folder` includes what is below it. */
  search(
    projectId: number,
    filter: { folder?: string; type?: FileType; query?: string; unused?: boolean },
  ): (ProjectFile & { path: string })[] {
    const paths = this.folderPaths(projectId);
    const inside = filter.folder === undefined ? null : this.foldersBelow(projectId, filter.folder);
    const words = filter.query?.trim().toLowerCase() ?? "";
    return this.tree(projectId)
      .files.map((file) => {
        const folder = file.folder_id === null ? undefined : paths.get(file.folder_id);
        return { ...file, path: folder ? `${folder}/${file.name}` : file.name };
      })
      .filter(
        (file) =>
          (inside === null || (file.folder_id !== null && inside.has(file.folder_id))) &&
          (filter.type === undefined || file.type === filter.type) &&
          (filter.unused === undefined || isUnused(file) === filter.unused) &&
          file.path.toLowerCase().includes(words),
      )
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /** The folder at `path` and every one below it, or null for the top level. */
  foldersBelow(projectId: number, path: string): Set<number> | null {
    const root = this.folderAt(projectId, path, { create: false });
    return root === null ? null : new Set(this.withDescendants(this.requireFolder(root)).map((f) => f.id));
  }

  /** Apps go anywhere but in the folders that follow documents, which come and go. */
  assertHoldsApps(projectId: number, folderId: number | null): void {
    if (folderId === null) return;
    const folder = this.folderOf(projectId, folderId);
    if (folder.role !== null) throw new FileConflictError(`"${folder.name}" follows the project's documents, so it takes no apps`);
  }

  /** The folder at a path such as `payment/slips`; null is the top level. With
   *  `create`, missing folders are made. */
  folderAt(projectId: number, path: string, opts: { create: boolean }): number | null {
    let parentId: number | null = null;
    for (const name of pathNames(path)) {
      const found = this.childFolder(projectId, parentId, name);
      if (found) parentId = found.id;
      else if (opts.create) parentId = this.addFolder(projectId, parentId, name).id;
      else throw new FileNotFoundError(`folder "${path}"`);
    }
    return parentId;
  }

  /** Fail now for a path an upload could not be put in later. */
  checkFolderPath(projectId: number, path: string): void {
    let parentId: number | null = null;
    let missing = false;
    for (const name of pathNames(path)) {
      assertSegment(name);
      const found: FolderDbRow | undefined = missing ? undefined : this.childFolder(projectId, parentId, name);
      if (found) {
        parentId = found.id;
        continue;
      }
      if (!missing) {
        this.assertTakesFolders(projectId, parentId);
        this.assertFolderNameFree(projectId, parentId, name);
      }
      cleanFolderName(name); // a new one also has a length limit
      missing = true;
    }
    if (!missing) this.assertHoldsFiles(projectId, parentId);
  }

  // ─── Internals ───

  private folderRows(projectId: number): FolderDbRow[] {
    return this.db
      .prepare(
        `SELECT id, project_id, parent_id, name, role, knowledge_id FROM file_folders
         WHERE project_id = ? ORDER BY name COLLATE NOCASE, id`,
      )
      .all(projectId) as FolderDbRow[];
  }

  private childFolder(projectId: number, parentId: number | null, name: string): FolderDbRow | undefined {
    return this.folderRows(projectId).find((f) => f.parent_id === parentId && sameName(f.name, name));
  }

  private requireFolder(id: number): FolderDbRow {
    const row = this.db
      .prepare(`SELECT id, project_id, parent_id, name, role, knowledge_id FROM file_folders WHERE id = ?`)
      .get(id) as FolderDbRow | undefined;
    if (!row) throw new FileNotFoundError(`folder ${id}`);
    return row;
  }

  private requireFile(id: number): StoredEntry {
    const row = this.get(id);
    if (!row) throw new FileNotFoundError(`file ${id}`);
    return row;
  }

  private withDescendants(folder: FolderDbRow): FolderDbRow[] {
    const all = this.folderRows(folder.project_id);
    const out = [folder];
    for (let i = 0; i < out.length; i++) out.push(...all.filter((f) => f.parent_id === out[i].id));
    return out;
  }

  /** A folder of another project reads as missing, so ids cannot be probed. */
  private folderOf(projectId: number, id: number): FolderDbRow {
    const folder = this.requireFolder(id);
    if (folder.project_id !== projectId) throw new FileNotFoundError(`folder ${id}`);
    return folder;
  }

  private assertHoldsFiles(projectId: number, folderId: number | null): void {
    if (folderId === null) return;
    if (this.folderOf(projectId, folderId).role === "documents") {
      throw new FileConflictError(`"${DOCUMENTS_FOLDER}" only holds one folder per document. Pick one of those, or another folder.`);
    }
  }

  private assertTakesFolders(projectId: number, parentId: number | null): void {
    if (parentId === null) return;
    const parent = this.folderOf(projectId, parentId);
    if (parent.role !== null) throw new FileConflictError(`"${parent.name}" follows the project's documents, so it takes no new folders`);
  }

  private assertUnlocked(folder: FolderDbRow): void {
    if (folder.role !== null) {
      throw new FileConflictError(`"${folder.name}" follows the project's documents, so it cannot be renamed, moved or deleted`);
    }
  }

  private assertFolderNameFree(projectId: number, parentId: number | null, name: string, exceptId = 0): void {
    // Kept free, so the locked folder can always be made under its own name.
    if (parentId === null && sameName(name, DOCUMENTS_FOLDER)) {
      throw new FileConflictError(`"${DOCUMENTS_FOLDER}" is kept for files from documents. Pick another name.`);
    }
    const clash = this.childFolder(projectId, parentId, name);
    if (clash && clash.id !== exceptId) throw new FileConflictError(`there is already a folder named "${clash.name}" here`);
  }

  private dropEntries(entries: StoredEntry[]): void {
    const remove = this.db.prepare(`DELETE FROM project_files WHERE id = ?`);
    const now = new Date().toISOString();
    for (const entry of entries) {
      remove.run(entry.id);
      if (isHeld(this.db, entry.hash)) continue;
      // Start the cleanup's grace period now, not at the next daily sweep.
      for (const pool of ["images", "files"] as const) {
        this.db.prepare(`UPDATE ${pool} SET orphaned_at = ? WHERE hash = ?`).run(now, entry.hash);
      }
    }
    for (const projectId of new Set(entries.map((e) => e.project_id))) {
      dropEmptyDocumentFolders(this.db, projectId, entries.map((e) => e.folder_id));
    }
  }

  private usedIn(projectId: number, hash: string): ProjectFileInfo["used_in"] {
    const pages = this.db
      .prepare(
        `SELECT DISTINCT p.id AS page_id, p.title AS page_title, k.id AS knowledge_id, k.title AS knowledge_title,
                p.archived_at IS NOT NULL AS archived
         FROM page_assets a
         JOIN pages p ON p.id = a.page_id
         JOIN knowledge k ON k.id = p.knowledge_id
         JOIN projects pr ON pr.name = k.project
         WHERE pr.id = ? AND a.hash = ?
         ORDER BY k.id, p.position`,
      )
      .all(projectId, hash) as (Omit<FilePageUse, "archived"> & { archived: number })[];
    const tasks = this.tasksWithFiles(projectId)
      .filter((t) => t.hashes.has(hash))
      .map(({ id, title }) => ({ id, title }));
    const apps = this.db
      .prepare(
        `SELECT a.id, a.name FROM app_assets s JOIN apps a ON a.id = s.app_id
         WHERE a.project_id = ? AND s.hash = ? GROUP BY a.id ORDER BY a.id`,
      )
      .all(projectId, hash) as { id: number; name: string }[];
    return { pages: pages.map((p) => ({ ...p, archived: p.archived === 1 })), tasks, apps };
  }

  private tasksWithFiles(projectId: number): { id: number; title: string; hashes: Set<string> }[] {
    const rows = this.db
      .prepare(
        `SELECT task_id, title, text FROM ${TASK_TEXTS}
         WHERE project_id = ? AND (text LIKE '%/img/%' OR text LIKE '%/file/%') ORDER BY task_id`,
      )
      .all(projectId) as { task_id: number; title: string; text: string }[];
    const out = new Map<number, { id: number; title: string; hashes: Set<string> }>();
    for (const { task_id, title, text } of rows) {
      const task = out.get(task_id) ?? { id: task_id, title, hashes: new Set<string>() };
      out.set(task_id, task);
      for (const ref of assetRefs(text)) task.hashes.add(ref.hash);
    }
    return [...out.values()];
  }

  /** Every file's users in one pass, for the listing. */
  private uses(projectId: number): Map<string, ProjectFile["used_by"]> {
    const out = new Map<string, ProjectFile["used_by"]>();
    const of = (hash: string): ProjectFile["used_by"] => {
      const known = out.get(hash) ?? { documents: [], pages: [], tasks: [], apps: [] };
      out.set(hash, known);
      return known;
    };
    const pages = this.db
      .prepare(
        `SELECT DISTINCT a.hash, p.id AS page_id, k.id AS knowledge_id FROM page_assets a
         JOIN pages p ON p.id = a.page_id
         JOIN knowledge k ON k.id = p.knowledge_id
         JOIN projects pr ON pr.name = k.project
         WHERE pr.id = ? ORDER BY k.id, p.position`,
      )
      .all(projectId) as { hash: string; page_id: number; knowledge_id: number }[];
    for (const { hash, page_id, knowledge_id } of pages) {
      const used = of(hash);
      used.pages.push(page_id);
      if (!used.documents.includes(knowledge_id)) used.documents.push(knowledge_id);
    }
    for (const task of this.tasksWithFiles(projectId)) {
      for (const hash of task.hashes) of(hash).tasks.push(task.id);
    }
    const apps = this.db
      .prepare(`SELECT DISTINCT s.hash, a.id FROM app_assets s JOIN apps a ON a.id = s.app_id WHERE a.project_id = ? ORDER BY a.id`)
      .all(projectId) as { hash: string; id: number }[];
    for (const app of apps) of(app.hash).apps.push(app.id);
    return out;
  }

  private afterChange(projectId: number, action: ActivityAction, name: string): void {
    try {
      this.activityLog.record({ action, target: "file", project_id: projectId, task_title: name });
    } catch (e) {
      // The change has already committed, so it must not throw.
      // eslint-disable-next-line no-console
      console.error(`[wikikai] could not log file change: ${action} in project ${projectId}`, e);
    }
    emitEvent({ type: "file-changed", project_id: projectId });
  }
}

/** Refuse to delete `what` while something uses it, and say what does. */
export function assertUnused(uses: ProjectFileInfo["used_in"][], what: string): void {
  const places = new Set<string>();
  for (const use of uses) {
    for (const p of use.pages) places.add(`&${p.knowledge_id} ${p.knowledge_title}`);
    for (const a of use.apps) places.add(`the app "${a.name}"`);
    for (const t of use.tasks) places.add(`T${t.id} ${t.title}`);
  }
  if (places.size === 0) return;
  const shown = [...places].slice(0, 5);
  const more = places.size > 5 ? ` and ${places.size - 5} more` : "";
  throw new FileConflictError(`cannot delete ${what}: used in ${shown.join(", ")}${more}`);
}

function toFolder(row: FolderDbRow): FileFolder {
  return {
    id: row.id,
    parent_id: row.parent_id,
    name: row.name,
    locked: row.role !== null,
    knowledge_id: row.knowledge_id,
  };
}

function toFile(row: FileDbRow, used: ProjectFile["used_by"] | undefined): ProjectFile {
  const ext = row.ext ?? "bin";
  const mime = row.mime ?? "application/octet-stream";
  return {
    id: row.id,
    folder_id: row.folder_id,
    name: row.name,
    type: fileTypeOf(row.kind, ext, mime),
    kind: row.kind,
    mime,
    size_bytes: row.size_bytes ?? 0,
    width: row.width,
    height: row.height,
    src: `/${row.kind === "image" ? "img" : "file"}/${row.hash}.${ext}`,
    added_by: row.added_by,
    created_at: row.created_at,
    used_by: used ?? { documents: [], pages: [], tasks: [], apps: [] },
  };
}

export function isUnused(file: Pick<ProjectFile, "used_by">): boolean {
  const { documents, tasks, apps } = file.used_by;
  return documents.length + tasks.length + apps.length === 0;
}

function totalsOf(files: ProjectFile[]): FileTotals {
  const none = () => ({ count: 0, bytes: 0 });
  const totals: FileTotals = {
    ...none(),
    by_type: { image: none(), video: none(), pdf: none(), other: none() },
    unused: none(),
  };
  for (const file of files) {
    const buckets = [totals, totals.by_type[file.type], ...(isUnused(file) ? [totals.unused] : [])];
    for (const bucket of buckets) {
      bucket.count++;
      bucket.bytes += file.size_bytes;
    }
  }
  return totals;
}
