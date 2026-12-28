import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withCallContext } from "../src/lib/callContext.js";
import { onEvent, type WikikaiEvent } from "../src/lib/events.js";
import { ActivityLogStore } from "../src/store/activityLog.js";
import { openDb, type Db } from "../src/store/db.js";
import { FileStore } from "../src/store/files.js";
import { ImageStore } from "../src/store/images.js";
import { KnowledgeStore } from "../src/store/knowledge.js";
import { ORPHAN_GRACE_MS, sweepOrphanedAssets } from "../src/store/orphanGc.js";
import { PageStore } from "../src/store/pages.js";
import { FileConflictError, ProjectFileStore } from "../src/store/projectFiles.js";
import { TaskStore, type Task } from "../src/store/tasks.js";
import { UserStore, type User } from "../src/store/users.js";

describe("task comments", () => {
  let dir: string;
  let dbPath: string;
  let db: Db;
  let tasks: TaskStore;
  let log: ActivityLogStore;
  let users: UserStore;
  let alice: User;
  let project: number;
  let task: Task;

  const as = <T>(source: "mcp" | "web", fn: () => T): T => withCallContext({ source, user_id: alice.id }, fn);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikikai-comments-"));
    dbPath = path.join(dir, "index.db");
    db = openDb(dbPath);
    users = new UserStore(db);
    alice = users.create({ email: "alice@x.test", password: "x", display_name: "Alice" });
    new KnowledgeStore(db).registerProject("a");
    log = new ActivityLogStore(db);
    tasks = new TaskStore(db, log);
    project = tasks.ensureProject("a").id;
    task = tasks.add(project, { title: "Fix it" });
  });
  afterEach(() => {
    vi.useRealTimers();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps them in order, saying who wrote each and whether an agent did", () => {
    as("web", () => tasks.comments.add(task.id, "  First\r\nline  "));
    as("mcp", () => tasks.comments.add(task.id, "Second"));
    const [first, second] = tasks.comments.list(task.id);
    expect(first).toMatchObject({
      task_id: task.id, body: "First\nline", ai: false, author: { id: alice.id, display_name: "Alice" }, edited_at: null,
    });
    expect(second).toMatchObject({ body: "Second", ai: true });
    expect(tasks.comments.list(task.id, 1).map((c) => c.body)).toEqual(["Second"]);
    expect(tasks.get(task.id)?.comment_count).toBe(2);
    expect(tasks.list(project)[0].comment_count).toBe(2);
  });

  it("never makes someone else's edit of the task stale", () => {
    as("mcp", () => tasks.comments.add(task.id, "News"));
    const after = tasks.edit(task.id, { expected_version: task.version, title: "Fix it now" });
    expect(after).toMatchObject({ title: "Fix it now", comment_count: 1 });
  });

  it("marks a changed comment as edited, and writes nothing for the same text", () => {
    const c = as("web", () => tasks.comments.add(task.id, "One"));
    const logged = () => (db.prepare(`SELECT COUNT(*) AS n FROM activity_log WHERE target = 'task_comment'`).get() as { n: number }).n;
    expect(tasks.comments.edit(c.id, " One ").edited_at).toBeNull();
    expect(logged()).toBe(1);
    expect(tasks.comments.edit(c.id, "Two")).toMatchObject({ body: "Two", edited_at: expect.any(String), author: c.author });
    expect(logged()).toBe(2);
  });

  it("refuses an empty or oversized one, and one on a task that is gone", () => {
    expect(() => tasks.comments.add(task.id, " \n ")).toThrow(/needs some text/);
    expect(() => tasks.comments.add(task.id, "x".repeat(20_001))).toThrow(/20000/);
    expect(() => tasks.comments.add(999, "x")).toThrow(/task 999 not found/);
    expect(() => tasks.comments.edit(999, "x")).toThrow(/comment 999 not found/);
    expect(() => tasks.comments.remove(999)).toThrow(/comment 999 not found/);
  });

  it("keeps a comment whose author is gone, or was never known", () => {
    const c = as("web", () => tasks.comments.add(task.id, "Stays"));
    db.prepare(`DELETE FROM users WHERE id = ?`).run(alice.id);
    expect(tasks.comments.get(c.id)).toMatchObject({ body: "Stays", author: null });
    const ghost = withCallContext({ source: "mcp", user_id: 4242 }, () => tasks.comments.add(task.id, "From an old id"));
    expect(ghost).toMatchObject({ ai: true, author: null });
  });

  it("goes with its task, and announces each change on that task", () => {
    const events: WikikaiEvent[] = [];
    const off = onEvent((e) => void (e.type === "task-changed" && events.push(e)));
    const c = tasks.comments.add(task.id, "One");
    tasks.comments.edit(c.id, "Two");
    tasks.comments.remove(c.id);
    off();
    expect(events).toEqual(Array(3).fill({ type: "task-changed", project_id: project, task_id: task.id }));
    expect(db.prepare(`SELECT action, task_id, task_title FROM activity_log WHERE target = 'task_comment' ORDER BY id`).all())
      .toEqual(["add", "edit", "delete"].map((action) => ({ action, task_id: task.id, task_title: "Fix it" })));

    tasks.comments.add(task.id, "Left behind?");
    tasks.edit(task.id, { expected_version: task.version, archived: true });
    tasks.remove(task.id);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM task_comments`).get()).toEqual({ n: 0 });
  });

  it("is found by search through its task", () => {
    tasks.add(project, { title: "Other" });
    tasks.comments.add(task.id, "Nothing here");
    tasks.comments.add(task.id, "The zeppelin leaks");
    const found = tasks.searchRanked("zeppelin", { projectIds: [project] });
    expect(found.map((t) => t.id)).toEqual([task.id]);
    expect(found[0].snippet).toContain("zeppelin");
  });

  describe("with a file in it", () => {
    let files: FileStore;
    let images: ImageStore;
    let pages: PageStore;
    let store: ProjectFileStore;
    let src: string;
    let hash: string;

    beforeEach(() => {
      files = new FileStore(db, path.join(dir, "files"));
      images = new ImageStore(db, path.join(dir, "images"));
      pages = new PageStore(db, path.join(dir, "items"));
      store = new ProjectFileStore(db, log);
      const stored = files.add(Buffer.from("log"), "crash.log");
      hash = stored.hash;
      src = `/file/${hash}.log`;
    });
    const held = () => db.prepare(`SELECT id, name FROM project_files WHERE project_id = ? AND hash = ?`).get(project, hash) as
      | { id: number; name: string }
      | undefined;
    const later = () => new Date(Date.now() + 2 * ORPHAN_GRACE_MS);

    it("files it in the project and counts as using it", () => {
      const quiet = tasks.comments.add(task.id, "No file yet");
      expect(held()).toBeUndefined();
      const c = tasks.comments.edit(quiet.id, `See [crash](${src})`);
      tasks.comments.add(task.id, `Again: ${src}`);
      const { id } = held()!;
      expect(store.info(id).used_in.tasks).toEqual([{ id: task.id, title: "Fix it" }]);
      expect(store.tree(project).files[0].used_by.tasks).toEqual([task.id]);
      expect(() => store.remove(id)).toThrow(FileConflictError);
      tasks.comments.remove(c.id);
      expect(() => store.remove(id)).toThrow(/T\d+ Fix it/);
      tasks.comments.remove(tasks.comments.list(task.id)[0].id);
      store.remove(id);
      expect(held()).toBeUndefined();
    });

    it("keeps the bytes through the cleanup even if the project's entry is lost", () => {
      const c = tasks.comments.add(task.id, `See ${src}`);
      db.prepare(`DELETE FROM project_files`).run();
      const sweep = (now?: Date) => sweepOrphanedAssets({ db, pages, images, files, now });
      sweep();
      expect(sweep(later()).removed_files).toBe(0);
      tasks.comments.remove(c.id);
      sweep();
      expect(sweep(later()).removed_files).toBe(1);
    });

    it("is filed again when the server starts", () => {
      tasks.comments.add(task.id, `See ${src}`);
      db.prepare(`DELETE FROM project_files`).run();
      db.close();
      db = openDb(dbPath);
      new PageStore(db, path.join(dir, "items"));
      expect(held()).toBeDefined();
    });
  });
});
