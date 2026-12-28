import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { withCallContext } from "../src/lib/callContext.js";
import { UploadTicketStore } from "../src/lib/uploadTickets.js";
import { buildToolHandlers, type AppDetails, type AppFileText, type ToolHandlers } from "../src/mcp/handlers.js";
import { ActivityLogStore } from "../src/store/activityLog.js";
import { AppStore } from "../src/store/apps.js";
import { openDb } from "../src/store/db.js";
import { FileStore } from "../src/store/files.js";
import { ImageStore } from "../src/store/images.js";
import { KnowledgeStore } from "../src/store/knowledge.js";
import { PageStore } from "../src/store/pages.js";
import { PermissionStore } from "../src/store/permissions.js";
import { ProjectFileStore } from "../src/store/projectFiles.js";
import { PromptLogStore } from "../src/store/promptLog.js";
import { ShareUserStore } from "../src/store/shareUsers.js";
import { TaskStore } from "../src/store/tasks.js";
import { SessionStore, UserStore } from "../src/store/users.js";
import { buildApp } from "../src/web/app.js";

describe("apps over the web and MCP", () => {
  let dir: string;
  let server: Server;
  let h: ToolHandlers;
  let knowledge: KnowledgeStore;
  let files: FileStore;
  let images: ImageStore;
  const ids: Record<string, number> = {};
  const cookies: Record<string, string> = {};
  const projects: Record<string, number> = {};

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikikai-apps-web-"));
    const db = openDb(":memory:");
    knowledge = new KnowledgeStore(db);
    const pages = new PageStore(db, path.join(dir, "items"));
    images = new ImageStore(db, path.join(dir, "images"));
    files = new FileStore(db, path.join(dir, "files"));
    const promptLog = new PromptLogStore(db);
    const activityLog = new ActivityLogStore(db);
    const users = new UserStore(db);
    const sessions = new SessionStore(db, users);
    const permissions = new PermissionStore(db);
    const projectFiles = new ProjectFileStore(db, activityLog);
    const uploadTickets = new UploadTicketStore();
    h = buildToolHandlers(
      knowledge, pages, images, promptLog, activityLog, { publicBaseUrl: "http://wiki.test", uploadTickets }, permissions, users, db, files,
    );
    server = buildApp({
      knowledge, pages, images, files, promptLog, activityLog, users, sessions, permissions, projectFiles, uploadTickets,
      apps: new AppStore(db, activityLog, projectFiles),
      tasks: new TaskStore(db, activityLog),
      shareUsers: new ShareUserStore(db),
      handlers: h,
      publicBaseUrl: "http://wiki.test",
      webAuth: true,
    }).listen(0);

    // alice edits alpha, carol views it, dave edits beta only.
    for (const name of ["admin", "alice", "carol", "dave"]) {
      ids[name] = users.create({ email: `${name}@x.test`, password: "pw", display_name: name, is_admin: name === "admin" }).id;
    }
    for (const name of ["alpha", "beta"]) knowledge.registerProject(name);
    for (const p of knowledge.listProjects()) projects[p.name] = p.id!;
    permissions.replaceForUser(ids.alice, [{ project: "alpha", level: "edit" }], ids.admin);
    permissions.replaceForUser(ids.carol, [{ project: "alpha", level: "view" }], ids.admin);
    permissions.replaceForUser(ids.dave, [{ project: "beta", level: "edit" }], ids.admin);
    for (const name of Object.keys(ids)) {
      const res = await request(server).post("/api/auth/login").send({ email: `${name}@x.test`, password: "pw" });
      cookies[name] = res.headers["set-cookie"][0].split(";")[0];
    }
  });
  afterEach(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const as = <T>(name: string, fn: () => Promise<T>): Promise<T> => withCallContext({ source: "mcp", user_id: ids[name] }, fn);
  const get = (url: string, name?: string) => {
    const r = request(server).get(url);
    return name ? r.set("Cookie", cookies[name]) : r;
  };
  const files2 = [
    { path: "index.html", content: '<!doctype html><head></head><script type="module" src="./app.jsx"></script>' },
    { path: "app.jsx", content: 'import { createRoot } from "react-dom/client";\ncreateRoot(document.body).render(<p>hi</p>);' },
  ];
  const addApp = (more: object = {}) => as("alice", () => h.add_app({ project: "alpha", name: "Mockup", files: files2, ...more }));
  const viewUrl = async (id: number): Promise<string> => (await get(`/api/apps/${id}`, "alice")).body.app.view_url;
  const addDoc = async (content: string, project = "alpha", by = "alice") => {
    const doc = await as(by, () => h.add_knowledge({ title: "Doc", project, first_page: { title: "P", content } }));
    return { kid: doc.id, pid: doc.first_page!.id };
  };

  // ─── The link and the files behind it ───

  it("opens for people who may see the project, at a link that stays", async () => {
    const app = await addApp();
    expect(app.url).toBe(`http://wiki.test/app/${app.id}`);
    const status = async (name?: string) => (await get(`/app/${app.id}`, name)).status;
    expect(await Promise.all(["admin", "alice", "carol", "dave", undefined].map(status))).toEqual([200, 200, 200, 403, 302]);
    expect((await get(`/app/${app.id}`)).headers.location).toBe(`/login?next=${encodeURIComponent(`/app/${app.id}`)}`);

    const one = await get(`/app/${app.id}`, "carol");
    expect(one.text).toContain("<title>Mockup</title>");
    expect(one.text).toContain(`src="${await viewUrl(app.id)}"`);
    expect(one.text).toMatch(/<iframe[^>]* sandbox="allow-scripts [^"]*"/);
    expect(one.text).not.toContain("allow-same-origin");

    const first = await viewUrl(app.id);
    await as("alice", () => h.edit_app({ id: app.id, name: 'A <b> "name"', replace: [{ path: "app.jsx", find: "hi", replace: "ho" }] }));
    const two = await get(`/app/${app.id}`, "carol");
    expect(two.text).toContain("<title>A &lt;b&gt; &quot;name&quot;</title>");
    expect(two.text).not.toContain(first);
    expect((await get(`/app/${app.id}?version=1`, "carol")).text).toContain(`src="${first}"`);
    expect((await get(`/app/${app.id}?version=7`, "carol")).status).toBe(404);
    expect((await get("/app/999", "carol")).status).toBe(404);
  });

  it("serves its files without a login, sandboxed, to whoever has the key", async () => {
    const { id } = await addApp();
    const base = await viewUrl(id);
    const page = await get(base);
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.text).toMatch(/^<!doctype html><head><script type="importmap">\{"imports":\{"react":"\/app-lib\/react@18\.js(\?v=\w+)?"/);
    const script = await get(`${base}app.jsx`);
    expect(script.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(script.text).toContain('from "react/jsx-runtime"');
    expect((await get(`${base}app`)).text).toBe(script.text);
    for (const res of [page, script]) {
      expect(res.headers["content-security-policy"]).toMatch(/^sandbox allow-scripts /);
      expect(res.headers["content-security-policy"]).not.toContain("allow-same-origin");
      expect(res.headers["access-control-allow-origin"]).toBe("*");
      expect(res.headers).toMatchObject({ "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" });
      expect(res.headers["cache-control"]).toMatch(/^private, .*no-transform$/);
      expect(res.headers).not.toHaveProperty("set-cookie");
    }
    expect((await get(base.slice(0, -1))).headers.location).toBe(base);
    const gone = await get(`${base}gone.js`);
    expect([gone.status, gone.headers["cache-control"]]).toEqual([404, "no-store"]);
    expect((await get(`/app/${id}/${"x".repeat(24)}/`)).status).toBe(404);
    // Anything that is not a key stays behind the login.
    expect((await get(`/app/${id}/short/`)).status).toBe(302);
    expect((await get(`${base}..%2f..%2f..%2fapi%2fprojects`)).status).toBe(404);
  });

  it("answers for a library that is not there, without a login", async () => {
    expect((await get("/app-lib/nothing@1.js")).status).toBe(404);
  });

  // ─── In a document ───

  it("shows in a page to readers of its project only", async () => {
    const app = await addApp();
    const { pid } = await addDoc(app.fence, "beta", "admin");
    const seen = async (name: string) => (await get(`/api/pages/${pid}/rendered`, name)).text;
    const src = await viewUrl(app.id);
    expect(await seen("admin")).toContain(`src="${src}"`);
    expect(await seen("admin")).toContain(`<a href="/app/${app.id}"`);
    // dave may open the document, but not the app's project.
    expect(await seen("dave")).toContain("This app is not available here.");
    expect(await seen("dave")).not.toContain(src);
  });

  it("shows on a public share page, but only an app of the document's own project", async () => {
    const mine = await addApp();
    const { kid, pid } = await addDoc(mine.fence);
    const shared = async (doc: { kid: number; pid: number }) => {
      const token = knowledge.enableShare(doc.kid);
      return (await get(`/api/share/${token}/pages/${doc.pid}/rendered`)).text;
    };
    const src = await viewUrl(mine.id);
    const html = await shared({ kid, pid });
    expect(html).toContain(`src="${src}"`);
    // A reader without a login follows the key, not the gated link.
    expect(html).toContain(`<a href="${src}"`);
    expect(html).not.toContain(`href="/app/${mine.id}"`);

    const guessed = await shared(await addDoc(mine.fence, "beta", "dave"));
    expect(guessed).toContain("This app is not available here.");
    expect(guessed).not.toContain(src);
  });

  it("shows in a task as well", async () => {
    const app = await addApp();
    const task = await as("alice", () => h.add_task({ project: "alpha", title: "T", description: app.fence }));
    expect((await get(`/api/tasks/${task.id}/rendered`, "carol")).text).toContain(await viewUrl(app.id));
  });

  // ─── The portal ───

  it("lists apps with the files, and lets only editors change them", async () => {
    const { id } = await addApp({ folder: "Mockups" });
    const tree = await get(`/api/projects/${projects.alpha}/files`, "carol");
    expect(tree.body.apps).toMatchObject([{ id, name: "Mockup", version: 1, file_count: 2 }]);
    expect((await get("/api/projects", "carol")).body.projects[0]).toMatchObject({ name: "alpha", file_count: 1 });

    const send = (method: "patch" | "delete", name: string, body = {}) =>
      request(server)[method](`/api/apps/${id}`).set("Cookie", cookies[name]).send(body);
    for (const name of ["carol", "dave"]) {
      expect((await send("patch", name, { name: "x" })).status).toBe(403);
      expect((await send("delete", name)).status).toBe(403);
    }
    expect((await get(`/api/apps/${id}`, "dave")).status).toBe(403);
    expect((await get(`/api/apps/${id}`)).status).toBe(401);
    expect((await get(`/api/apps/${id}`, "carol")).body.can_edit).toBe(false);

    await as("alice", () => h.edit_app({ id, remove: ["app.jsx"] }));
    const restored = await send("patch", "alice", { restore: 1, folder_id: null, name: "Better" });
    expect(restored.body).toMatchObject({ version: 3, name: "Better", folder: "", file_count: 2 });
    // The portal changes no code.
    expect((await send("patch", "alice", { write: [{ path: "a.js", content: "x" }] })).body.error).toMatch(/nothing to change/);

    const { kid } = await addDoc(`/app/${id}`);
    const refused = await send("delete", "alice");
    expect([refused.status, refused.body.error]).toEqual([409, `cannot delete "Better": used in &${kid} Doc`]);
    await as("alice", () => h.delete_knowledge({ id: kid }));
    expect((await send("delete", "alice")).body).toEqual({ deleted: true });
    expect((await get(`/api/apps/${id}`, "alice")).status).toBe(404);
  });

  // ─── MCP ───

  it("says what is wrong, saves anyway, and is happy once it is fixed", async () => {
    const app = await addApp({ files: [files2[0]] });
    expect(app.problems).toEqual(["index.html: ./app.jsx is not in the app"]);
    const fixed = await as("alice", () => h.edit_app({ id: app.id, write: [files2[1]], note: "Add the script" }));
    expect(fixed).toMatchObject({ id: app.id, version: 2, problems: [], url: app.url });
    expect(fixed.fence).toBe(`\`\`\`app\n{"src":"/app/${app.id}","height":480}\n\`\`\``);
  });

  it("reads an app, one file, some lines, and an older version", async () => {
    const { id } = await addApp({ description: "Shows a thing", folder: "Mockups" });
    await as("alice", () => h.edit_app({ id, replace: [{ path: "app.jsx", find: "hi", replace: "ho" }], note: "Ho" }));
    const info = (await as("carol", () => h.read_app({ id }))) as AppDetails;
    expect(info).toMatchObject({ project: "alpha", folder: "Mockups", description: "Shows a thing", version: 2 });
    expect(info.files.map((f) => f.path)).toEqual(["app.jsx", "index.html"]);
    expect(info.versions.map((v) => v.note)).toEqual(["Ho", null]);
    expect(info).not.toHaveProperty("view_url");
    const file = (more: object = {}) => as("carol", () => h.read_app({ id, path: "app.jsx", ...more })) as Promise<AppFileText>;
    expect((await file()).content).toContain("<p>ho</p>");
    expect((await file({ version: 1 })).content).toContain("<p>hi</p>");
    expect(await file({ line_start: 2, line_end: 9 })).toMatchObject({ total_lines: 2, line_start: 2, line_end: 2 });
    await expect(file({ path: "no.js" })).rejects.toThrow("no.js is not in version 2");
    await expect(file({ version: 5 })).rejects.toThrow(/not found/);
  });

  it("takes files that were uploaded, from any kind of store", async () => {
    const page = files.add(Buffer.from("<p>big"), "page.html");
    const icon = images.add(Buffer.from("89504e470d0a1a0a", "hex"), "image/png");
    const app = await addApp({ files: [{ path: "index.html", from: `http://wiki.test${page.src}` }, { path: "icon.png", from: icon.src }] });
    expect(app.files).toEqual([{ path: "icon.png", size_bytes: 8 }, { path: "index.html", size_bytes: 6 }]);
    await expect(addApp({ files: [{ path: "index.html", from: "/file/nope.html" }] })).rejects.toThrow(/not a stored file/);
    await expect(addApp({ files: [{ path: "index.html" }] })).rejects.toThrow(/either `content` or `from`/);
    await expect(addApp({ files: [{ path: "index.html", content: "", from: icon.src }] })).rejects.toThrow(/either/);
  });

  it("does not read an upload that is too large to be in an app", async () => {
    const big = files.add(Buffer.alloc(3 * 1024 * 1024, 65), "big.txt");
    const read = vi.spyOn(fs, "readFileSync");
    const given = Array.from({ length: 20 }, (_, i) => ({ path: `${i}.txt`, from: big.src }));
    await expect(as("alice", () => h.add_app({ project: "alpha", name: "Big", files: given }))).rejects.toThrow("0.txt is over 2 MB");
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
    const many = Array.from({ length: 201 }, (_, i) => ({ path: `${i}.txt`, content: "" }));
    await expect(as("alice", () => h.add_app({ project: "alpha", name: "Many", files: many }))).rejects.toThrow();
  });

  it("does not let a replacement grow a file past its limit", async () => {
    const { id } = await as("alice", () => h.add_app({ project: "alpha", name: "A", files: [{ path: "index.html", content: "a".repeat(1000) }] }));
    const replace = [{ path: "index.html", find: "a", replace: "b".repeat(10_000), all: true }];
    await expect(as("alice", () => h.edit_app({ id, replace }))).rejects.toThrow("index.html is over 2 MB");
  });

  it("does not keep a script that could not be compiled in the browser's cache", async () => {
    const { id } = await as("alice", () =>
      h.add_app({ project: "alpha", name: "A", files: [{ path: "index.html", content: "" }, { path: "a.jsx", content: "let a = ;" }, { path: "b.jsx", content: "let b;" }] }),
    );
    const { view_url } = (await get(`/api/apps/${id}`, "alice")).body.app;
    const caching = async (file: string) => (await request(server).get(view_url + file)).headers["cache-control"];
    expect(await caching("a.jsx")).toContain("no-store");
    expect(await caching("b.jsx")).toContain("immutable");
  });

  it("leaves no folder behind when an app is refused", async () => {
    await expect(addApp({ folder: "New", files: [{ path: "a.html", content: "" }] })).rejects.toThrow(/index\.html/);
    expect((await get(`/api/projects/${projects.alpha}/files`, "alice")).body.folders).toEqual([]);
  });

  it("lists apps with the project's files, or alone", async () => {
    const { id } = await addApp({ folder: "Mockups" });
    files.add(Buffer.from("x"), "x.txt");
    const list = (more: object = {}) => as("carol", () => h.list_files({ project: "alpha", ...more }));
    expect((await list()).apps).toMatchObject([{ id, path: "Mockups/Mockup", version: 1, url: `http://wiki.test/app/${id}` }]);
    expect(await list({ type: "app" })).toMatchObject({ total: 0, files: [], apps: [{ id }] });
    expect(await list({ type: "pdf" })).not.toHaveProperty("apps");
    expect(await list({ type: "app", query: "zzz" })).not.toHaveProperty("apps");
  });

  it("keeps to the caller's projects", async () => {
    const { id } = await addApp();
    for (const name of ["dave", "carol"]) {
      await expect(as(name, () => h.edit_app({ id, name: "x" })), name).rejects.toThrow(/project 'alpha'/);
      await expect(as(name, () => h.add_app({ project: "alpha", name: "x", files: files2 })), name).rejects.toThrow(/project 'alpha'/);
    }
    await expect(as("dave", () => h.read_app({ id }))).rejects.toThrow(/project 'alpha'/);
    await expect(as("alice", () => h.read_app({ id: 99 }))).rejects.toThrow("app 99 not found");
  });

  it("has a template that passes its own check", async () => {
    const { content } = await h.get_example({ kind: "app" });
    const templates = [...content.matchAll(/^`([\w.]+)`\n\n((?: {4}.*\n|\n)+)/gm)].map((m) => ({ path: m[1], content: m[2].replace(/^ {4}/gm, "") }));
    expect(templates.map((t) => t.path)).toEqual(["index.html", "index.html", "app.jsx"]);
    expect((await addApp({ files: [templates[0]] })).problems).toEqual([]);
    expect((await addApp({ files: templates.slice(1) })).problems).toEqual([]);
  });
});
