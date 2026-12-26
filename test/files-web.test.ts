import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import request from "supertest";
import sharp from "sharp";
import { openDb } from "../src/store/db.js";
import { ActivityLogStore } from "../src/store/activityLog.js";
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
import { buildToolHandlers } from "../src/mcp/handlers.js";
import { buildApp } from "../src/web/app.js";

describe("file routes", () => {
  let dir: string;
  let server: Server;
  let pages: PageStore;
  let knowledge: KnowledgeStore;
  let alpha: number;
  let admin: string;
  let alice: string; // edits alpha
  let carol: string; // views alpha
  let dave: string; // no access

  const api = () => request(server);

  beforeEach(async () => {
    // A dot in the data path must not turn stored files into 404s.
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wikikai-file-web-")), ".data");
    const db = openDb(":memory:");
    knowledge = new KnowledgeStore(db);
    pages = new PageStore(db, path.join(dir, "items"));
    const images = new ImageStore(db, path.join(dir, "images"));
    const files = new FileStore(db, path.join(dir, "files"));
    const promptLog = new PromptLogStore(db);
    const activityLog = new ActivityLogStore(db);
    const users = new UserStore(db);
    const sessions = new SessionStore(db, users);
    const permissions = new PermissionStore(db);
    const handlers = buildToolHandlers(
      knowledge, pages, images, promptLog, activityLog, { publicBaseUrl: "http://test" }, permissions, users, db, files,
    );
    server = buildApp({
      knowledge, pages, images, files, promptLog, activityLog, users, sessions, permissions,
      shareUsers: new ShareUserStore(db),
      handlers,
      publicBaseUrl: "http://test",
      webAuth: true,
      tasks: new TaskStore(db, activityLog),
      projectFiles: new ProjectFileStore(db, activityLog),
    }).listen(0);

    const boss = users.create({ email: "admin@x.test", password: "pw", display_name: "Admin", is_admin: true });
    const editor = users.create({ email: "alice@x.test", password: "pw", display_name: "Alice" });
    const viewer = users.create({ email: "carol@x.test", password: "pw", display_name: "Carol" });
    users.create({ email: "dave@x.test", password: "pw", display_name: "Dave" });
    knowledge.registerProject("alpha");
    permissions.replaceForUser(editor.id, [{ project: "alpha", level: "edit" }], boss.id);
    permissions.replaceForUser(viewer.id, [{ project: "alpha", level: "view" }], boss.id);
    alpha = knowledge.listProjects()[0].id!;
    const login = async (email: string): Promise<string> => {
      const res = await api().post("/api/auth/login").send({ email, password: "pw" });
      return res.headers["set-cookie"][0].split(";")[0];
    };
    [admin, alice, carol, dave] = await Promise.all(
      ["admin@x.test", "alice@x.test", "carol@x.test", "dave@x.test"].map(login),
    );
  });
  afterEach(() => {
    server.close();
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  });

  const upload = (name: string, body: Buffer | string, opts: { as?: string; folder?: number } = {}) =>
    api()
      .post(`/api/projects/${alpha}/files?name=${encodeURIComponent(name)}${opts.folder ? `&folder=${opts.folder}` : ""}`)
      .set("Cookie", opts.as ?? alice)
      .set("Content-Type", "application/octet-stream")
      .send(Buffer.from(body));
  const png = () =>
    sharp({ create: { width: 640, height: 320, channels: 3, background: "#268" } }).png().toBuffer();
  const tree = async (as = alice) => (await api().get(`/api/projects/${alpha}/files`).set("Cookie", as)).body;

  it("lets viewers look, editors change, and nobody else in", async () => {
    const { body } = await upload("a.txt", "hello");
    const id = body.file.id;
    const status = async (as: string | null, method: "get" | "post" | "patch" | "delete", url: string, send?: object) => {
      const r = api()[method](url);
      if (as) r.set("Cookie", as);
      return (await (send ? r.send(send) : r)).status;
    };
    const list = `/api/projects/${alpha}/files`;
    expect(await Promise.all([admin, alice, carol, dave, null].map((as) => status(as, "get", list)))).toEqual([200, 200, 200, 403, 401]);
    for (const url of [`/api/files/${id}`, `/api/files/${id}/download`]) {
      expect(await Promise.all([carol, dave, null].map((as) => status(as, "get", url))), url).toEqual([200, 403, 401]);
    }
    for (const as of [carol, dave]) {
      expect(await status(as, "post", `/api/projects/${alpha}/folders`, { name: "x" })).toBe(403);
      expect(await status(as, "patch", `/api/files/${id}`, { name: "x" })).toBe(403);
      expect(await status(as, "delete", `/api/files/${id}`)).toBe(403);
      expect((await upload("b.txt", "b", { as })).status).toBe(403);
    }
    expect((await tree(carol)).can_edit).toBe(false);
    expect((await tree()).can_edit).toBe(true);
    expect((await tree()).files).toHaveLength(1);
  });

  it("stores an upload as sent, whatever its type", async () => {
    const json = await upload("data.json", '{"a":1}');
    expect(json.status).toBe(201);
    expect(json.body.file).toMatchObject({ name: "data.json", type: "other", kind: "file", size_bytes: 7, added_by: "Alice" });
    const page = await upload("page.html", "<html><svg></svg></html>");
    expect(page.body.file).toMatchObject({ kind: "file", type: "other" });
    const svg = await upload("logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>');
    expect(svg.body.file).toMatchObject({ kind: "image", name: "logo.svg" });
    const image = await upload("หน้าจอ.png", await png());
    expect(image.body.file).toMatchObject({ kind: "image", name: "หน้าจอ.png", width: 640, height: 320 });
  });

  it("refuses an empty file, a missing name and one over the limit", async () => {
    expect((await upload("a.txt", "")).body.error).toMatch(/empty/);
    expect((await upload("", "x")).body.error).toMatch(/name is required/);
    const big = await upload("big.bin", Buffer.alloc(50 * 1024 * 1024 + 1));
    expect(big.status).toBe(413);
    expect(big.body.error).toBe("the file is over 50 MB");
    expect((await tree()).files).toEqual([]);
  });

  it("says where content already is instead of adding it twice", async () => {
    await upload("a.txt", "same");
    const again = await upload("b.txt", "same");
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ existing: true, file: { path: "a.txt" } });
  });

  it("works through a folder's life", async () => {
    const folder = await api().post(`/api/projects/${alpha}/folders`).set("Cookie", alice).send({ name: "slips" });
    expect(folder.status).toBe(201);
    const { file } = (await upload("a.txt", "a", { folder: folder.body.id })).body;
    expect(file.path).toBe("slips/a.txt");
    const kid = knowledge.add({ title: "Doc", project: "alpha" }).id;
    const pid = pages.add({ knowledge_id: kid, title: "P", content: file.src }).id;
    const refused = await api().delete(`/api/folders/${folder.body.id}`).set("Cookie", alice);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain(`&${kid} Doc`);
    pages.update(pid, { content: "" });
    expect((await api().patch(`/api/files/${file.id}`).set("Cookie", alice).send({ folder_id: null })).body.path).toBe("a.txt");
    expect((await api().delete(`/api/folders/${folder.body.id}`).set("Cookie", alice)).status).toBe(200);
    expect((await api().delete(`/api/files/${file.id}`).set("Cookie", alice)).status).toBe(200);
    expect((await api().get(`/api/files/${file.id}`).set("Cookie", alice)).status).toBe(404);
  });

  it("downloads under the project's own name, in any script", async () => {
    const { file } = (await upload("a.txt", "hello")).body;
    await api().patch(`/api/files/${file.id}`).set("Cookie", alice).send({ name: "สลิป (1)" });
    const res = await api().get(`/api/files/${file.id}/download`).set("Cookie", carol).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on("data", (d: Buffer) => parts.push(d));
      r.on("end", () => cb(null, Buffer.concat(parts)));
    });
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="____ (1).txt"; filename*=UTF-8''${encodeURIComponent("สลิป ")}%281%29.txt`,
    );
    expect(res.headers["content-type"]).toBe("application/octet-stream");
    expect((res.body as Buffer).toString()).toBe("hello");
  });

  it("answers range requests, so a video can be seeked", async () => {
    const { file } = (await upload("clip.mp4", "0123456789")).body;
    for (const url of [`${file.src}?view=1`, `/api/files/${file.id}/download`]) {
      const part = await api().get(url).set("Cookie", carol).set("Range", "bytes=2-5");
      expect(part.status, url).toBe(206);
      expect(part.headers["content-range"], url).toBe("bytes 2-5/10");
      expect(part.headers["content-length"], url).toBe("4");
    }
    const whole = await api().get(`${file.src}?view=1`);
    expect(whole.status).toBe(200);
    expect(whole.headers["accept-ranges"]).toBe("bytes");
    expect(whole.headers["content-type"]).toBe("video/mp4");
    expect(whole.headers["cache-control"]).toContain("immutable");
  });

  it("never lets a failed read be cached or pass for the file", async () => {
    const clip = (await upload("clip.mp4", "0123456789")).body.file;
    const image = (await upload("wide.png", await png())).body.file;
    const urls = [`${clip.src}?view=1`, image.src, `/api/files/${clip.id}/download`];
    const expectPlainError = (res: request.Response, status: number, url: string): void => {
      expect(res.status, url).toBe(status);
      expect(res.headers["cache-control"], url).toBe("no-store");
      expect(res.headers["content-type"], url).toContain("text/plain");
      expect(res.headers["content-disposition"], url).toBeUndefined();
    };
    for (const url of urls) {
      const past = await api().get(url).set("Cookie", carol).set("Range", "bytes=99999999-");
      expectPlainError(past, 416, url);
      expect(past.headers["content-range"], url).toMatch(/^bytes \*\/\d+$/);
    }
    // A directory where the bytes should be: there, but not readable as a file.
    for (const src of [clip.src, image.src] as string[]) {
      const [, pool, name] = src.split("/");
      const onDisk = path.join(dir, pool === "img" ? "images" : "files", name.slice(0, 2), name);
      fs.rmSync(onDisk);
      fs.mkdirSync(onDisk);
    }
    for (const url of urls) {
      const res = await api().get(url).set("Cookie", carol);
      expect(res.status, url).toBeGreaterThanOrEqual(400);
      expectPlainError(res, res.status, url);
    }
  });

  it("serves images whole, in part and as a thumbnail", async () => {
    const bytes = await png();
    const { file } = (await upload("wide.png", bytes)).body;
    const whole = await api().get(file.src);
    expect(whole.headers["content-type"]).toBe("image/png");
    expect(whole.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect((whole.body as Buffer).equals(bytes)).toBe(true);
    expect((await api().get(file.src).set("Range", "bytes=0-9")).status).toBe(206);
    const thumb = await api().get(`${file.src}?thumb=1`);
    expect(thumb.headers["content-type"]).toBe("image/webp");
    expect(await sharp(thumb.body as Buffer).metadata()).toMatchObject({ width: 160, height: 80 });
  });

  it("falls back to the image itself when it cannot be scaled", async () => {
    const broken = Buffer.concat([(await png()).subarray(0, 60), Buffer.from("cut short")]);
    const { file } = (await upload("broken.png", broken)).body;
    const res = await api().get(`${file.src}?thumb=1`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
  });

  it("keeps an SVG opened on its own from running scripts", async () => {
    const { file } = (await upload("x.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')).body;
    expect((await api().get(file.src)).headers["content-security-policy"]).toContain("sandbox");
  });

  it("counts files in the project list and guards unregistering", async () => {
    await upload("a.txt", "a");
    const projects = (await api().get("/api/projects").set("Cookie", admin)).body.projects;
    expect(projects[0].file_count).toBe(1);
    const res = await api().delete("/api/projects/alpha").set("Cookie", admin);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/holds 1 file/);
  });
});
