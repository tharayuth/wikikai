import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ActivityLogStore } from "../src/store/activityLog.js";
import { openDb, type Db } from "../src/store/db.js";
import { FileStore } from "../src/store/files.js";
import { ImageStore } from "../src/store/images.js";
import { KnowledgeStore } from "../src/store/knowledge.js";
import { PageStore } from "../src/store/pages.js";
import { FileConflictError, FileNotFoundError, ProjectFileStore, fileTypeOf } from "../src/store/projectFiles.js";
import { TaskStore } from "../src/store/tasks.js";

describe("ProjectFileStore", () => {
  let dir: string;
  let db: Db;
  let knowledge: KnowledgeStore;
  let pages: PageStore;
  let files: FileStore;
  let tasks: TaskStore;
  let store: ProjectFileStore;
  let a: number;
  let b: number;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikikai-project-files-"));
    db = openDb(":memory:");
    knowledge = new KnowledgeStore(db);
    pages = new PageStore(db, path.join(dir, "items"));
    new ImageStore(db, path.join(dir, "images"));
    files = new FileStore(db, path.join(dir, "files"));
    const log = new ActivityLogStore(db);
    tasks = new TaskStore(db, log);
    store = new ProjectFileStore(db, log);
    knowledge.registerProject("a");
    knowledge.registerProject("b");
    a = tasks.ensureProject("a").id;
    b = tasks.ensureProject("b").id;
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const put = (text: string, opts: { name?: string; folder?: string; project?: number } = {}) => {
    const project = opts.project ?? a;
    const stored = files.add(Buffer.from(text), opts.name ?? `${text}.txt`);
    return store.put(project, {
      kind: "file",
      hash: stored.hash,
      name: opts.name,
      folderId: opts.folder ? store.folderAt(project, opts.folder, { create: true }) : null,
    });
  };
  const docWith = (project: string, title: string, src: string) => {
    const kid = knowledge.add({ title, project }).id;
    return { kid, pid: pages.add({ knowledge_id: kid, title: "Page", content: `[x](${src})` }).id };
  };
  const folderNamed = (name: string) => store.tree(a).folders.find((f) => f.name === name)!;

  it("tells file types apart by pool, extension and mime", () => {
    expect(fileTypeOf("image", "png", "image/png")).toBe("image");
    expect(fileTypeOf("file", "svg", "image/svg+xml")).toBe("image");
    expect(fileTypeOf("file", "mov", "application/octet-stream")).toBe("video");
    expect(fileTypeOf("file", "pdf", "application/pdf")).toBe("pdf");
    expect(fileTypeOf("file", "mp3", "audio/mpeg")).toBe("other");
  });

  it("puts a file in a nested folder, making the folders", () => {
    const { file, existing } = put("slip", { name: "slip.pdf", folder: "payment/2026" });
    expect(existing).toBe(false);
    expect(file).toMatchObject({ path: "payment/2026/slip.pdf", type: "pdf", size_bytes: 4, used_by: { documents: [], tasks: [] } });
    expect(file.storage_path).toMatch(/^files\/[a-f0-9]{2}\/[a-f0-9]{64}\.pdf$/);
    expect(put("other", { folder: "PAYMENT/2026" }).file.path).toBe("payment/2026/other.txt");
    expect(store.tree(a).folders).toHaveLength(2);
  });

  it("answers a second upload of the same content with the place it already has", () => {
    put("same", { name: "first.txt", folder: "one" });
    const again = put("same", { name: "second.txt", folder: "two" });
    expect(again.existing).toBe(true);
    expect(again.file.path).toBe("one/first.txt");
    expect(put("same", { project: b }).existing).toBe(false);
  });

  it("adds up sizes by type and by use", () => {
    const pdf = put("12345", { name: "a.pdf" }).file;
    put("123", { name: "b.mp4" });
    docWith("a", "Doc", pdf.src);
    const { totals } = store.tree(a);
    expect(totals).toMatchObject({ count: 2, bytes: 8, unused: { count: 1, bytes: 3 } });
    expect(totals.by_type).toMatchObject({ pdf: { count: 1, bytes: 5 }, video: { count: 1, bytes: 3 }, image: { count: 0, bytes: 0 } });
    expect(store.counts()).toEqual(new Map([[a, 2]]));
  });

  describe("renaming and moving", () => {
    it("keeps the extension", () => {
      const { file } = put("x", { name: "report.pdf" });
      expect(store.edit(file.id, { name: "summary" }).name).toBe("summary.pdf");
      expect(store.edit(file.id, { name: "final.PDF" }).name).toBe("final.pdf");
      expect(store.edit(file.id, { name: "notes.docx" }).name).toBe("notes.docx.pdf");
      expect(() => store.edit(file.id, { name: ".pdf" })).toThrow(/needs a name/);
      expect(() => store.edit(file.id, { name: "a/b" })).toThrow(/not a valid name/);
    });

    it("numbers a name the target folder already has", () => {
      put("one", { name: "a.txt", folder: "in" });
      const { file } = put("two", { name: "A.txt" });
      expect(store.edit(file.id, { folder_id: folderNamed("in").id }).path).toBe("in/A (2).txt");
      expect(store.edit(file.id, { name: "A (2).txt" }).name).toBe("A (2).txt");
    });

    it("moves in and out of a document's folder, but not into Documents itself", () => {
      const used = put("used").file;
      const { kid, pid } = docWith("a", "Doc", used.src);
      pages.append(pid, `[y](${files.add(Buffer.from("y"), "y.txt").src})`);
      const own = folderNamed(`&${kid} Doc`);
      expect(store.edit(used.id, { folder_id: own.id }).path).toBe(`Documents/&${kid} Doc/used.txt`);
      expect(store.edit(used.id, { folder_id: null }).path).toBe("used.txt");
      expect(() => store.edit(used.id, { folder_id: folderNamed("Documents").id })).toThrow(FileConflictError);
    });

    it("treats another project's folder as missing", () => {
      const { file } = put("x");
      put("y", { project: b, folder: "theirs" });
      const theirs = store.tree(b).folders[0].id;
      expect(() => store.edit(file.id, { folder_id: theirs })).toThrow(FileNotFoundError);
      expect(() => store.addFolder(a, theirs, "x")).toThrow(FileNotFoundError);
    });
  });

  it("drops a document's folder when its last file is moved out", () => {
    docWith("a", "Doc", files.add(Buffer.from("x"), "x.txt").src);
    const { file } = put("other");
    store.edit(store.tree(a).files.find((f) => f.name === "x.txt")!.id, { folder_id: null });
    expect(store.tree(a).folders).toEqual([]);
    expect(store.edit(file.id, { name: "still here" }).path).toBe("still here.txt");
  });

  describe("folders", () => {
    it("checks names", () => {
      store.addFolder(a, null, " Slips ");
      expect(() => store.addFolder(a, null, "slips")).toThrow(/already a folder named "Slips"/);
      for (const bad of ["", "  ", "x".repeat(101), "a/b", "..", "a\u0000b"]) {
        expect(() => store.addFolder(a, null, bad), JSON.stringify(bad)).toThrow();
      }
      expect(store.addFolder(a, folderNamed("Slips").id, "slips").name).toBe("slips");
    });

    it("keeps the name Documents for the locked folder", () => {
      expect(() => store.addFolder(a, null, "documents")).toThrow(/kept for files from documents/);
      const mine = store.addFolder(a, null, "Mine");
      expect(() => store.editFolder(mine.id, { name: "Documents" })).toThrow(FileConflictError);
      expect(store.addFolder(a, mine.id, "Documents").name).toBe("Documents");
    });

    it("refuses to change locked folders or put folders in them", () => {
      const { kid } = docWith("a", "Doc", files.add(Buffer.from("x"), "x.txt").src);
      for (const folder of [folderNamed("Documents"), folderNamed(`&${kid} Doc`)]) {
        expect(folder.locked).toBe(true);
        expect(() => store.editFolder(folder.id, { name: "New" })).toThrow(FileConflictError);
        expect(() => store.editFolder(folder.id, { parent_id: null })).toThrow(FileConflictError);
        expect(() => store.removeFolder(folder.id)).toThrow(FileConflictError);
        expect(() => store.addFolder(a, folder.id, "Sub")).toThrow(FileConflictError);
      }
    });

    it("refuses to move a folder inside itself", () => {
      const deep = store.folderAt(a, "one/two/three", { create: true })!;
      const one = folderNamed("one").id;
      expect(() => store.editFolder(one, { parent_id: one })).toThrow(/inside itself/);
      expect(() => store.editFolder(one, { parent_id: deep })).toThrow(/inside itself/);
      expect(store.editFolder(deep, { parent_id: null }).parent_id).toBeNull();
    });

    it("checks an upload path without making anything", () => {
      const { kid } = docWith("a", "Doc", files.add(Buffer.from("x"), "x.txt").src);
      const before = store.tree(a).folders.length;
      store.checkFolderPath(a, "new/deeper");
      store.checkFolderPath(a, "");
      store.checkFolderPath(a, `Documents/&${kid} Doc`);
      expect(() => store.checkFolderPath(a, "Documents")).toThrow(FileConflictError);
      expect(() => store.checkFolderPath(a, "Documents/new")).toThrow(FileConflictError);
      expect(() => store.checkFolderPath(b, "Documents")).toThrow(FileConflictError);
      expect(() => store.checkFolderPath(a, "x".repeat(101))).toThrow();
      expect(store.tree(a).folders).toHaveLength(before);
    });
  });

  describe("deleting", () => {
    it("refuses a used file, naming the document and the task", () => {
      const { file } = put("x");
      const { kid } = docWith("a", "Checkout", file.src);
      const t = tasks.add(a, { title: "Fix it", description: `see ${file.src}` });
      expect(() => store.remove(file.id)).toThrow(`cannot delete "x.txt": used in &${kid} Checkout, T${t.id} Fix it`);
      expect(store.info(file.id).used_in).toMatchObject({
        pages: [{ knowledge_id: kid, page_title: "Page", archived: false }],
        tasks: [{ id: t.id, title: "Fix it" }],
      });
    });

    it("counts an archived page as use, and never mentions another project", () => {
      const { file } = put("x");
      const { pid } = docWith("a", "Doc", file.src);
      pages.setArchived(pid, true);
      expect(() => store.remove(file.id)).toThrow(/used in/);
      const other = put("y").file;
      docWith("b", "Secret plan", other.src);
      expect(store.info(other.id).used_in).toEqual({ pages: [], tasks: [], apps: [] });
      store.remove(other.id);
      expect(store.get(other.id)).toBeNull();
    });

    it("starts the cleanup clock only when no project holds the content", () => {
      const inA = put("x").file;
      const inB = put("x", { project: b }).file;
      const stamp = () => db.prepare(`SELECT orphaned_at FROM files`).pluck().get();
      store.remove(inA.id);
      expect(stamp()).toBeNull();
      store.remove(inB.id);
      expect(stamp()).not.toBeNull();
    });

    it("deletes a folder with its contents unless one of them is used", () => {
      put("free", { folder: "top/in" });
      const { file } = put("busy", { folder: "top/in" });
      const { kid, pid } = docWith("a", "Doc", file.src);
      const top = folderNamed("top").id;
      expect(() => store.removeFolder(top)).toThrow(`cannot delete the folder "top": used in &${kid} Doc`);
      pages.update(pid, { content: "gone" });
      store.removeFolder(top);
      expect(store.tree(a)).toMatchObject({ folders: [], files: [] });
    });

    it("drops a document's folder with its last file, since nobody else could", () => {
      const { pid } = docWith("a", "Doc", files.add(Buffer.from("x"), "x.txt").src);
      pages.update(pid, { content: "gone" });
      store.remove(store.tree(a).files[0].id);
      expect(store.tree(a).folders).toEqual([]);
    });
  });

  it("logs changes under the project", () => {
    const { file } = put("x", { folder: "in" });
    store.edit(file.id, { name: "y" });
    store.remove(file.id);
    const rows = db.prepare(`SELECT action, target, project_id, task_title FROM activity_log ORDER BY id`).all();
    expect(rows).toEqual([
      { action: "add", target: "file", project_id: a, task_title: "in/" },
      { action: "upload", target: "file", project_id: a, task_title: "in/x.txt" },
      { action: "edit", target: "file", project_id: a, task_title: "in/y.txt" },
      { action: "delete", target: "file", project_id: a, task_title: "in/y.txt" },
    ]);
  });
});
