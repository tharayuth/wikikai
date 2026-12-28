import type { Db } from "./db.js";
import { emitEvent } from "../lib/events.js";
import { TASK_TEXTS, assetRefs, placeLooseFiles, type AssetRef } from "./filePlacement.js";

/**
 * Who uses an app, and what happens to it when a document moves. Functions over
 * the database for the same reason as filePlacement.ts: the page and knowledge
 * stores call them. What people and agents do on purpose is in apps.ts.
 */

/** Links to our own apps, as `/app/12`. A link to another site is not one: its
 *  host comes right before the path. */
const APP_LINK = /(?<![\w.:-])\/app\/(\d{1,15})(?!\w)/g;

/** Every app `content` links to or shows by its path. */
export function appRefs(content: string): number[] {
  return [...new Set([...content.matchAll(APP_LINK)].map((m) => Number(m[1])))];
}

/** The start of our own full addresses, as in `https://wiki.example/app/12`, which
 *  is what "Copy link" gives. */
const ownAddress = new WeakMap<Db, RegExp>();

function refsIn(db: Db, content: string): number[] {
  const own = ownAddress.get(db);
  return appRefs(own ? content.replace(own, "") : content);
}

/** Called as the server opens, with the addresses it is reached at. */
export function setAppOrigins(db: Db, origins: readonly string[]): void {
  const hosts = origins.map((o) => o.replace(/^https?:\/\//i, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (hosts.length > 0) ownAddress.set(db, new RegExp(`https?://(?:${hosts.join("|")})(?=/app/\\d)`, "gi"));
  // Worked out again, since after a rollback an older build saves pages without it.
  db.transaction(() => {
    db.prepare(`DELETE FROM page_apps`).run();
    if (db.prepare(`SELECT 1 FROM apps LIMIT 1`).get()) linkPages(db, "/app/");
  })();
}

/** A page can name an app before there is one with that number. */
export function linkPagesTo(db: Db, appId: number): void {
  linkPages(db, `/app/${appId}`);
}

/** The search index holds every page as it was last saved. */
function linkPages(db: Db, text: string): void {
  const pages = db
    .prepare(`SELECT rowid AS id, content FROM pages_fts WHERE pages_fts MATCH ?`)
    .all(`content : "${text}"`) as { id: number; content: string }[];
  for (const page of pages) writePageApps(db, page.id, page.content);
}

function writePageApps(db: Db, pageId: number, content: string): void {
  // An id that is no app is ordinary text.
  const insert = db.prepare(`INSERT OR IGNORE INTO page_apps (page_id, app_id) SELECT ?, id FROM apps WHERE id = ?`);
  for (const id of refsIn(db, content)) insert.run(pageId, id);
}

export interface AppPageUse {
  page_id: number;
  page_title: string;
  knowledge_id: number;
  knowledge_title: string;
  archived: boolean;
}

export interface AppUses {
  /** Within the app's own project. */
  pages: AppPageUse[];
  tasks: { id: number; title: string }[];
  /** How many pages and tasks of other projects. Not named: whoever asks may
   *  not be allowed to see those projects. */
  elsewhere: number;
}

export const NO_USES: AppUses = { pages: [], tasks: [], elsewhere: 0 };

/** After a page is written: note which apps it shows. */
export function savePageApps(db: Db, pageId: number, content: string): void {
  db.transaction(() => {
    db.prepare(`DELETE FROM page_apps WHERE page_id = ?`).run(pageId);
    writePageApps(db, pageId, content);
  })();
}

/** A task shows an app in its texts, or has it among its links. */
const TASKS_WITH_APPS = `(
  SELECT task_id, project_id, title, text FROM ${TASK_TEXTS} WHERE text LIKE '%/app/%'
  UNION ALL
  SELECT t.id, t.project_id, t.title, l.url FROM task_links l JOIN tasks t ON t.id = l.task_id WHERE l.url LIKE '%/app/%'
)`;

/** Each task that uses an app, once per app. */
function taskUses(db: Db): { app_id: number; task_id: number; project_id: number; title: string }[] {
  const texts = db.prepare(`SELECT task_id, project_id, title, text FROM ${TASKS_WITH_APPS} ORDER BY task_id`).all() as {
    task_id: number;
    project_id: number;
    title: string;
    text: string;
  }[];
  const seen = new Set<string>();
  return texts.flatMap(({ text, ...task }) =>
    refsIn(db, text)
      .filter((appId) => !seen.has(`${appId}:${task.task_id}`) && seen.add(`${appId}:${task.task_id}`))
      .map((appId) => ({ app_id: appId, ...task })),
  );
}

/** Every task that shows the app, in any project. */
export function tasksShowing(db: Db, appId: number): { task_id: number; project_id: number }[] {
  return taskUses(db).filter((use) => use.app_id === appId);
}

/** Who uses each app of a project. An app nothing uses has no entry. */
export function appUses(db: Db, projectId: number): Map<number, AppUses> {
  const out = new Map<number, AppUses>();
  const of = (appId: number): AppUses => {
    const uses = out.get(appId) ?? { pages: [], tasks: [], elsewhere: 0 };
    out.set(appId, uses);
    return uses;
  };
  const pages = db
    .prepare(
      `SELECT u.app_id, p.id AS page_id, p.title AS page_title, k.id AS knowledge_id, k.title AS knowledge_title,
              p.archived_at IS NOT NULL AS archived, k.project IS pr.name AS here
       FROM apps a
       JOIN projects pr ON pr.id = a.project_id
       JOIN page_apps u ON u.app_id = a.id
       JOIN pages p ON p.id = u.page_id
       JOIN knowledge k ON k.id = p.knowledge_id
       WHERE a.project_id = ? ORDER BY k.id, p.position`,
    )
    .all(projectId) as (Omit<AppPageUse, "archived"> & { app_id: number; archived: number; here: number })[];
  for (const { app_id, here, archived, ...page } of pages) {
    if (here) of(app_id).pages.push({ ...page, archived: archived === 1 });
    else of(app_id).elsewhere++;
  }

  const apps = new Set(db.prepare(`SELECT id FROM apps WHERE project_id = ?`).pluck().all(projectId) as number[]);
  if (apps.size === 0) return out;
  for (const use of taskUses(db)) {
    if (!apps.has(use.app_id)) continue;
    if (use.project_id === projectId) of(use.app_id).tasks.push({ id: use.task_id, title: use.title });
    else of(use.app_id).elsewhere++;
  }
  return out;
}

/** Note the stored files an app's current version mentions, and list in its
 *  project those that are not there yet. */
export function saveAppAssets(db: Db, appId: number, projectId: number, text: string): void {
  db.prepare(`DELETE FROM app_assets WHERE app_id = ?`).run(appId);
  const insert = db.prepare(`INSERT INTO app_assets (app_id, kind, hash) VALUES (?, ?, ?)`);
  const refs = assetRefs(text);
  for (const ref of refs) insert.run(appId, ref.kind, ref.hash);
  placeLooseFiles(db, projectId, refs);
}

/**
 * After a page or a document moved to another project: an app of the old project
 * goes along when nothing outside the new project uses it. Returns the apps that
 * did. The document's files are carried next, and then `placeAppFiles` lists what
 * the apps still lack: before that, it would take the place of a file on its way.
 */
export function carryApps(db: Db, moved: { pageId: number } | { knowledgeId: number }, from: string | null): number[] {
  const [where, id] = "pageId" in moved ? (["p.id = ?", moved.pageId] as const) : (["k.id = ?", moved.knowledgeId] as const);
  const rows = db
    .prepare(
      `SELECT DISTINCT a.id, a.project_id, dest.id AS to_id FROM page_apps u
       JOIN pages p ON p.id = u.page_id
       JOIN knowledge k ON k.id = p.knowledge_id
       JOIN projects dest ON dest.name = k.project
       JOIN apps a ON a.id = u.app_id
       JOIN projects src ON src.id = a.project_id
       WHERE ${where} AND src.name = ? AND src.id <> dest.id`,
    )
    .all(id, from) as { id: number; project_id: number; to_id: number }[];
  if (rows.length === 0) return [];
  const [{ project_id: fromId, to_id: toId }] = rows;
  const pagesOutside = db
    .prepare(
      `SELECT DISTINCT u.app_id FROM page_apps u
       JOIN pages p ON p.id = u.page_id
       JOIN knowledge k ON k.id = p.knowledge_id
       WHERE k.project IS NOT (SELECT name FROM projects WHERE id = ?)`,
    )
    .pluck()
    .all(toId) as number[];
  const staying = new Set(pagesOutside);
  for (const use of taskUses(db)) if (use.project_id !== toId) staying.add(use.app_id);

  const going = rows.map((app) => app.id).filter((appId) => !staying.has(appId));
  const move = db.prepare(`UPDATE apps SET project_id = ?, folder_id = NULL WHERE id = ?`);
  for (const appId of going) move.run(toId, appId);
  if (going.length > 0) for (const projectId of [fromId, toId]) emitEvent({ type: "file-changed", project_id: projectId });
  return going;
}

/** List the stored files that apps show in their projects, where missing. */
export function placeAppFiles(db: Db, appIds: readonly number[]): void {
  for (const id of appIds) {
    const projectId = db.prepare(`SELECT project_id FROM apps WHERE id = ?`).pluck().get(id) as number;
    placeLooseFiles(db, projectId, db.prepare(`SELECT kind, hash FROM app_assets WHERE app_id = ?`).all(id) as AssetRef[]);
  }
}

/** Stored files that any kept version of any app mentions, so that restoring one
 *  finds them. */
export function appVersionRefs(db: Db, extract: (content: string) => Set<string>): Set<string> {
  const out = new Set<string>();
  const rows = db
    .prepare(
      `SELECT content FROM app_files
       WHERE instr(content, CAST('/img/' AS BLOB)) > 0 OR instr(content, CAST('/file/' AS BLOB)) > 0`,
    )
    .pluck()
    .iterate() as IterableIterator<Buffer>;
  for (const content of rows) for (const hash of extract(content.toString("utf8"))) out.add(hash);
  return out;
}
