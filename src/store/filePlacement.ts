import type { Db } from "./db.js";
import { getCallContext } from "../lib/callContext.js";
import { emitEvent } from "../lib/events.js";
import { extractFileHashesSet } from "./files.js";
import { extractImageHashesSet, mimeForExt } from "./images.js";

/**
 * Where a project's files go without anyone placing them: saving a page or a
 * task, moving or deleting a document, and catching up when a database opens.
 * What a person or an agent does on purpose is in projectFiles.ts.
 *
 * These are functions over the database, not a store, because the page,
 * knowledge and task stores all call them and none of them should need another
 * store to be built first.
 *
 * - A project holds the same content once, whichever pool its bytes are in, so
 *   everything here compares hashes alone.
 * - Files a document mentions go to `Documents/&N <title>`, a locked folder.
 * - A file a person filed in a folder of their own is never taken out of it.
 */

export type AssetKind = "image" | "file";

export interface AssetRef {
  kind: AssetKind;
  hash: string;
}

export const DOCUMENTS_FOLDER = "Documents";
export const FOLDER_NAME_MAX = 100;
export const FILE_NAME_MAX = 200;

const POOL: Record<AssetKind, "images" | "files"> = { image: "images", file: "files" };

/** Unregistering keeps a project's documents, so it must not silently take the
 *  record of its files. */
export class ProjectHasFilesError extends Error {
  constructor(
    name: string,
    public readonly count: number,
  ) {
    super(`project "${name}" holds ${count} file(s) or app(s). Delete them first.`);
    this.name = "ProjectHasFilesError";
  }
}

/** Every stored file `content` links to. */
export function assetRefs(content: string): AssetRef[] {
  return [
    ...[...extractImageHashesSet(content)].map((hash) => ({ kind: "image" as const, hash })),
    ...[...extractFileHashesSet(content)].map((hash) => ({ kind: "file" as const, hash })),
  ];
}

// ─── Names ───

/** `max` UTF-16 units at most, never half of a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1] ?? "") ? max - 1 : max;
  return text.slice(0, end).trimEnd();
}

function plain(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
}

/** A name that is safe as one path segment, from text that may be anything. */
export function cleanFileName(raw: string): string {
  const name = plain(raw).replace(/[\\/]+/g, "-");
  return !name || name === "." || name === ".." ? "file" : name;
}

/** `ext` keeps its dot. A leading-dot name such as `.env` is all stem. */
export function splitFileName(name: string): { stem: string; ext: string } {
  const m = /^(.+)(\.[a-z0-9]{1,10})$/is.exec(name);
  return m ? { stem: m[1], ext: m[2] } : { stem: name, ext: "" };
}

function firstFree(make: (suffix: string) => string, taken: (name: string) => boolean): string {
  for (let n = 1; ; n++) {
    const name = make(n === 1 ? "" : ` (${n})`);
    if (!taken(name)) return name;
  }
}

/** `wanted`, or `wanted (2)` and so on when the folder already has it. */
export function freeFileName(
  db: Db,
  projectId: number,
  folderId: number | null,
  wanted: string,
  exceptId = 0,
): string {
  const { stem, ext } = splitFileName(wanted);
  const taken = db.prepare(
    `SELECT 1 FROM project_files
     WHERE project_id = ? AND COALESCE(folder_id, 0) = ? AND name = ? COLLATE NOCASE AND id <> ?`,
  );
  return firstFree(
    (suffix) => cut(stem, FILE_NAME_MAX - suffix.length - ext.length) + suffix + ext,
    (name) => taken.get(projectId, folderId ?? 0, name, exceptId) !== undefined,
  );
}

function freeFolderName(
  db: Db,
  projectId: number,
  parentId: number | null,
  wanted: string,
  opts: { exceptId?: number; max?: number } = {},
): string {
  const taken = db.prepare(
    `SELECT 1 FROM file_folders
     WHERE project_id = ? AND COALESCE(parent_id, 0) = ? AND name = ? COLLATE NOCASE AND id <> ?`,
  );
  return firstFree(
    (suffix) => cut(wanted, (opts.max ?? Number.MAX_SAFE_INTEGER) - suffix.length) + suffix,
    (name) => taken.get(projectId, parentId ?? 0, name, opts.exceptId ?? 0) !== undefined,
  );
}

function documentFolderName(knowledgeId: number, title: string): string {
  return `&${knowledgeId} ${plain(title).replace(/\//g, "-")}`;
}

/** What a stored file is called when no one named it: its original filename,
 *  else its alt text, else its hash. Null when the bytes are not stored. */
export function storedName(db: Db, ref: AssetRef): string | null {
  if (ref.kind === "file") {
    const row = db.prepare(`SELECT name FROM files WHERE hash = ?`).get(ref.hash) as { name: string } | undefined;
    return row ? cleanFileName(row.name) : null;
  }
  const row = db.prepare(`SELECT ext, name, alt FROM images WHERE hash = ?`).get(ref.hash) as
    | { ext: string; name: string | null; alt: string | null }
    | undefined;
  if (!row) return null;
  return imageFileName(row.name || row.alt || `image-${ref.hash.slice(0, 8)}`, row.ext);
}

/** Give an image's name the extension of what it really is. */
export function imageFileName(raw: string, ext: string): string {
  const name = cleanFileName(raw);
  const own = splitFileName(name).ext.slice(1);
  return own && mimeForExt(own) === mimeForExt(ext) ? name : `${name}.${ext}`;
}

// ─── Entries ───

function holds(db: Db, projectId: number, hash: string): boolean {
  return db.prepare(`SELECT 1 FROM project_files WHERE project_id = ? AND hash = ?`).get(projectId, hash) !== undefined;
}

/** Whether any project holds this content, which keeps its bytes. */
export function isHeld(db: Db, hash: string): boolean {
  return db.prepare(`SELECT 1 FROM project_files WHERE hash = ? LIMIT 1`).get(hash) !== undefined;
}

/** Every text on a task that can mention a stored file, one row each, so no
 *  reader can remember descriptions and forget comments. */
export const TASK_TEXTS = `(
  SELECT id AS task_id, project_id, title, description AS text FROM tasks
  UNION ALL
  SELECT t.id, t.project_id, t.title, c.body FROM task_comments c JOIN tasks t ON t.id = c.task_id
)`;

/** Whether one of the project's pages, apps, tasks or task comments mentions the file. */
export function isUsed(db: Db, projectId: number, hash: string): boolean {
  const onPage = db
    .prepare(
      `SELECT 1 FROM page_assets a
       JOIN pages p ON p.id = a.page_id
       JOIN knowledge k ON k.id = p.knowledge_id
       JOIN projects pr ON pr.name = k.project
       WHERE a.hash = ? AND pr.id = ? LIMIT 1`,
    )
    .get(hash, projectId);
  if (onPage) return true;
  const inApp = db
    .prepare(`SELECT 1 FROM app_assets s JOIN apps a ON a.id = s.app_id WHERE s.hash = ? AND a.project_id = ? LIMIT 1`)
    .get(hash, projectId);
  if (inApp) return true;
  const inTasks = db
    .prepare(`SELECT text FROM ${TASK_TEXTS} WHERE project_id = ? AND text LIKE '%' || ? || '%'`)
    .all(projectId, hash) as { text: string }[];
  return inTasks.some((t) => assetRefs(t.text).some((ref) => ref.hash === hash));
}

/** An adder whose account is gone is stored as no one. The id an MCP call acts
 *  as is chosen when the server starts, and a bad one must not fail a page save. */
export function insertEntry(
  db: Db,
  entry: { projectId: number; folderId: number | null; ref: AssetRef; name: string; createdAt?: string; createdBy?: number | null },
): number {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO project_files (project_id, folder_id, kind, hash, name, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, (SELECT id FROM users WHERE id = ?), ?, ?)`,
    )
    .run(
      entry.projectId,
      entry.folderId,
      entry.ref.kind,
      entry.ref.hash,
      freeFileName(db, entry.projectId, entry.folderId, entry.name),
      entry.createdBy ?? null,
      entry.createdAt ?? now,
      now,
    );
  return Number(info.lastInsertRowid);
}

/** Add the files a project does not hold yet. `folder` is only asked for when
 *  there is something to put in it, so no empty folder is left behind.
 *  `backfill` dates entries by their upload, with no one named as the adder. */
function placeMissing(
  db: Db,
  projectId: number,
  refs: AssetRef[],
  folder: () => number | null,
  opts: { backfill?: boolean } = {},
): number {
  let added = 0;
  for (const ref of refs) {
    if (holds(db, projectId, ref.hash)) continue;
    const name = storedName(db, ref);
    if (name === null) continue;
    const createdAt = opts.backfill
      ? (db.prepare(`SELECT created_at FROM ${POOL[ref.kind]} WHERE hash = ?`).pluck().get(ref.hash) as string)
      : undefined;
    insertEntry(db, {
      projectId,
      folderId: folder(),
      ref,
      name,
      createdAt,
      createdBy: opts.backfill ? null : getCallContext().user_id,
    });
    added++;
  }
  return added;
}

// ─── Locked folders ───

function projectIdOf(db: Db, name: string | null, opts: { register?: boolean } = {}): number | null {
  if (!name) return null;
  if (opts.register) {
    db.prepare(`INSERT OR IGNORE INTO projects (name, created_at) VALUES (?, ?)`).run(name, new Date().toISOString());
  }
  return (db.prepare(`SELECT id FROM projects WHERE name = ?`).pluck().get(name) as number | undefined) ?? null;
}

function documentsFolder(db: Db, projectId: number): number {
  const found = db
    .prepare(`SELECT id FROM file_folders WHERE project_id = ? AND role = 'documents'`)
    .pluck()
    .get(projectId) as number | undefined;
  if (found !== undefined) return found;
  const info = db
    .prepare(`INSERT INTO file_folders (project_id, parent_id, name, role, created_at) VALUES (?, NULL, ?, 'documents', ?)`)
    .run(projectId, freeFolderName(db, projectId, null, DOCUMENTS_FOLDER), new Date().toISOString());
  return Number(info.lastInsertRowid);
}

function documentFolder(db: Db, projectId: number, knowledgeId: number): number {
  const found = db
    .prepare(`SELECT id FROM file_folders WHERE project_id = ? AND role = 'document' AND knowledge_id = ?`)
    .pluck()
    .get(projectId, knowledgeId) as number | undefined;
  if (found !== undefined) return found;
  const title = db.prepare(`SELECT title FROM knowledge WHERE id = ?`).pluck().get(knowledgeId) as string;
  const parentId = documentsFolder(db, projectId);
  const info = db
    .prepare(
      `INSERT INTO file_folders (project_id, parent_id, name, role, knowledge_id, created_at)
       VALUES (?, ?, ?, 'document', ?, ?)`,
    )
    .run(
      projectId,
      parentId,
      freeFolderName(db, projectId, parentId, documentFolderName(knowledgeId, title)),
      knowledgeId,
      new Date().toISOString(),
    );
  return Number(info.lastInsertRowid);
}

/** `Documents` is locked, so nobody could delete it once its last folder went. */
export function dropEmptyDocumentsFolder(db: Db, projectId: number): void {
  db.prepare(
    `DELETE FROM file_folders
     WHERE project_id = ? AND role = 'documents'
       AND NOT EXISTS (SELECT 1 FROM file_folders c WHERE c.parent_id = file_folders.id)
       AND NOT EXISTS (SELECT 1 FROM project_files f WHERE f.folder_id = file_folders.id)`,
  ).run(projectId);
}

/** Nobody can delete a document's folder, so it goes with its last file. It
 *  comes back when the document next needs it. */
export function dropEmptyDocumentFolders(db: Db, projectId: number, folderIds: (number | null)[]): void {
  db.prepare(
    `DELETE FROM file_folders
     WHERE role = 'document' AND id IN (SELECT value FROM json_each(?))
       AND NOT EXISTS (SELECT 1 FROM project_files f WHERE f.folder_id = file_folders.id)`,
  ).run(JSON.stringify(folderIds));
  dropEmptyDocumentsFolder(db, projectId);
}

/** Its document is gone from this project: an empty folder goes too, and one
 *  with files becomes an ordinary folder that people can rename or delete. */
function releaseFolder(db: Db, folder: { id: number; project_id: number; parent_id: number | null; name: string }): void {
  const files = db.prepare(`SELECT COUNT(*) FROM project_files WHERE folder_id = ?`).pluck().get(folder.id) as number;
  if (files === 0) {
    db.prepare(`DELETE FROM file_folders WHERE id = ?`).run(folder.id);
    dropEmptyDocumentsFolder(db, folder.project_id);
    return;
  }
  const name = freeFolderName(db, folder.project_id, folder.parent_id, folder.name, {
    exceptId: folder.id,
    max: FOLDER_NAME_MAX,
  });
  db.prepare(`UPDATE file_folders SET role = NULL, knowledge_id = NULL, name = ? WHERE id = ?`).run(name, folder.id);
}

interface DocumentFolderRow {
  id: number;
  project_id: number;
  parent_id: number | null;
  name: string;
}

function documentFolders(db: Db, knowledgeId: number): DocumentFolderRow[] {
  return db
    .prepare(`SELECT id, project_id, parent_id, name FROM file_folders WHERE role = 'document' AND knowledge_id = ?`)
    .all(knowledgeId) as DocumentFolderRow[];
}

// ─── What the stores call ───

function writePageAssets(db: Db, pageId: number, refs: AssetRef[]): void {
  db.prepare(`DELETE FROM page_assets WHERE page_id = ?`).run(pageId);
  const insert = db.prepare(`INSERT INTO page_assets (page_id, kind, hash) VALUES (?, ?, ?)`);
  for (const ref of refs) insert.run(pageId, ref.kind, ref.hash);
  db.prepare(`UPDATE pages SET assets_version = version WHERE id = ?`).run(pageId);
}

/** After a page is written: note what it mentions, and give its project
 *  whichever of those files it does not hold yet. */
export function savePageAssets(db: Db, pageId: number, content: string): void {
  const refs = assetRefs(content);
  const changed = db.transaction((): number | null => {
    writePageAssets(db, pageId, refs);
    return refs.length > 0 ? placePageFiles(db, pageId, refs) : null;
  })();
  if (changed !== null) emitEvent({ type: "file-changed", project_id: changed });
}

/** The project that gained files, or null when it already held them all. */
function placePageFiles(db: Db, pageId: number, refs: AssetRef[]): number | null {
  const doc = db
    .prepare(`SELECT k.id, k.project FROM pages p JOIN knowledge k ON k.id = p.knowledge_id WHERE p.id = ?`)
    .get(pageId) as { id: number; project: string | null } | undefined;
  if (!doc) return null;
  const projectId = projectIdOf(db, doc.project, { register: true });
  if (projectId === null) return null;
  return placeMissing(db, projectId, refs, () => documentFolder(db, projectId, doc.id)) > 0 ? projectId : null;
}

/** After a task's description or a comment is written. */
export function placeTaskFiles(db: Db, projectId: number, text: string): void {
  placeLooseFiles(db, projectId, assetRefs(text));
}

/** Files used by something that has no folder of its own: a task or an app. */
export function placeLooseFiles(db: Db, projectId: number, refs: AssetRef[]): void {
  if (placeMissing(db, projectId, refs, () => null) > 0) {
    emitEvent({ type: "file-changed", project_id: projectId });
  }
}

function pageRefs(db: Db, where: "page_id = ?" | "page_id IN (SELECT id FROM pages WHERE knowledge_id = ?)", id: number): AssetRef[] {
  return db.prepare(`SELECT DISTINCT kind, hash FROM page_assets WHERE ${where} ORDER BY rowid`).all(id) as AssetRef[];
}

/**
 * Follow content that has already moved from one project to another. A file goes
 * with it when it sat in the document's own folder and nothing left behind uses
 * it. Anything else stays, and the new project gets an entry of its own.
 */
function carry(
  db: Db,
  refs: AssetRef[],
  from: { projectId: number; knowledgeId: number },
  to: { projectId: number; knowledgeId: number },
): void {
  const inOwnFolder = db.prepare(
    `SELECT f.id, f.name, f.folder_id FROM project_files f
     JOIN file_folders d ON d.id = f.folder_id
     WHERE f.project_id = ? AND f.hash = ? AND d.role = 'document' AND d.knowledge_id = ?`,
  );
  const left: number[] = [];
  for (const ref of refs) {
    const entry = inOwnFolder.get(from.projectId, ref.hash, from.knowledgeId) as
      | { id: number; name: string; folder_id: number }
      | undefined;
    if (!entry || isUsed(db, from.projectId, ref.hash)) continue;
    left.push(entry.folder_id);
    if (holds(db, to.projectId, ref.hash)) {
      db.prepare(`DELETE FROM project_files WHERE id = ?`).run(entry.id);
      continue;
    }
    const folderId = documentFolder(db, to.projectId, to.knowledgeId);
    db.prepare(`UPDATE project_files SET project_id = ?, folder_id = ?, name = ?, updated_at = ? WHERE id = ?`).run(
      to.projectId,
      folderId,
      freeFileName(db, to.projectId, folderId, entry.name),
      new Date().toISOString(),
      entry.id,
    );
  }
  dropEmptyDocumentFolders(db, from.projectId, left);
  placeMissing(db, to.projectId, refs, () => documentFolder(db, to.projectId, to.knowledgeId));
}

/** After a page moved into another document. Within one project nothing changes. */
export function carryPageFiles(db: Db, pageId: number, from: { project: string | null; knowledgeId: number }): void {
  const to = db
    .prepare(`SELECT k.id, k.project FROM pages p JOIN knowledge k ON k.id = p.knowledge_id WHERE p.id = ?`)
    .get(pageId) as { id: number; project: string | null };
  if (to.project === from.project) return;
  const refs = pageRefs(db, "page_id = ?", pageId);
  if (refs.length === 0) return;
  const fromId = projectIdOf(db, from.project);
  const toId = projectIdOf(db, to.project, { register: true });
  if (fromId !== null && toId !== null) {
    carry(db, refs, { projectId: fromId, knowledgeId: from.knowledgeId }, { projectId: toId, knowledgeId: to.id });
  } else if (toId !== null) {
    placeMissing(db, toId, refs, () => documentFolder(db, toId, to.id));
  }
  for (const id of [fromId, toId]) if (id !== null) emitEvent({ type: "file-changed", project_id: id });
}

/** After a document's project changed. Its old folders are then released, as if
 *  the document had been deleted there. */
export function carryDocumentFiles(db: Db, knowledgeId: number): void {
  const toName = db.prepare(`SELECT project FROM knowledge WHERE id = ?`).pluck().get(knowledgeId) as string | null;
  const toId = projectIdOf(db, toName, { register: true });
  const refs = pageRefs(db, "page_id IN (SELECT id FROM pages WHERE knowledge_id = ?)", knowledgeId);
  const left = documentFolders(db, knowledgeId).filter((f) => f.project_id !== toId);
  for (const folder of left) {
    if (toId !== null) {
      carry(db, refs, { projectId: folder.project_id, knowledgeId }, { projectId: toId, knowledgeId });
    }
    releaseFolder(db, folder);
    emitEvent({ type: "file-changed", project_id: folder.project_id });
  }
  if (toId === null) return;
  const added = placeMissing(db, toId, refs, () => documentFolder(db, toId, knowledgeId));
  if (added > 0 || left.length > 0) emitEvent({ type: "file-changed", project_id: toId });
}

/** Keep a document's folder named after its title. */
export function renameDocumentFolders(db: Db, knowledgeId: number): void {
  const title = db.prepare(`SELECT title FROM knowledge WHERE id = ?`).pluck().get(knowledgeId) as string | undefined;
  if (title === undefined) return;
  const wanted = documentFolderName(knowledgeId, title);
  for (const folder of documentFolders(db, knowledgeId)) {
    if (folder.name === wanted) continue;
    db.prepare(`UPDATE file_folders SET name = ? WHERE id = ?`).run(
      freeFolderName(db, folder.project_id, folder.parent_id, wanted, { exceptId: folder.id }),
      folder.id,
    );
    emitEvent({ type: "file-changed", project_id: folder.project_id });
  }
}

/** Before a document is deleted, while its folder can still be found by its id. */
export function releaseDocumentFolders(db: Db, knowledgeId: number): void {
  for (const folder of documentFolders(db, knowledgeId)) {
    releaseFolder(db, folder);
    emitEvent({ type: "file-changed", project_id: folder.project_id });
  }
}

/**
 * Bring the tables in line with the documents. Runs whenever a PageStore opens:
 * the first time it files everything written before this feature, and later it
 * repairs what an older build did to the same database after a rollback. When
 * nothing is behind it costs a few indexed queries.
 */
export function repairProjectFiles(db: Db, readPage: (pageId: number, knowledgeId: number) => string): void {
  db.transaction(() => {
    const stale = db
      .prepare(`SELECT id, knowledge_id FROM pages WHERE assets_version IS NOT version`)
      .all() as { id: number; knowledge_id: number }[];
    for (const page of stale) writePageAssets(db, page.id, assetRefs(readPage(page.id, page.knowledge_id)));

    dropEntriesWithoutBytes(db);

    const moved = db
      .prepare(
        `SELECT DISTINCT k.id FROM file_folders f
         JOIN projects p ON p.id = f.project_id
         JOIN knowledge k ON k.id = f.knowledge_id
         WHERE f.role = 'document' AND k.project IS NOT p.name`,
      )
      .pluck()
      .all() as number[];
    for (const id of moved) carryDocumentFiles(db, id);

    const before = db.prepare(`SELECT COUNT(*) FROM project_files`).pluck().get() as number;
    fileUnheld(db);
    const after = db.prepare(`SELECT COUNT(*) FROM project_files`).pluck().get() as number;
    if (after > before) {
      // eslint-disable-next-line no-console
      console.log(`[wikikai] filed ${after - before} stored file(s) under their projects`);
    }

    const orphans = db
      .prepare(`SELECT id, project_id, parent_id, name FROM file_folders WHERE role = 'document' AND knowledge_id IS NULL`)
      .all() as DocumentFolderRow[];
    for (const folder of orphans) releaseFolder(db, folder);

    const emptied = db
      .prepare(
        `SELECT id, project_id FROM file_folders f
         WHERE role = 'document' AND NOT EXISTS (SELECT 1 FROM project_files p WHERE p.folder_id = f.id)`,
      )
      .all() as { id: number; project_id: number }[];
    for (const folder of emptied) dropEmptyDocumentFolders(db, folder.project_id, [folder.id]);

    const named = db
      .prepare(`SELECT DISTINCT knowledge_id FROM file_folders WHERE role = 'document'`)
      .pluck()
      .all() as number[];
    for (const id of named) renameDocumentFolders(db, id);
  })();
}

/** An older build's cleanup does not know about these tables, so it can delete
 *  bytes a project still lists. */
function dropEntriesWithoutBytes(db: Db): void {
  db.exec(
    `UPDATE project_files SET kind = CASE kind WHEN 'image' THEN 'file' ELSE 'image' END
     WHERE (kind = 'image' AND hash NOT IN (SELECT hash FROM images) AND hash IN (SELECT hash FROM files))
        OR (kind = 'file' AND hash NOT IN (SELECT hash FROM files) AND hash IN (SELECT hash FROM images));
     DELETE FROM project_files
     WHERE hash NOT IN (SELECT hash FROM images) AND hash NOT IN (SELECT hash FROM files);`,
  );
}

/** File everything documents and tasks mention that their project lacks. */
function fileUnheld(db: Db): void {
  const missing = db
    .prepare(
      `SELECT DISTINCT p.knowledge_id, k.project, a.kind, a.hash
       FROM page_assets a
       JOIN pages p ON p.id = a.page_id
       JOIN knowledge k ON k.id = p.knowledge_id
       WHERE k.project IS NOT NULL AND k.project <> ''
         AND NOT EXISTS (SELECT 1 FROM project_files f JOIN projects pr ON pr.id = f.project_id
                         WHERE pr.name = k.project AND f.hash = a.hash)
         AND a.hash IN (SELECT hash FROM images UNION SELECT hash FROM files)
       ORDER BY p.knowledge_id, p.position, a.rowid`,
    )
    .all() as (AssetRef & { knowledge_id: number; project: string })[];
  for (const { knowledge_id, project, ...ref } of missing) {
    const projectId = projectIdOf(db, project, { register: true });
    if (projectId === null) continue;
    placeMissing(db, projectId, [ref], () => documentFolder(db, projectId, knowledge_id), { backfill: true });
  }
  const tasks = db
    .prepare(
      `SELECT project_id, text FROM ${TASK_TEXTS}
       WHERE text LIKE '%/img/%' OR text LIKE '%/file/%' ORDER BY task_id`,
    )
    .all() as { project_id: number; text: string }[];
  for (const task of tasks) {
    placeMissing(db, task.project_id, assetRefs(task.text), () => null, { backfill: true });
  }
}
