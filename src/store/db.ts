import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.join(here, "schema.sql");

export type Db = Database.Database;

/** The module a project gets before anyone has made one. */
export const DEFAULT_MODULE_NAME = "General";

export function openDb(dbPath: string): Db {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  const schema = fs.readFileSync(schemaPath, "utf8");
  db.exec(schema);
  // ─── Lightweight in-place migrations ───
  // SQLite < 3.35 has no `ADD COLUMN IF NOT EXISTS`; use PRAGMA to check first.
  if (!hasColumn(db, "knowledge", "tokens_used")) {
    db.exec(`ALTER TABLE knowledge ADD COLUMN tokens_used INTEGER`);
  }
  if (!hasColumn(db, "activity_log", "user_id")) {
    db.exec(
      `ALTER TABLE activity_log ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL`,
    );
  }
  for (const [column, type] of [
    ["project_id", "INTEGER"],
    ["task_id", "INTEGER"],
    ["task_title", "TEXT"],
  ] as const) {
    if (!hasColumn(db, "activity_log", column)) {
      // Board-task rows have no document or page to hang off. Not foreign
      // keys: a log row outlives its target.
      db.exec(`ALTER TABLE activity_log ADD COLUMN ${column} ${type}`);
    }
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_activity_log_project ON activity_log(project_id, created_at DESC)`,
  );
  if (!hasColumn(db, "users", "mcp_token")) {
    // Per-user MCP API token. Nullable for legacy rows; populated on
    // create + regenerate. UNIQUE so a stale token can't accidentally
    // shadow another user. NULL means "no token issued yet" — the
    // server falls back to the legacy WIKIKAI_TOKEN env var for those.
    db.exec(`ALTER TABLE users ADD COLUMN mcp_token TEXT`);
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_mcp_token ON users(mcp_token) WHERE mcp_token IS NOT NULL`,
    );
  }
  if (!hasColumn(db, "projects", "id")) {
    migrateProjectsAddId(db);
  }
  if (!hasColumn(db, "projects", "icon")) {
    // After the id migration, which rebuilds the table without this column.
    db.exec(`ALTER TABLE projects ADD COLUMN icon TEXT`);
  }
  if (!hasColumn(db, "tasks", "module_id")) {
    // Nullable in SQL only: SQLite cannot add a NOT NULL foreign key to an
    // existing table. TaskStore and the backfill below guarantee a value.
    db.exec(`ALTER TABLE tasks ADD COLUMN module_id INTEGER REFERENCES task_modules(id) ON DELETE RESTRICT`);
  }
  if (!hasColumn(db, "tasks", "column_id")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN column_id INTEGER REFERENCES task_columns(id) ON DELETE SET NULL`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_tasks_column ON tasks(module_id, status, column_id, position)`);
  if (!hasColumn(db, "tasks", "milestone_id")) {
    db.exec(`ALTER TABLE tasks ADD COLUMN milestone_id INTEGER REFERENCES milestones(id) ON DELETE SET NULL`);
  }
  if (!hasColumn(db, "task_modules", "instructions")) {
    db.exec(`ALTER TABLE task_modules ADD COLUMN instructions TEXT NOT NULL DEFAULT ''`);
  }
  if (!hasColumn(db, "task_modules", "instructions_version")) {
    db.exec(`ALTER TABLE task_modules ADD COLUMN instructions_version INTEGER NOT NULL DEFAULT 0`);
  }
  backfillTaskPlacement(db);
  if (!hasColumn(db, "pages", "archived_at")) {
    // Soft-archive flag for pages. NULL = active; ISO timestamp = archived.
    // Archived pages are hidden from the sidebar + search by default but
    // never deleted.
    db.exec(`ALTER TABLE pages ADD COLUMN archived_at TEXT`);
  }
  if (!hasColumn(db, "knowledge", "share_token")) {
    // Public read-only share link. NULL = not shared; non-null = capability
    // token in the /share/<token> URL.
    db.exec(`ALTER TABLE knowledge ADD COLUMN share_token TEXT`);
  }
  if (!hasColumn(db, "knowledge", "share_protected")) {
    // 0 = anyone with the share link reads it; 1 = the link first asks for
    // one of the knowledge's `share_users` credentials.
    db.exec(
      `ALTER TABLE knowledge ADD COLUMN share_protected INTEGER NOT NULL DEFAULT 0`,
    );
  }
  for (const table of ["images", "files"] as const) {
    if (!hasColumn(db, table, "orphaned_at")) {
      // Deferred asset GC: NULL = referenced by a live page; ISO timestamp =
      // when it was last seen losing its final reference. See orphanGc.ts.
      db.exec(`ALTER TABLE ${table} ADD COLUMN orphaned_at TEXT`);
    }
  }
  if (!hasColumn(db, "images", "name")) {
    db.exec(`ALTER TABLE images ADD COLUMN name TEXT`);
  }
  if (!hasColumn(db, "pages", "assets_version")) {
    // NULL, or behind `version`, means PageStore still has to read the page for
    // the files it mentions. An older build bumps `version` alone, so its edits
    // are picked up after a rollback.
    db.exec(`ALTER TABLE pages ADD COLUMN assets_version INTEGER`);
  }
  // Unique index lives here (not in schema.sql) so it runs AFTER the column
  // exists on BOTH fresh DBs (column from CREATE TABLE) and legacy DBs (column
  // from the ALTER above). NULLs are distinct in SQLite, so un-shared rows
  // coexist; UNIQUE only guards against token collisions.
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_k_share ON knowledge(share_token)`,
  );
  const ghosts = purgeOrphanFtsRows(db);
  if (ghosts > 0) {
    // eslint-disable-next-line no-console
    console.log(
      `[wikikai] purged ${ghosts} orphan pages_fts row(s) left by deleted knowledge`,
    );
  }
  return db;
}

/**
 * Delete `pages_fts` rows whose page no longer exists, and report how many
 * went. Deleting a knowledge cascades its `pages` rows, but `pages_fts` is a
 * virtual table and cannot be a foreign-key target, so before the fix in
 * `PageStore.purgeKnowledge` those index rows were stranded. They never
 * surface as results — the search JOIN drops them — but they do count toward
 * the collection statistics bm25 uses, which quietly skews every ranking.
 *
 * Runs on every open. The guard is a pair of counts so the (scanning) delete
 * only runs on a database that actually drifted; a healthy one pays two cheap
 * counts and nothing else.
 */
export function purgeOrphanFtsRows(db: Db): number {
  const { fts, pages } = db
    .prepare(
      `SELECT (SELECT count(*) FROM pages_fts) AS fts,
              (SELECT count(*) FROM pages)     AS pages`,
    )
    .get() as { fts: number; pages: number };
  if (fts === pages) return 0;
  const info = db
    .prepare(`DELETE FROM pages_fts WHERE rowid NOT IN (SELECT id FROM pages)`)
    .run();
  return Number(info.changes ?? 0);
}

/**
 * Put tasks with no module into their project's first module, and drop a column
 * that no longer matches its task. Runs on every open, not just once, because a
 * build from before modules can still open this database after a rollback: it
 * inserts tasks with no module and changes status without clearing `column_id`.
 * Positions stay as they are, since these tasks all land in one module's locked
 * columns.
 */
function backfillTaskPlacement(db: Database.Database): void {
  db.transaction(() => {
    const projects = db
      .prepare(`SELECT DISTINCT project_id FROM tasks WHERE module_id IS NULL`)
      .all() as { project_id: number }[];
    for (const { project_id } of projects) {
      const first = db
        .prepare(`SELECT id FROM task_modules WHERE project_id = ? ORDER BY position, id LIMIT 1`)
        .get(project_id) as { id: number } | undefined;
      const moduleId =
        first?.id ??
        Number(
          db
            .prepare(`INSERT INTO task_modules (project_id, name, position, created_at) VALUES (?, ?, 1, ?)`)
            .run(project_id, DEFAULT_MODULE_NAME, new Date().toISOString()).lastInsertRowid,
        );
      db.prepare(`UPDATE tasks SET module_id = ? WHERE project_id = ? AND module_id IS NULL`).run(
        moduleId,
        project_id,
      );
    }
    db.exec(
      `UPDATE tasks SET column_id = NULL
       WHERE column_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM task_columns c
                         WHERE c.id = tasks.column_id
                           AND c.status = tasks.status
                           AND c.module_id = tasks.module_id)`,
    );
  })();
}

/**
 * Give `projects` a stable auto-increment `id`.
 *
 * The legacy table had `name TEXT PRIMARY KEY` and no id. SQLite can't
 * `ALTER TABLE ADD COLUMN` an `INTEGER PRIMARY KEY AUTOINCREMENT`, so we
 * rebuild the table. `name` stays UNIQUE, so the `project_permissions`
 * FK (which references `projects(name)`) survives untouched — we still
 * disable FK enforcement during the swap and verify afterwards.
 *
 * Before rebuilding we backfill the registry from every distinct
 * `knowledge.project`, so projects that only existed implicitly (via a
 * knowledge row) also get an id and become filterable by `?projects=`.
 */
function migrateProjectsAddId(db: Database.Database): void {
  const fkWasOn = (db.pragma("foreign_keys", { simple: true }) as number) === 1;
  if (fkWasOn) db.pragma("foreign_keys = OFF");
  try {
    db.exec("BEGIN");
    // 1) Backfill: every project name referenced by knowledge gets a row.
    db.exec(`
      INSERT OR IGNORE INTO projects (name, created_at)
      SELECT DISTINCT project, COALESCE(MIN(created_at), datetime('now'))
      FROM knowledge
      WHERE project IS NOT NULL AND project <> ''
      GROUP BY project
    `);
    // 2) Rebuild with an auto-increment id, preserving creation order so
    //    ids read chronologically.
    db.exec(`
      CREATE TABLE projects_new (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        name        TEXT NOT NULL UNIQUE,
        created_at  TEXT NOT NULL
      )
    `);
    db.exec(`
      INSERT INTO projects_new (name, created_at)
      SELECT name, created_at FROM projects ORDER BY created_at, name
    `);
    db.exec("DROP TABLE projects");
    db.exec("ALTER TABLE projects_new RENAME TO projects");
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    if (fkWasOn) db.pragma("foreign_keys = ON");
    throw e;
  }
  if (fkWasOn) db.pragma("foreign_keys = ON");
  // FK integrity must still hold: every project_permissions.project_name
  // should match a surviving projects.name.
  const violations = db.pragma("foreign_key_check") as unknown[];
  if (violations.length > 0) {
    throw new Error(
      `projects id migration broke foreign keys: ${JSON.stringify(violations)}`,
    );
  }
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((r) => r.name === column);
}
