import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import request from "supertest";
import sharp from "sharp";
import { withCallContext } from "../src/lib/callContext.js";
import { UploadTicketStore } from "../src/lib/uploadTickets.js";
import { ActivityLogStore } from "../src/store/activityLog.js";
import { openDb, type Db } from "../src/store/db.js";
import { FileStore } from "../src/store/files.js";
import { ImageStore } from "../src/store/images.js";
import { KnowledgeStore } from "../src/store/knowledge.js";
import { PageStore } from "../src/store/pages.js";
import { PermissionStore } from "../src/store/permissions.js";
import { PromptLogStore } from "../src/store/promptLog.js";
import { ShareUserStore } from "../src/store/shareUsers.js";
import { SessionStore, UserStore } from "../src/store/users.js";
import { buildToolHandlers, type ToolHandlers } from "../src/mcp/handlers.js";
import { buildApp } from "../src/web/app.js";

describe("project file tools", () => {
  let dir: string;
  let db: Db;
  let server: Server;
  let h: ToolHandlers;
  let knowledge: KnowledgeStore;
  let pages: PageStore;
  let permissions: PermissionStore;
  let alice: number; // edits alpha
  let carol: number; // views alpha
  let admin: number;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wikikai-file-tools-")));
    db = openDb(":memory:");
    knowledge = new KnowledgeStore(db);
    pages = new PageStore(db, path.join(dir, "items"));
    const images = new ImageStore(db, path.join(dir, "images"));
    const files = new FileStore(db, path.join(dir, "files"));
    const promptLog = new PromptLogStore(db);
    const activityLog = new ActivityLogStore(db);
    const users = new UserStore(db);
    permissions = new PermissionStore(db);
    const uploadTickets = new UploadTicketStore();
    h = buildToolHandlers(
      knowledge, pages, images, promptLog, activityLog,
      { publicBaseUrl: "http://wiki.test", uploadTickets, imageImportEnabled: true, imageImportRoots: [dir] },
      permissions, users, db, files,
    );
    server = buildApp({
      knowledge, pages, images, files, promptLog, activityLog, users, permissions, uploadTickets,
      sessions: new SessionStore(db, users),
      shareUsers: new ShareUserStore(db),
      handlers: h,
      publicBaseUrl: "http://wiki.test",
      webAuth: true,
    }).listen(0);
    const user = (name: string, is_admin = false) =>
      users.create({ email: `${name}@x.test`, password: "pw", display_name: name, is_admin }).id;
    admin = user("admin", true);
    alice = user("alice");
    carol = user("carol");
    knowledge.registerProject("alpha");
    knowledge.registerProject("beta");
    permissions.replaceForUser(alice, [{ project: "alpha", level: "edit" }], admin);
    permissions.replaceForUser(carol, [{ project: "alpha", level: "view" }], admin);
  });
  afterEach(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const as = <T>(user_id: number, fn: () => Promise<T>): Promise<T> => withCallContext({ source: "mcp", user_id }, fn);
  const onDisk = (name: string, body: string | Buffer): string => {
    fs.writeFileSync(path.join(dir, name), body);
    return path.join(dir, name);
  };
  const png = () => sharp({ create: { width: 8, height: 8, channels: 3, background: "#268" } }).png().toBuffer();
  const send = (link: string, query: string, body: Buffer | string) =>
    request(server)
      .post(new URL(link).pathname + query)
      .set("Content-Type", "application/x-www-form-urlencoded")
      .send(Buffer.from(body).toString("latin1"))
      .then((res) => res);

  it("imports into a project folder and says where", async () => {
    const file = await as(alice, () =>
      h.add_file({ path: onDisk("slip.pdf", "pdf"), project: "alpha", folder: "payment/slips" }),
    );
    expect(file).toMatchObject({ path: "payment/slips/slip.pdf", file_id: expect.any(Number) });
    expect(file).not.toHaveProperty("existing");
    const image = await as(alice, async () =>
      h.add_image({ path: onDisk("login.png", await png()), alt: "Login screen", project: "alpha" }),
    );
    expect(image.path).toBe("login.png");
    const again = await as(alice, () => h.add_file({ path: onDisk("copy.pdf", "pdf"), project: "alpha", folder: "elsewhere" }));
    expect(again).toMatchObject({ path: "payment/slips/slip.pdf", existing: true });
    expect((await as(alice, () => h.list_files({ project: "alpha" }))).total).toBe(2);
    // The folder of an upload that stayed where it was is not made.
    expect(db.prepare(`SELECT name FROM file_folders ORDER BY name`).pluck().all()).toEqual(["payment", "slips"]);
  });

  it("leaves an upload without a project unfiled until a page uses it", async () => {
    const file = await as(alice, () => h.add_file({ path: onDisk("a.txt", "a") }));
    expect(file).not.toHaveProperty("path");
    expect((await h.list_files({ project: "alpha" })).total).toBe(0);
    const doc = await as(alice, () => h.add_knowledge({ title: "Doc", project: "alpha", first_page: { title: "P", content: file.fence } }));
    const { files } = await h.list_files({ project: "alpha" });
    expect(files).toMatchObject([{ path: `Documents/&${doc.id} Doc/a.txt`, used_by: { pages: [expect.any(Number)], tasks: [] } }]);
  });

  it("logs one row per upload, under the project when there is one", async () => {
    await as(alice, () => h.add_file({ path: onDisk("a.txt", "a"), project: "alpha" }));
    await as(alice, () => h.add_file({ path: onDisk("b.txt", "b") }));
    const rows = db.prepare(`SELECT target, task_title, user_id FROM activity_log WHERE action = 'upload' ORDER BY id`).all();
    expect(rows).toEqual([
      { target: "file", task_title: "a.txt", user_id: alice },
      { target: "file", task_title: null, user_id: alice },
    ]);
  });

  it("refuses a place it could not use before anything is stored", async () => {
    const file = onDisk("a.txt", "a");
    const add = (user: number, place: { project?: string; folder?: string }) => as(user, () => h.add_file({ path: file, ...place }));
    await expect(add(carol, { project: "alpha" })).rejects.toThrow();
    await expect(add(alice, { project: "beta" })).rejects.toThrow();
    await expect(add(alice, { folder: "x" })).rejects.toThrow(/`folder` needs `project`/);
    await expect(add(admin, { project: "nope" })).rejects.toThrow(/not found/);
    await expect(add(alice, { project: "alpha", folder: "Documents" })).rejects.toThrow(/Documents/);
    await expect(as(carol, () => h.get_upload_url({ project: "alpha" }))).rejects.toThrow();
    expect(db.prepare(`SELECT COUNT(*) FROM files`).pluck().get()).toBe(0);
  });

  it("sends curl uploads to the folder the link was made for", async () => {
    const link = await as(alice, () => h.get_upload_url({ project: "alpha", folder: "shots" }));
    const file = await send(link.file_url, "?name=a.txt", "abc");
    expect(file.status).toBe(201);
    expect(file.body).toMatchObject({ path: "shots/a.txt", file_id: expect.any(Number) });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    expect((await send(link.image_url, "?alt=Login%20page&name=login.svg", svg)).body.path).toBe("shots/login.svg");
    expect((await send(link.image_url, "?alt=Only%20alt", `${svg} `)).body.path).toBe("shots/Only alt.svg");
  });

  it("checks access again when an upload link is used", async () => {
    const link = await as(alice, () => h.get_upload_url({ project: "alpha" }));
    permissions.replaceForUser(alice, [{ project: "alpha", level: "view" }], admin);
    expect((await send(link.file_url, "?name=a.txt", "abc")).status).toBe(403);
    expect(db.prepare(`SELECT COUNT(*) FROM files`).pluck().get()).toBe(0);
  });

  describe("listing and editing", () => {
    beforeEach(async () => {
      await as(alice, async () => {
        const pdf = await h.add_file({ path: onDisk("a.pdf", "12345"), project: "alpha", folder: "pay/slips" });
        await h.add_file({ path: onDisk("b.mp4", "123"), project: "alpha", folder: "pay" });
        await h.add_file({ path: onDisk("c.txt", "1"), project: "alpha" });
        await h.add_knowledge({ title: "Doc", project: "alpha", first_page: { title: "P", content: pdf.fence } });
      });
    });
    const paths = async (filter: object) =>
      (await as(carol, () => h.list_files({ project: "alpha", ...filter }))).files.map((f) => f.path);

    it("filters by folder, type, text and use", async () => {
      expect(await paths({})).toEqual(["c.txt", "pay/b.mp4", "pay/slips/a.pdf"]);
      expect(await paths({ folder: "PAY" })).toEqual(["pay/b.mp4", "pay/slips/a.pdf"]);
      expect(await paths({ folder: "" })).toHaveLength(3);
      expect(await paths({ type: "video" })).toEqual(["pay/b.mp4"]);
      expect(await paths({ query: "SLIPS" })).toEqual(["pay/slips/a.pdf"]);
      expect(await paths({ unused: true })).toEqual(["c.txt", "pay/b.mp4"]);
      expect(await paths({ unused: false })).toEqual(["pay/slips/a.pdf"]);
      await expect(paths({ folder: "nope" })).rejects.toThrow(/not found/);
    });

    it("counts every match, not just the ones returned", async () => {
      const r = await as(carol, () => h.list_files({ project: "alpha", limit: 1 }));
      expect(r).toMatchObject({ total: 3, total_bytes: 9 });
      expect(r.files).toHaveLength(1);
      expect(r.files[0].url).toMatch(/^http:\/\/wiki\.test\/\?calendar=\d+&view=files&file=\d+$/);
    });

    it("renames and moves, for editors only", async () => {
      const id = (await as(carol, () => h.list_files({ project: "alpha", query: "a.pdf" }))).files[0].id;
      const moved = await as(alice, () => h.edit_file({ id, name: "June", folder: "archive/2026" }));
      expect(moved).toMatchObject({ id, path: "archive/2026/June.pdf" });
      expect((await as(alice, () => h.edit_file({ id, folder: "" }))).path).toBe("June.pdf");
      await expect(as(carol, () => h.edit_file({ id, name: "x" }))).rejects.toThrow();
      await expect(as(alice, () => h.edit_file({ id }))).rejects.toThrow(/nothing to change/);
      await expect(as(alice, () => h.edit_file({ id: 9999, name: "x" }))).rejects.toThrow(/file 9999 not found/);
    });

    it("makes no folder when the rename is refused", async () => {
      const id = (await as(carol, () => h.list_files({ project: "alpha", query: "c.txt" }))).files[0].id;
      await expect(as(alice, () => h.edit_file({ id, name: "a/b", folder: "new" }))).rejects.toThrow(/not a valid name/);
      expect(db.prepare(`SELECT COUNT(*) FROM file_folders WHERE name = 'new'`).pluck().get()).toBe(0);
    });

    it("hides a project the caller cannot see", async () => {
      await expect(as(alice, () => h.list_files({ project: "beta" }))).rejects.toThrow();
    });
  });
});
