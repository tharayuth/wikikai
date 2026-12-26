import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import request from "supertest";
import { withCallContext } from "../src/lib/callContext.js";
import { onEvent, type WikikaiEvent } from "../src/lib/events.js";
import { findProjectIcon, searchProjectIcons } from "../src/lib/projectIcons.js";
import { buildToolHandlers, type ToolHandlers } from "../src/mcp/handlers.js";
import { ActivityLogStore } from "../src/store/activityLog.js";
import { openDb } from "../src/store/db.js";
import { ImageStore } from "../src/store/images.js";
import { KnowledgeStore } from "../src/store/knowledge.js";
import { PageStore } from "../src/store/pages.js";
import { PermissionStore } from "../src/store/permissions.js";
import { PromptLogStore } from "../src/store/promptLog.js";
import { ShareUserStore } from "../src/store/shareUsers.js";
import { SessionStore, UserStore, type User } from "../src/store/users.js";
import { buildApp } from "../src/web/app.js";

describe("the icon set", () => {
  it("finds an icon by its Lucide name, drawn in the text colour", () => {
    const icon = findProjectIcon("credit-card");
    expect(icon?.name).toBe("credit-card");
    expect(icon?.svg).toContain('stroke="currentColor"');
  });

  it("accepts the spellings agents carry over from other libraries", () => {
    for (const name of ["CreditCard", " credit card ", "credit_card", "lucide:credit-card", "lucide-credit-card"]) {
      expect(findProjectIcon(name)?.name, name).toBe("credit-card");
    }
    // `Building2` is `building-2`, which Lucide has renamed since.
    expect(findProjectIcon("Building2")).toEqual(findProjectIcon("building-2"));
    expect(findProjectIcon("Building2")).not.toBeNull();
  });

  it("follows a renamed icon to its present name", () => {
    expect(findProjectIcon("home")?.name).toBe("house");
  });

  it("knows nothing about other names, markup or object keys", () => {
    for (const name of ["no-such-icon", "", "<svg onload=alert(1)>", "constructor", "__proto__"]) {
      expect(findProjectIcon(name), name).toBeNull();
    }
  });

  it("searches by word, best match first", () => {
    const names = searchProjectIcons("cart", 10).map((i) => i.name);
    expect(names).toContain("shopping-cart");
    expect(searchProjectIcons("server", 5)[0]?.name).toBe("server");
    expect(searchProjectIcons("shopping cart", 5)[0]?.name).toBe("shopping-cart");
    expect(searchProjectIcons("zzzz", 5)).toEqual([]);
  });

  it("offers a starting choice before anything is typed, within the limit", () => {
    expect(searchProjectIcons("", 12)).toHaveLength(12);
    const starters = searchProjectIcons(" ", 100).map((i) => i.name);
    expect(starters).toHaveLength(60);
    expect(new Set(starters).size).toBe(60);
  });

  it("holds only plain shapes, so the portal can draw them inline", () => {
    const all = [..."abcdefghijklmnopqrstuvwxyz"].flatMap((letter) => searchProjectIcons(letter, 10_000));
    expect(new Set(all.map((i) => i.name)).size).toBeGreaterThan(1500);
    for (const { name, svg } of all) {
      expect(svg, name).not.toMatch(/<(?!\/?(?:g|path|circle|rect|ellipse|line|polyline|polygon)\b)|\son\w+=|href/i);
    }
  });
});

describe("KnowledgeStore.setProjectIcon", () => {
  let store: KnowledgeStore;
  const iconOf = (name: string) => store.listProjects().find((p) => p.name === name)?.icon;

  beforeEach(() => {
    store = new KnowledgeStore(openDb(":memory:"));
    store.registerProject("alpha");
  });

  it("starts without one, then stores, changes and clears it", () => {
    expect(iconOf("alpha")).toBeNull();
    expect(store.setProjectIcon("alpha", "CreditCard")).toMatchObject({ name: "alpha", icon: "credit-card" });
    expect(iconOf("alpha")).toBe("credit-card");
    store.setProjectIcon("alpha", null);
    expect(iconOf("alpha")).toBeNull();
  });

  it("survives a rename of the project", () => {
    store.setProjectIcon("alpha", "server");
    store.renameProject("alpha", "beta");
    expect(iconOf("beta")).toBe("server");
  });

  it("refuses an unknown icon and names close ones, leaving the old one", () => {
    store.setProjectIcon("alpha", "server");
    expect(() => store.setProjectIcon("alpha", "cart")).toThrow(/cart.*shopping-cart/s);
    expect(() => store.setProjectIcon("alpha", "zzzz")).toThrow(/zzzz/);
    expect(iconOf("alpha")).toBe("server");
  });

  it("refuses an unknown project instead of creating it", () => {
    expect(() => store.setProjectIcon("nope", "server")).toThrow(/nope.*not found/);
    expect(iconOf("nope")).toBeUndefined();
  });

  it("tells open browsers to reload the project list", () => {
    const seen: WikikaiEvent[] = [];
    const off = onEvent((e) => seen.push(e));
    store.setProjectIcon("alpha", "server");
    off();
    expect(seen).toContainEqual({ type: "knowledge-changed" });
  });

  it("is added to a database from before icons, keeping its projects", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wikikai-icon-db-")), "index.db");
    new KnowledgeStore(openDb(file)).registerProject("old");
    const raw = new Database(file);
    raw.exec("ALTER TABLE projects DROP COLUMN icon");
    raw.close();
    const reopened = new KnowledgeStore(openDb(file));
    expect(reopened.listProjects()).toMatchObject([{ name: "old", icon: null }]);
    reopened.setProjectIcon("old", "server");
    expect(reopened.listProjects()).toMatchObject([{ name: "old", icon: "server" }]);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});

describe("project icons over MCP and REST", () => {
  let dir: string;
  let server: Server;
  let h: ToolHandlers;
  let admin: User;
  let alice: User;
  let carol: User;
  let cookies: Record<"admin" | "alice" | "carol", string>;

  const as = <T>(user: User, fn: () => T): T => withCallContext({ source: "mcp", user_id: user.id }, fn);
  const api = () => request(server);
  const put = (who: keyof typeof cookies, icon: unknown, project = "alpha") =>
    api().put(`/api/projects/${project}/icon`).set("Cookie", cookies[who]).send({ icon });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "wikikai-project-icons-"));
    const db = openDb(":memory:");
    const knowledge = new KnowledgeStore(db);
    const pages = new PageStore(db, path.join(dir, "items"));
    const images = new ImageStore(db, path.join(dir, "images"));
    const promptLog = new PromptLogStore(db);
    const activityLog = new ActivityLogStore(db);
    const users = new UserStore(db);
    const sessions = new SessionStore(db, users);
    const permissions = new PermissionStore(db);
    admin = users.create({ email: "admin@x.test", password: "x", display_name: "Admin", is_admin: true });
    alice = users.create({ email: "alice@x.test", password: "x", display_name: "Alice" });
    carol = users.create({ email: "carol@x.test", password: "x", display_name: "Carol" });
    knowledge.add({ title: "Doc", project: "alpha" });
    knowledge.registerProject("beta");
    permissions.replaceForUser(alice.id, [{ project: "alpha", level: "edit" }], admin.id);
    permissions.replaceForUser(carol.id, [{ project: "alpha", level: "view" }], admin.id);
    h = buildToolHandlers(
      knowledge,
      pages,
      images,
      promptLog,
      activityLog,
      { publicBaseUrl: "http://test/" },
      permissions,
      users,
      db,
    );
    const app = buildApp({
      knowledge,
      pages,
      images,
      promptLog,
      activityLog,
      users,
      sessions,
      permissions,
      shareUsers: new ShareUserStore(db),
      handlers: h,
      publicBaseUrl: "http://test",
      webAuth: true,
    });
    server = app.listen(0);
    const login = async (u: User): Promise<string> =>
      (await api().post("/api/auth/login").send({ email: u.email, password: "x" })).headers["set-cookie"][0];
    cookies = { admin: await login(admin), alice: await login(alice), carol: await login(carol) };
  });
  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lists the projects the caller can see, with icon and document count", async () => {
    await as(admin, () => h.edit_project({ project: "alpha", icon: "server" }));
    expect((await as(admin, () => h.list_projects({}))).projects).toEqual([
      { id: expect.any(Number), name: "alpha", icon: "server", knowledge_count: 1 },
      { id: expect.any(Number), name: "beta", icon: null, knowledge_count: 0 },
    ]);
    expect((await as(carol, () => h.list_projects({}))).projects.map((p) => p.name)).toEqual(["alpha"]);
  });

  it("lets an editor set and clear the icon, and nobody with less access", async () => {
    expect(await as(alice, () => h.edit_project({ project: "alpha", icon: "Rocket" }))).toMatchObject({
      name: "alpha",
      icon: "rocket",
    });
    expect(await as(alice, () => h.edit_project({ project: "alpha", icon: null }))).toMatchObject({ icon: null });
    await expect(as(carol, () => h.edit_project({ project: "alpha", icon: "server" }))).rejects.toThrow(
      /permission|access|edit/i,
    );
    await expect(as(alice, () => h.edit_project({ project: "beta", icon: "server" }))).rejects.toThrow(
      /permission|access|edit/i,
    );
  });

  it("serves the drawing with the project list", async () => {
    expect((await put("alice", "server")).body).toMatchObject({ name: "alpha", icon: "server" });
    const { projects } = (await api().get("/api/projects").set("Cookie", cookies.admin)).body;
    expect(projects[0]).toMatchObject({ name: "alpha", icon: "server", icon_svg: findProjectIcon("server")!.svg });
    expect(projects[1]).toMatchObject({ name: "beta", icon: null, icon_svg: null });
  });

  it("checks access and input on the REST route", async () => {
    expect((await put("carol", "server")).status).toBe(403);
    expect((await put("alice", "server", "beta")).status).toBe(403);
    expect((await api().put("/api/projects/alpha/icon").send({ icon: "server" })).status).toBe(401);
    expect((await put("alice", 7)).status).toBe(400);
    expect((await put("alice", undefined)).status).toBe(400);
    const unknown = await put("alice", "cart");
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toContain("shopping-cart");
    expect((await put("admin", "server", "nope")).status).toBe(400);
  });

  it("searches icons for the portal's picker", async () => {
    const res = await api().get("/api/project-icons?q=cart").set("Cookie", cookies.carol);
    expect(res.status).toBe(200);
    expect(res.body.icons).toContainEqual({ name: "shopping-cart", svg: findProjectIcon("shopping-cart")!.svg });
    expect((await api().get("/api/project-icons").set("Cookie", cookies.carol)).body.icons.length).toBeGreaterThan(20);
    expect((await api().get("/api/project-icons?q=cart")).status).toBe(401);
  });
});
