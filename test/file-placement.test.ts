import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { withCallContext } from "../src/lib/callContext.js";
import { ActivityLogStore } from "../src/store/activityLog.js";
import { openDb, type Db } from "../src/store/db.js";
import { ProjectHasFilesError, cleanFileName, splitFileName } from "../src/store/filePlacement.js";
import { FileStore } from "../src/store/files.js";
import { ImageStore } from "../src/store/images.js";
import { KnowledgeStore } from "../src/store/knowledge.js";
import { sweepOrphanedAssets } from "../src/store/orphanGc.js";
import { PageStore } from "../src/store/pages.js";
import { TaskStore } from "../src/store/tasks.js";

describe("file placement", () => {
  let dir: string;
  let db: Db;
  let knowledge: KnowledgeStore;
  let pages: PageStore;
  let images: ImageStore;
  let files: FileStore;
  let tasks: TaskStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikikai-placement-"));
    db = openDb(":memory:");
    knowledge = new KnowledgeStore(db);
    pages = new PageStore(db, path.join(dir, "items"));
    images = new ImageStore(db, path.join(dir, "images"));
    files = new FileStore(db, path.join(dir, "files"));
    tasks = new TaskStore(db, new ActivityLogStore(db));
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const file = (text: string, name = `${text}.txt`) => files.add(Buffer.from(text), name);
  const png = (shade: number): Promise<Buffer> =>
    sharp({ create: { width: 4, height: 4, channels: 3, background: { r: shade, g: 0, b: 0 } } }).png().toBuffer();
  const doc = (project: string, title: string, content = "") => {
    const kid = knowledge.add({ title, project }).id;
    return { kid, pid: pages.add({ knowledge_id: kid, title: "P", content }).id };
  };
  const link = (f: { src: string }) => `[x](${f.src})`;
  const projectId = (name: string) => db.prepare(`SELECT id FROM projects WHERE name = ?`).pluck().get(name) as number;

  /** Every file of a project as `folder/name`, sorted. */
  const listing = (project: string): string[] => {
    const folders = db
      .prepare(`SELECT id, parent_id, name FROM file_folders`)
      .all() as { id: number; parent_id: number | null; name: string }[];
    const at = (id: number | null): string => {
      const folder = folders.find((f) => f.id === id);
      return folder ? `${at(folder.parent_id)}${folder.name}/` : "";
    };
    const rows = db
      .prepare(`SELECT folder_id, name FROM project_files WHERE project_id = ?`)
      .all(projectId(project)) as { folder_id: number | null; name: string }[];
    return rows.map((r) => at(r.folder_id) + r.name).sort();
  };
  const folderRows = (project: string) =>
    db
      .prepare(`SELECT name, role FROM file_folders WHERE project_id = ? ORDER BY id`)
      .all(projectId(project)) as { name: string; role: string | null }[];
  /** A person's own folder, with one file moved into it. */
  const fileAway = (project: string, hash: string, folder: string): void => {
    const id = Number(
      db
        .prepare(`INSERT INTO file_folders (project_id, name, created_at) VALUES (?, ?, 'now')`)
        .run(projectId(project), folder).lastInsertRowid,
    );
    db.prepare(`UPDATE project_files SET folder_id = ? WHERE project_id = ? AND hash = ?`).run(id, projectId(project), hash);
  };

  describe("names", () => {
    it("makes any text one safe path segment", () => {
      expect(cleanFileName("Login / Register\nscreen")).toBe("Login - Register screen");
      expect(cleanFileName("..")).toBe("file");
      expect(cleanFileName("  ")).toBe("file");
      expect(splitFileName("a.tar.gz")).toEqual({ stem: "a.tar", ext: ".gz" });
      expect(splitFileName(".env")).toEqual({ stem: ".env", ext: "" });
    });

    it("names an image from its filename, else its alt text, else its hash", async () => {
      const named = images.add(await png(1), "image/png", "Alt", "shot.png");
      const alt = images.add(await png(2), "image/png", "Version 2.0");
      const bare = images.add(await png(3), "image/png");
      const jpeg = images.add(await sharp(await png(4)).jpeg().toBuffer(), "image/jpeg", null, "photo.jpeg");
      const { kid } = doc("a", "Doc", [named, alt, bare, jpeg].map(link).join("\n"));
      expect(listing("a")).toEqual(
        ["shot.png", "Version 2.0.png", `image-${bare.hash.slice(0, 8)}.png`, "photo.jpeg"]
          .map((n) => `Documents/&${kid} Doc/${n}`)
          .sort(),
      );
    });

    it("numbers files that would share a name", async () => {
      const shots = [];
      for (let i = 10; i < 14; i++) shots.push(images.add(await png(i), "image/png", "Shot"));
      const { kid } = doc("a", "Doc", shots.map(link).join("\n"));
      expect(listing("a")).toEqual(
        ["Shot (2).png", "Shot (3).png", "Shot (4).png", "Shot.png"].map((n) => `Documents/&${kid} Doc/${n}`),
      );
    });
  });

  describe("saving", () => {
    it("files what a page mentions under its document, once", () => {
      const a = file("a");
      const { kid, pid } = doc("a", "Plan", link(a));
      expect(listing("a")).toEqual([`Documents/&${kid} Plan/a.txt`]);
      pages.update(pid, { content: `${link(a)} again ${link(a)}` });
      pages.append(pid, link(file("b")));
      expect(listing("a")).toEqual([`Documents/&${kid} Plan/a.txt`, `Documents/&${kid} Plan/b.txt`]);
    });

    it("keeps a file listed after the page drops it", () => {
      const a = file("a");
      const { kid, pid } = doc("a", "Plan", link(a));
      pages.update(pid, { content: "gone" });
      expect(listing("a")).toEqual([`Documents/&${kid} Plan/a.txt`]);
    });

    it("skips a link whose bytes are not stored", () => {
      doc("a", "Plan", `[x](/file/${"0".repeat(64)}.pdf) ![y](/img/${"1".repeat(64)}.png)`);
      expect(listing("a")).toEqual([]);
      expect(folderRows("a")).toEqual([]);
    });

    it("puts a task's files at the top level", () => {
      const a = file("a");
      const b = file("b");
      knowledge.registerProject("a");
      const t = tasks.add(projectId("a"), { title: "T", description: link(a) });
      tasks.edit(t.id, { expected_version: t.version, description: link(b) });
      expect(listing("a")).toEqual(["a.txt", "b.txt"]);
    });

    it("gives each project its own entry for the same content", () => {
      const a = file("a");
      const one = doc("a", "One", link(a));
      const two = doc("b", "Two", link(a));
      expect(listing("a")).toEqual([`Documents/&${one.kid} One/a.txt`]);
      expect(listing("b")).toEqual([`Documents/&${two.kid} Two/a.txt`]);
    });

    it("lists one content once when both pools hold it", async () => {
      const bytes = await png(7);
      const image = images.add(bytes, "image/png", "pic");
      const attached = files.add(bytes, "pic.png");
      expect(attached.hash).toBe(image.hash);
      const { kid } = doc("a", "Doc", `${link(image)} ${link(attached)}`);
      expect(listing("a")).toEqual([`Documents/&${kid} Doc/pic.png`]);
    });

    it("saves for a caller whose account is gone, naming no one as the adder", () => {
      const a = file("a");
      const { pid } = doc("a", "Doc");
      withCallContext({ source: "mcp", user_id: 999 }, () => pages.update(pid, { content: link(a) }));
      expect(pages.listRevisions(pid)).toHaveLength(2);
      expect(db.prepare(`SELECT hash, created_by FROM project_files`).all()).toEqual([{ hash: a.hash, created_by: null }]);
    });

    it("follows the document's title, whatever it contains", () => {
      const { kid } = doc("a", "Q1/Q2 plan", link(file("a")));
      expect(folderRows("a")[1].name).toBe(`&${kid} Q1-Q2 plan`);
      const long = "ก".repeat(250);
      knowledge.update(kid, { title: long });
      expect(folderRows("a")[1].name).toBe(`&${kid} ${long}`);
    });
  });

  describe("moving", () => {
    it("takes a page's files along from the document's own folder", () => {
      const a = file("a");
      const from = doc("a", "From", link(a));
      const to = doc("b", "To");
      pages.moveToKnowledge(from.pid, to.kid);
      expect(listing("a")).toEqual([]);
      expect(listing("b")).toEqual([`Documents/&${to.kid} To/a.txt`]);
    });

    it("leaves a file that something in the old project still uses", () => {
      const a = file("a");
      const from = doc("a", "From", link(a));
      const task = file("t");
      pages.append(from.pid, link(task));
      tasks.add(projectId("a"), { title: "T", description: link(task) });
      pages.add({ knowledge_id: from.kid, title: "Stays", content: link(a) });
      const to = doc("b", "To");
      pages.moveToKnowledge(from.pid, to.kid);
      expect(listing("a")).toEqual([`Documents/&${from.kid} From/a.txt`, `Documents/&${from.kid} From/t.txt`]);
      expect(listing("b")).toEqual([`Documents/&${to.kid} To/a.txt`, `Documents/&${to.kid} To/t.txt`]);
    });

    it("never takes a file out of a person's own folder", () => {
      const a = file("a");
      const from = doc("a", "From", link(a));
      fileAway("a", a.hash, "Mine");
      const to = doc("b", "To");
      pages.moveToKnowledge(from.pid, to.kid);
      expect(listing("a")).toEqual(["Mine/a.txt"]);
      expect(listing("b")).toEqual([`Documents/&${to.kid} To/a.txt`]);
    });

    it("changes nothing when the page stays in the project", () => {
      const from = doc("a", "From", link(file("a")));
      const to = doc("a", "To");
      pages.moveToKnowledge(from.pid, to.kid);
      expect(listing("a")).toEqual([`Documents/&${from.kid} From/a.txt`]);
    });

    it("drops the old document's folder when its last file leaves with the page", () => {
      const from = doc("a", "From", link(file("a")));
      pages.moveToKnowledge(from.pid, doc("b", "To").kid);
      expect(folderRows("a")).toEqual([]);
    });

    it("keeps the page readable when the move fails", () => {
      const from = doc("a", "From", link(file("a")));
      const to = doc("b", "To");
      fileAway("a", db.prepare(`SELECT hash FROM project_files`).pluck().get() as string, "Mine");
      db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON project_files BEGIN SELECT RAISE(ABORT, 'refused'); END`);
      expect(() => pages.moveToKnowledge(from.pid, to.kid)).toThrow(/refused/);
      expect(pages.get(from.pid)).toMatchObject({ knowledge_id: from.kid, content: expect.stringContaining("/file/") });
    });

    it("moves a document's files with it, and drops the emptied folder", () => {
      const { kid } = doc("a", "Doc", link(file("a")));
      knowledge.update(kid, { project: "b", title: "Renamed" });
      expect(listing("a")).toEqual([]);
      expect(folderRows("a")).toEqual([]);
      expect(listing("b")).toEqual([`Documents/&${kid} Renamed/a.txt`]);
    });

    it("unlocks the old folder of a moved document when an unused file is left in it", () => {
      const a = file("a");
      const { kid, pid } = doc("a", "Doc", link(a));
      pages.update(pid, { content: link(file("b")) });
      knowledge.update(kid, { project: "b" });
      expect(listing("a")).toEqual([`Documents/&${kid} Doc/a.txt`]);
      expect(folderRows("a")).toEqual([
        { name: "Documents", role: "documents" },
        { name: `&${kid} Doc`, role: null },
      ]);
      expect(listing("b")).toEqual([`Documents/&${kid} Doc/b.txt`]);
    });
  });

  describe("deleting", () => {
    const remove = (kid: number): void => {
      pages.purgeKnowledge(kid);
      knowledge.remove(kid);
    };

    it("unlocks a deleted document's folder and cuts its name to the limit", () => {
      const { kid } = doc("a", "x".repeat(200), link(file("a")));
      remove(kid);
      const [, folder] = folderRows("a");
      expect(folder.role).toBeNull();
      expect(folder.name).toHaveLength(100);
      expect(folder.name.startsWith(`&${kid} xxx`)).toBe(true);
    });

    it("drops the folder when it is empty", () => {
      const a = file("a");
      const { kid } = doc("a", "Doc", link(a));
      fileAway("a", a.hash, "Mine");
      remove(kid);
      expect(folderRows("a").map((f) => f.name)).toEqual(["Mine"]);
      expect(listing("a")).toEqual(["Mine/a.txt"]);
    });

    it("refuses to unregister a project that holds files, and allows empty folders", () => {
      const { kid } = doc("a", "Doc", link(file("a")));
      remove(kid);
      expect(() => knowledge.unregisterProject("a")).toThrow(ProjectHasFilesError);
      db.exec(`DELETE FROM project_files`);
      expect(knowledge.unregisterProject("a").removed).toBe(true);
      expect(db.prepare(`SELECT COUNT(*) FROM file_folders`).pluck().get()).toBe(0);
    });
  });

  describe("upgrade and repair", () => {
    const reopen = () => new PageStore(db, path.join(dir, "items"));
    /** The database as a build from before this feature left it. */
    const forget = (): void => {
      db.exec(`DELETE FROM project_files; DELETE FROM file_folders; DELETE FROM page_assets;
               UPDATE pages SET assets_version = NULL`);
    };
    const snapshot = () =>
      JSON.stringify([
        db.prepare(`SELECT * FROM project_files ORDER BY id`).all(),
        db.prepare(`SELECT * FROM file_folders ORDER BY id`).all(),
        db.prepare(`SELECT * FROM page_assets ORDER BY rowid`).all(),
      ]);

    it("files everything old documents and tasks mention, dated by the upload", () => {
      const a = file("a");
      const { kid } = doc("a", "Doc", link(a));
      const t = file("t");
      tasks.add(projectId("a"), { title: "T", description: link(t) });
      forget();
      db.prepare(`UPDATE files SET created_at = '2026-01-02T00:00:00.000Z' WHERE hash = ?`).run(a.hash);
      reopen();
      expect(listing("a")).toEqual([`Documents/&${kid} Doc/a.txt`, "t.txt"]);
      expect(db.prepare(`SELECT created_at FROM project_files WHERE hash = ?`).pluck().get(a.hash)).toBe(
        "2026-01-02T00:00:00.000Z",
      );
    });

    it("changes nothing the second time", () => {
      doc("a", "Doc", `${link(file("a"))} ${link(file("b"))}`);
      forget();
      reopen();
      const first = snapshot();
      reopen();
      expect(snapshot()).toBe(first);
    });

    it("reads a page again when an older build changed it", () => {
      const { kid, pid } = doc("a", "Doc", "none");
      const a = file("a");
      fs.writeFileSync(path.join(dir, "items", String(kid), `${pid}.md`), link(a));
      db.prepare(`UPDATE pages SET version = version + 1 WHERE id = ?`).run(pid);
      reopen();
      expect(listing("a")).toEqual([`Documents/&${kid} Doc/a.txt`]);
    });

    it("finishes a move, a rename and a deletion made by an older build", () => {
      const moved = doc("a", "Moved", link(file("a")));
      const renamed = doc("a", "Old", link(file("b")));
      const gone = doc("a", "Gone", link(file("c")));
      knowledge.registerProject("b");
      db.prepare(`UPDATE knowledge SET project = 'b' WHERE id = ?`).run(moved.kid);
      db.prepare(`UPDATE knowledge SET title = 'New' WHERE id = ?`).run(renamed.kid);
      db.prepare(`DELETE FROM knowledge WHERE id = ?`).run(gone.kid);
      reopen();
      expect(listing("a")).toEqual([`Documents/&${gone.kid} Gone/c.txt`, `Documents/&${renamed.kid} New/b.txt`].sort());
      expect(listing("b")).toEqual([`Documents/&${moved.kid} Moved/a.txt`]);
      expect(folderRows("a").filter((f) => f.role === null).map((f) => f.name)).toEqual([`&${gone.kid} Gone`]);
    });

    it("drops entries whose bytes an older build cleaned up", () => {
      const a = file("a");
      const { pid } = doc("a", "Doc", link(a));
      pages.update(pid, { content: "gone" });
      files.remove(a.hash);
      reopen();
      expect(listing("a")).toEqual([]);
      expect(folderRows("a")).toEqual([]);
    });
  });

  describe("cleanup", () => {
    it("spares a file a project holds and removes one nobody holds", () => {
      const held = file("held");
      const { pid } = doc("a", "Doc", link(held));
      pages.update(pid, { content: "gone" });
      db.exec(`DELETE FROM page_revisions`);
      const loose = file("loose");
      db.exec(`UPDATE files SET orphaned_at = '2020-01-01T00:00:00.000Z'`);
      const sweep = () => sweepOrphanedAssets({ db, pages, images, files });
      expect(sweep().removed_files).toBe(1);
      expect(files.get(loose.hash)).toBeNull();
      expect(files.get(held.hash)).not.toBeNull();

      db.exec(`DELETE FROM project_files; UPDATE files SET orphaned_at = '2020-01-01T00:00:00.000Z'`);
      expect(sweep().removed_files).toBe(1);
      expect(files.get(held.hash)).toBeNull();
    });
  });
});
