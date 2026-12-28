import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onEvent, type WikikaiEvent } from "../src/lib/events.js";
import { ActivityLogStore } from "../src/store/activityLog.js";
import { appRefs } from "../src/store/appPlacement.js";
import { APP_FILE_MAX_BYTES, APP_KEPT_VERSIONS, AppStore } from "../src/store/apps.js";
import { openDb, type Db } from "../src/store/db.js";
import { FileStore } from "../src/store/files.js";
import { ImageStore } from "../src/store/images.js";
import { KnowledgeStore } from "../src/store/knowledge.js";
import { ORPHAN_GRACE_MS, sweepOrphanedAssets } from "../src/store/orphanGc.js";
import { PageStore } from "../src/store/pages.js";
import { ProjectFileStore } from "../src/store/projectFiles.js";
import { TaskStore } from "../src/store/tasks.js";

describe("links to apps in a text", () => {
  it("counts our own and no others", () => {
    expect(appRefs('```app\n{"src":"/app/12"}\n``` [x](/app/3) /app/3?version=2, (/app/4)')).toEqual([12, 3, 4]);
    expect(appRefs("https://other.test/app/9 /app/x /app/12abc docs/app/7 /app/")).toEqual([]);
  });
});

describe("AppStore", () => {
  let dir: string;
  let db: Db;
  let knowledge: KnowledgeStore;
  let pages: PageStore;
  let images: ImageStore;
  let files: FileStore;
  let projectFiles: ProjectFileStore;
  let tasks: TaskStore;
  let apps: AppStore;
  let activityLog: ActivityLogStore;
  let alpha: number;
  let beta: number;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikikai-apps-"));
    db = openDb(":memory:");
    knowledge = new KnowledgeStore(db);
    pages = new PageStore(db, path.join(dir, "items"));
    pages.setAssetOrigins(["https://wiki.test"]);
    images = new ImageStore(db, path.join(dir, "images"));
    files = new FileStore(db, path.join(dir, "files"));
    activityLog = new ActivityLogStore(db);
    projectFiles = new ProjectFileStore(db, activityLog);
    tasks = new TaskStore(db, activityLog);
    apps = new AppStore(db, activityLog, projectFiles);
    for (const name of ["alpha", "beta"]) knowledge.registerProject(name);
    alpha = tasks.ensureProject("alpha").id;
    beta = tasks.ensureProject("beta").id;
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const given = (set: Record<string, string>) => Object.entries(set).map(([p, text]) => ({ path: p, content: Buffer.from(text) }));
  const add = (set: Record<string, string> = { "index.html": "<p>hi" }, more: object = {}) =>
    apps.add(alpha, { name: "Mockup", files: given(set), ...more });
  const textAt = (id: number, version?: number): Record<string, string> =>
    Object.fromEntries([...apps.contents(id, version)].map(([p, c]) => [p, c.toString()]));
  const page = (content: string, project = "alpha"): { kid: number; pid: number } => {
    const kid = knowledge.add({ title: `Doc in ${project}`, project }).id;
    return { kid, pid: pages.add({ knowledge_id: kid, title: "P", content }).id };
  };
  const projectOf = (id: number) => apps.get(id)?.project_id;

  // ─── Versions ───

  it("keeps the link, and makes one version of all file changes in a call", () => {
    const app = add({ "index.html": "<p>one", "a.js": "let a = 1;", "b.js": "b" });
    expect(app).toMatchObject({ version: 1, url: `/app/${app.id}`, file_count: 3, size_bytes: 17 });
    const next = apps.edit(app.id, {
      replace: [{ path: "a.js", find: "1", replace: "$& 2" }],
      write: given({ "c/d.css": "p{}" }),
      remove: ["b.js"],
      note: " Two ",
    });
    expect(next).toMatchObject({ version: 2, url: app.url, file_count: 3 });
    expect(next.view_url).not.toBe(app.view_url);
    expect(next.versions.map((v) => [v.version, v.note])).toEqual([[2, "Two"], [1, null]]);
    expect(textAt(app.id)).toEqual({ "index.html": "<p>one", "a.js": "let a = $& 2;", "c/d.css": "p{}" });
    expect(textAt(app.id, 1)).toEqual({ "index.html": "<p>one", "a.js": "let a = 1;", "b.js": "b" });
    // An unchanged file is stored once.
    expect(db.prepare(`SELECT COUNT(*) FROM app_files WHERE path = 'index.html'`).pluck().get()).toBe(1);
  });

  it("restores a version as a new one, with changes on top", () => {
    const { id } = add({ "index.html": "1", "a.js": "a" });
    apps.edit(id, { write: given({ "index.html": "2" }), remove: ["a.js"] });
    expect(apps.edit(id, { restore: 1 })).toMatchObject({ version: 3, versions: [{ note: "Restored version 1" }, {}, {}] });
    expect(textAt(id)).toEqual({ "index.html": "1", "a.js": "a" });
    expect(textAt(id, 2)).toEqual({ "index.html": "2" });
    apps.edit(id, { restore: 2, write: given({ "b.js": "b" }) });
    expect(textAt(id)).toEqual({ "index.html": "2", "b.js": "b" });
    expect(() => apps.edit(id, { restore: 9 })).toThrow("version 9 of app 1 not found");
  });

  it("makes no version for a new name, and refuses to change nothing", () => {
    const { id } = add();
    expect(apps.edit(id, { name: "Better", description: "d" })).toMatchObject({ version: 1, name: "Better", description: "d" });
    expect(() => apps.edit(id, { name: "Better" })).toThrow("nothing to change");
    expect(() => apps.edit(id, { write: given({ "index.html": "<p>hi" }) })).toThrow("nothing to change");
    expect(apps.edit(id, { write: given({ "index.html": "<p>hi" }), name: "Again" }).version).toBe(1);
  });

  it("forgets versions beyond the last ones, and the content only they had", () => {
    const { id, view_url } = add({ "index.html": "0", "old.js": "old" });
    apps.edit(id, { remove: ["old.js"] });
    for (let i = 0; i < APP_KEPT_VERSIONS; i++) apps.edit(id, { write: given({ "index.html": `n${i}` }) });
    const { versions, version } = apps.info(id);
    expect(versions).toHaveLength(APP_KEPT_VERSIONS);
    expect(version).toBe(APP_KEPT_VERSIONS + 2);
    expect(textAt(id, versions.at(-1)!.version)).toEqual({ "index.html": "n0" });
    expect(db.prepare(`SELECT COUNT(*) FROM app_files`).pluck().get()).toBe(APP_KEPT_VERSIONS);
    expect(apps.open(id, view_url.split("/")[3], "")).toBeNull();
  });

  it("opens the files of a version for whoever has its key", () => {
    const one = add({ "index.html": "1", "ui/App.jsx": "x" });
    const key = (url: string) => url.split("/")[3];
    const two = apps.edit(one.id, { write: given({ "index.html": "2" }) });
    expect(apps.open(one.id, key(one.view_url), "")?.content.toString()).toBe("1");
    expect(apps.open(one.id, key(two.view_url), "index.html")?.content.toString()).toBe("2");
    expect(apps.open(one.id, key(two.view_url), "ui/App")?.path).toBe("ui/App.jsx");
    expect(apps.open(one.id, key(two.view_url), "gone.js")).toBeNull();
    expect(apps.open(one.id, "x".repeat(24), "")).toBeNull();
    const other = add();
    expect(apps.open(other.id, key(two.view_url), "")).toBeNull();
  });

  it.each([
    [{ "a.html": "x" }, /needs an index\.html/],
    [{ "index.html": "x", "../a.js": "x" }, /not a valid path/],
    [{ "index.html": "x", "/a.js": "x" }, /not a valid path/],
    [{ "index.html": "x", ".env": "x" }, /not a valid path/],
    [{ "index.html": "x", "a b.js": "x" }, /not a valid path/],
    [{ "index.html": "x".repeat(APP_FILE_MAX_BYTES + 1) }, /over 2 MB/],
  ])("refuses a set that cannot work (%#)", (set, message) => {
    expect(() => add(set as Record<string, string>)).toThrow(message);
    expect(db.prepare(`SELECT COUNT(*) FROM apps`).pluck().get()).toBe(0);
  });

  it("refuses to take index.html away, and leaves the app as it was", () => {
    const { id } = add();
    expect(() => apps.edit(id, { remove: ["index.html"], name: "X" })).toThrow(/needs an index\.html/);
    expect(apps.info(id)).toMatchObject({ name: "Mockup", version: 1 });
  });

  it("replaces only text it can find, once unless told otherwise", () => {
    const { id } = add({ "index.html": "aXbXc", "x.bin": "\0" });
    const replace = (change: object) => () => apps.edit(id, { replace: [{ path: "index.html", find: "X", replace: "-", ...change }] });
    expect(replace({})).toThrow(/2 times/);
    expect(replace({ find: "no" })).toThrow(/is not in index\.html/);
    expect(replace({ find: "" })).toThrow(/empty/);
    expect(replace({ path: "gone.js" })).toThrow(/gone\.js not found/);
    expect(replace({ path: "x.bin" })).toThrow(/not text/);
    replace({ all: true })();
    expect(textAt(id)["index.html"]).toBe("a-b-c");
  });

  it("tells open pages and the log about a change", () => {
    const { id } = add();
    const { kid, pid } = page(`/app/${id}`);
    const events: WikikaiEvent[] = [];
    const stop = onEvent((e) => events.push(e));
    apps.edit(id, { write: given({ "index.html": "2" }) });
    stop();
    expect(events).toContainEqual({ type: "file-changed", project_id: alpha });
    expect(events).toContainEqual({ type: "page-changed", page_id: pid, knowledge_id: kid });
    expect(activityLog.list({ limit: 1 }).entries[0]).toMatchObject({ action: "edit", target: "app", task_title: "Mockup" });
  });

  // ─── Where it is, and who uses it ───

  it("goes in a folder, but not one that follows a document", () => {
    const folder = projectFiles.addFolder(alpha, null, "Mockups");
    const { id } = add(undefined, { folder_id: folder.id });
    expect(apps.info(id).folder).toBe("Mockups");
    expect(apps.search(alpha, { folder: "Mockups" })).toMatchObject([{ id, path: "Mockups/Mockup" }]);
    expect(apps.search(alpha, { query: "mockups/" })).toHaveLength(1);
    expect(apps.search(alpha, { query: "zzz" })).toEqual([]);
    page(`![](${images.add(Buffer.from("89504e470d0a1a0a", "hex"), "image/png").src})`);
    const locked = projectFiles.tree(alpha).folders.filter((f) => f.locked);
    expect(locked).toHaveLength(2);
    for (const f of locked) expect(() => apps.edit(id, { folder_id: f.id })).toThrow(/takes no apps/);
    const foreign = projectFiles.addFolder(beta, null, "Theirs");
    expect(() => apps.edit(id, { folder_id: foreign.id })).toThrow(/not found/);
  });

  it("cannot be deleted while a page or a task uses it, alone or with its folder", () => {
    const folder = projectFiles.addFolder(alpha, null, "Mockups");
    const { id } = add(undefined, { folder_id: folder.id });
    const { kid, pid } = page("```app\n" + `{"src":"https://wiki.test/app/${id}"}` + "\n```");
    expect(pages.get(pid)!.content).toContain(`{"src":"/app/${id}"}`);
    const task = tasks.add(alpha, { title: "Try it" });
    tasks.comments.add(task.id, `see /app/${id}`);
    expect(apps.list(alpha)[0].used_by).toEqual({ documents: [kid], pages: [pid], tasks: [task.id], elsewhere: 0 });
    expect(() => apps.remove(id)).toThrow(`cannot delete "Mockup": used in &${kid} Doc in alpha, T${task.id} Try it`);
    expect(() => projectFiles.removeFolder(folder.id)).toThrow(/cannot delete the folder "Mockups": used in/);

    pages.update(pid, { content: "gone" });
    tasks.comments.remove(tasks.comments.list(task.id)[0].id);
    expect(apps.search(alpha, { unused: true })).toHaveLength(1);
    projectFiles.removeFolder(folder.id);
    expect(apps.get(id)).toBeNull();
    for (const table of ["app_versions", "app_files", "app_assets", "page_apps"]) {
      expect(db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get(), table).toBe(0);
    }
  });

  it("does not name what uses it in another project", () => {
    const { id } = add();
    page(`/app/${id}`, "beta");
    expect(apps.info(id).used_in).toEqual({ pages: [], tasks: [], elsewhere: 1 });
    // Nor lets it keep the app from being deleted: its owners could not find out why.
    apps.remove(id);
    expect(apps.get(id)).toBeNull();
  });

  it("is used by whatever has its full address, as Copy link gives it", () => {
    const { id } = add();
    const link = `https://wiki.test/app/${id}`;
    const inTask = tasks.add(alpha, { title: "A", description: `see ${link}` }).id;
    const inComment = tasks.add(alpha, { title: "B" }).id;
    tasks.comments.add(inComment, `${link}?version=2`);
    const inLinks = tasks.add(alpha, { title: "C", links: [{ url: link }] }).id;
    tasks.add(alpha, { title: "D", description: `https://other.test/app/${id}` });
    // On its own in a page it stays whole, or it would no longer be a link.
    const { pid } = page(`Open ${link} or [this](${link})`);
    expect(pages.get(pid)!.content).toBe(`Open ${link} or [this](/app/${id})`);
    const bare = page(`Open ${link}`).pid;
    expect(apps.list(alpha)[0].used_by).toMatchObject({ pages: [pid, bare], tasks: [inTask, inComment, inLinks] });
    expect(() => apps.remove(id)).toThrow(/cannot delete/);
  });

  it("is used by a page that named it before it was there, or that an older build saved", () => {
    const { pid } = page("/app/1 /app/2");
    const { id } = add();
    expect(id).toBe(1);
    expect(apps.list(alpha)[0].used_by.pages).toEqual([pid]);
    db.exec(`DELETE FROM page_apps`);
    pages.setAssetOrigins(["https://wiki.test"]);
    expect(apps.list(alpha)[0].used_by.pages).toEqual([pid]);
  });

  it("tells the pages and tasks that show it when it changes", () => {
    const { id } = add();
    const { pid } = page(`/app/${id}`);
    const task = tasks.add(beta, { title: "T", description: `/app/${id}` });
    const seen: WikikaiEvent[] = [];
    const stop = onEvent((e) => seen.push(e));
    apps.edit(id, { write: given({ "index.html": "new" }) });
    stop();
    expect(seen).toContainEqual(expect.objectContaining({ type: "page-changed", page_id: pid }));
    expect(seen).toContainEqual({ type: "task-changed", project_id: beta, task_id: task.id });
  });

  it("is deleted together with the pictures only it shows", () => {
    const folder = projectFiles.addFolder(alpha, null, "Set");
    const image = images.add(Buffer.from("89504e470d0a1a0a", "hex"), "image/png");
    const { id } = add({ "index.html": image.src }, { folder_id: folder.id });
    projectFiles.edit(projectFiles.tree(alpha).files[0].id, { folder_id: folder.id });
    const other = add({ "index.html": image.src });
    expect(() => projectFiles.removeFolder(folder.id)).toThrow('used in the app "Mockup"');
    apps.remove(other.id);
    projectFiles.removeFolder(folder.id);
    expect(apps.get(id)).toBeNull();
    expect(projectFiles.tree(alpha).files).toEqual([]);
  });

  it("goes along when the only document that shows it changes project", () => {
    const image = images.add(Buffer.from("89504e470d0a1a0a", "hex"), "image/png");
    const only = add({ "index.html": `<img src="${image.src}">` }, { folder_id: projectFiles.addFolder(alpha, null, "F").id });
    const shared = add();
    const { kid } = page(`/app/${only.id} /app/${shared.id}`);
    page(`/app/${shared.id}`);
    knowledge.update(kid, { project: "beta" });
    expect(apps.get(only.id)).toMatchObject({ project_id: beta, folder_id: null });
    expect(projectOf(shared.id)).toBe(alpha);
    // With the picture it shows.
    expect(projectFiles.tree(beta).files).toMatchObject([{ src: image.src, used_by: { apps: [only.id] } }]);
  });

  it("stays when a third project shows it too, but not for the project it goes to", () => {
    const [third, dest] = [add(), add()];
    const { kid } = page(`/app/${third.id} /app/${dest.id}`);
    page(`/app/${third.id}`, "beta");
    page(`/app/${dest.id}`, "gamma");
    knowledge.update(kid, { project: "gamma" });
    expect(projectOf(third.id)).toBe(alpha);
    expect(projectOf(dest.id)).toBe(tasks.ensureProject("gamma").id);
  });

  it("does not cost a file it shares with its page the name and folder it had", () => {
    const pdf = files.add(Buffer.from("pdf"), "report.pdf");
    const { id } = add({ "index.html": "x" });
    const { kid } = page(`/app/${id} ${pdf.src}`);
    projectFiles.edit(projectFiles.tree(alpha).files[0].id, { name: "Final.pdf" });
    apps.edit(id, { write: given({ "index.html": pdf.src }) });
    knowledge.update(kid, { project: "beta" });
    expect(projectFiles.search(beta, {}).map((f) => f.path)).toEqual([`Documents/&${kid} Doc in alpha/Final.pdf`]);
    expect(projectFiles.tree(alpha).files).toEqual([]);
  });

  it("goes along with a page that moves, but never from a project the page was not in", () => {
    const mine = add();
    const theirs = apps.add(beta, { name: "Theirs", files: given({ "index.html": "x" }) });
    const { pid } = page(`/app/${mine.id} /app/${theirs.id}`);
    const gamma = knowledge.add({ title: "G", project: "gamma" }).id;
    pages.moveToKnowledge(pid, gamma);
    expect(projectOf(mine.id)).toBe(tasks.ensureProject("gamma").id);
    expect(projectOf(theirs.id)).toBe(beta);
  });

  it("keeps a project from being unregistered, and counts in its Files", () => {
    const { id } = add();
    expect(projectFiles.counts().get(alpha)).toBe(1);
    expect(() => knowledge.unregisterProject("alpha")).toThrow(/holds 1 file\(s\) or app\(s\)/);
    apps.remove(id);
    expect(knowledge.unregisterProject("alpha").removed).toBe(true);
    expect(knowledge.unregisterProject("never").removed).toBe(false);
  });

  // ─── Stored files it mentions ───

  it("uses the stored files it mentions, so they are listed and cannot be deleted", () => {
    const pdf = files.add(Buffer.from("pdf"), "report.pdf");
    const { id } = add({ "index.html": "x", "data.js": `fetch("${pdf.src}")` });
    const [file] = projectFiles.tree(alpha).files;
    expect(file).toMatchObject({ name: "report.pdf", used_by: { apps: [id], pages: [], tasks: [] } });
    expect(projectFiles.tree(alpha).totals.unused.count).toBe(0);
    expect(() => projectFiles.remove(file.id)).toThrow('used in the app "Mockup"');
    apps.edit(id, { remove: ["data.js"] });
    projectFiles.remove(file.id);
    expect(projectFiles.tree(alpha).files).toEqual([]);
  });

  it("keeps the bytes that an older version still mentions", () => {
    const pdf = files.add(Buffer.from("pdf"), "report.pdf");
    const { id } = add({ "index.html": pdf.src });
    apps.edit(id, { write: given({ "index.html": "x" }) });
    projectFiles.remove(projectFiles.tree(alpha).files[0].id);
    const sweep = () =>
      sweepOrphanedAssets({ db, pages, images, files, now: new Date(Date.now() + ORPHAN_GRACE_MS + 60_000) }).removed_files;
    expect(sweep()).toBe(0);
    apps.edit(id, { restore: 1 });
    expect(projectFiles.tree(alpha).files).toHaveLength(1);
    apps.remove(id);
    projectFiles.remove(projectFiles.tree(alpha).files[0].id);
    expect(sweep()).toBe(1);
  });
});
