import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { openDb } from "../src/store/db.js";
import { KnowledgeStore } from "../src/store/knowledge.js";
import { PageStore } from "../src/store/pages.js";
import { ImageStore } from "../src/store/images.js";
import { PromptLogStore } from "../src/store/promptLog.js";
import { ActivityLogStore } from "../src/store/activityLog.js";
import { SessionStore, UserStore } from "../src/store/users.js";
import { PermissionStore } from "../src/store/permissions.js";
import { ShareUserStore } from "../src/store/shareUsers.js";
import { FileStore } from "../src/store/files.js";
import { buildToolHandlers } from "../src/mcp/handlers.js";
import { buildApp } from "../src/web/app.js";
import { sealSecret } from "../src/lib/secret.js";
import type { Express } from "express";
import type { Server } from "node:http";

/**
 * supertest opens a fresh ephemeral server for every `req(app)` call.
 * This file makes well over a hundred of them, and once the suite grew
 * past a certain size that churn started losing the occasional socket
 * under parallel load — surfacing as "Parse Error: Expected HTTP/" or a
 * stray 404 on whichever test happened to be unlucky.
 *
 * Bind one server per app and reuse it. Servers are closed after each
 * test, since the apps themselves are rebuilt in `beforeEach`.
 */
const servers = new Map<Express, Server>();
function req(app: Express) {
  let server = servers.get(app);
  if (!server) {
    server = app.listen(0);
    servers.set(app, server);
  }
  return request(server);
}
async function closeServers(): Promise<void> {
  const open = [...servers.values()];
  servers.clear();
  await Promise.all(
    open.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
}

describe("HTTP routes", () => {
  let tmpDir: string;
  let knowledge: KnowledgeStore;
  let shareUsers: ShareUserStore;
  let files: FileStore;
  let pages: PageStore;
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aim-web-"));
    const db = openDb(":memory:");
    knowledge = new KnowledgeStore(db);
    pages = new PageStore(db, tmpDir);
    const images = new ImageStore(db, path.join(tmpDir, "images"));
    const promptLog = new PromptLogStore(db);
    const activityLog = new ActivityLogStore(db);
    const users = new UserStore(db);
    const sessions = new SessionStore(db, users);
    const permissions = new PermissionStore(db);
    shareUsers = new ShareUserStore(db);
    files = new FileStore(db, path.join(tmpDir, "files"));
    const handlers = buildToolHandlers(knowledge, pages, images, promptLog, activityLog, { publicBaseUrl: "http://test" }, permissions, users, db, files);
    app = buildApp({ knowledge, pages, images, promptLog, activityLog, users, sessions, permissions, shareUsers, files, handlers, publicBaseUrl: "http://test" });
  });

  afterEach(async () => {
    await closeServers();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("GET /api/projects/:id/calendar", () => {
    it("returns the project's days and 404s an unknown project", async () => {
      const k = knowledge.add({ title: "Doc", project: "alpha" });
      pages.add({ knowledge_id: k.id, title: "Intro", content: "x" });
      const pid = (await req(app).get("/api/projects")).body.projects.find(
        (p: { name: string }) => p.name === "alpha",
      ).id as number;
      const today = new Date().toISOString().slice(0, 10);
      const res = await req(app)
        .get(`/api/projects/${pid}/calendar`)
        .query({ from: today, to: today, tz: "UTC" });
      expect(res.status).toBe(200);
      expect(res.body.project).toEqual({ id: pid, name: "alpha" });
      expect(res.body.days[0].knowledge[0]).toMatchObject({ id: k.id, title: "Doc" });

      const missing = await req(app)
        .get("/api/projects/9999/calendar")
        .query({ from: today, to: today });
      expect(missing.status).toBe(404);
      const bad = await req(app).get(`/api/projects/${pid}/calendar`).query({ from: today });
      expect(bad.status).toBe(400);
    });
  });

  describe("POST /api/secrets/reveal (fallback for insecure contexts)", () => {
    it("decrypts an envelope with the given key and never with a wrong one", async () => {
      const env = await sealSecret("s3cret", "pw", { label: "L" });
      const ok = await req(app).post("/api/secrets/reveal").send({ envelope: env, key: "pw" });
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ text: "s3cret" });
      const bad = await req(app).post("/api/secrets/reveal").send({ envelope: env, key: "nope" });
      expect(bad.status).toBe(400);
      expect(bad.body.error).toMatch(/wrong key/);
    });

    it("rejects a malformed request", async () => {
      const r = await req(app).post("/api/secrets/reveal").send({ envelope: { v: 1 }, key: "pw" });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/missing/);
      const noKey = await req(app).post("/api/secrets/reveal").send({ envelope: {} });
      expect(noKey.status).toBe(400);
    });
  });

  describe("auth (opt-in)", () => {
    it("/api/auth/me returns null user when no session", async () => {
      const res = await req(app).get("/api/auth/me");
      expect(res.status).toBe(200);
      expect(res.body.user).toBeNull();
      expect(res.body.auth_enabled).toBe(false);
    });

    it("admin CRUD + last-admin guard", async () => {
      const db = openDb(":memory:");
      const knowledge = new KnowledgeStore(db);
      const pages = new PageStore(db, tmpDir);
      const images = new ImageStore(db, path.join(tmpDir, "ad-images"));
      const promptLog = new PromptLogStore(db);
      const activityLog = new ActivityLogStore(db);
      const users = new UserStore(db);
      const sessions = new SessionStore(db, users);
      const permissions = new PermissionStore(db);
      users.create({
        email: "admin",
        password: "12345",
        display_name: "Admin",
        is_admin: true,
      });
      const handlers = buildToolHandlers(
        knowledge,
        pages,
        images,
        promptLog,
        activityLog,
        { publicBaseUrl: "http://test" },
        permissions,
        users,
        db,
      );
      const adminApp = buildApp({
        knowledge,
        pages,
        images,
        promptLog,
        activityLog,
        users,
        sessions,
        permissions,
        handlers,
        publicBaseUrl: "http://test",
        webAuth: true,
      });

      // Log in as admin
      let res = await req(adminApp)
        .post("/api/auth/login")
        .send({ email: "admin", password: "12345" });
      const cookie = res.headers["set-cookie"][0];

      // List → just admin
      res = await req(adminApp)
        .get("/api/admin/users")
        .set("Cookie", cookie);
      expect(res.status).toBe(200);
      expect(res.body.users).toHaveLength(1);
      expect(res.body.users[0].email).toBe("admin");
      expect(res.body.users[0].mcp_token).toBeTruthy();

      // Create a member
      res = await req(adminApp)
        .post("/api/admin/users")
        .set("Cookie", cookie)
        .send({
          email: "alice",
          password: "secret",
          display_name: "Alice",
        });
      expect(res.status).toBe(200);
      const aliceId = res.body.user.id;
      expect(res.body.user.is_admin).toBe(false);
      expect(res.body.user.mcp_token).toBeTruthy();

      // Update Alice's name + password
      res = await req(adminApp)
        .patch(`/api/admin/users/${aliceId}`)
        .set("Cookie", cookie)
        .send({ display_name: "Alice in WL", password: "newpw" });
      expect(res.body.user.display_name).toBe("Alice in WL");

      // Regenerate Alice's MCP token
      const oldTok = res.body.user.mcp_token;
      res = await req(adminApp)
        .post(`/api/admin/users/${aliceId}/regenerate-mcp-token`)
        .set("Cookie", cookie);
      expect(res.body.mcp_token).toBeTruthy();
      expect(res.body.mcp_token).not.toBe(oldTok);

      // Last-admin guard: try to demote admin → 400
      res = await req(adminApp)
        .patch("/api/admin/users/1")
        .set("Cookie", cookie)
        .send({ is_admin: false });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/last admin/);

      // Last-admin guard: try to delete admin → 400
      res = await req(adminApp)
        .delete("/api/admin/users/1")
        .set("Cookie", cookie);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/yourself|last admin/);

      // Non-admin gating: alice logs in, /api/admin/users → 403
      res = await req(adminApp)
        .post("/api/auth/login")
        .send({ email: "alice", password: "newpw" });
      const aliceCookie = res.headers["set-cookie"][0];
      res = await req(adminApp)
        .get("/api/admin/users")
        .set("Cookie", aliceCookie);
      expect(res.status).toBe(403);

      // Delete Alice via admin
      res = await req(adminApp)
        .delete(`/api/admin/users/${aliceId}`)
        .set("Cookie", cookie);
      expect(res.status).toBe(200);
      // Alice's session should be gone now (FK CASCADE on sessions)
      res = await req(adminApp)
        .get("/api/auth/me")
        .set("Cookie", aliceCookie);
      expect(res.body.user).toBeNull();
    });

    it("admin permissions CRUD", async () => {
      const db = openDb(":memory:");
      const knowledge = new KnowledgeStore(db);
      const pages = new PageStore(db, tmpDir);
      const images = new ImageStore(db, path.join(tmpDir, "pp-images"));
      const promptLog = new PromptLogStore(db);
      const activityLog = new ActivityLogStore(db);
      const users = new UserStore(db);
      const sessions = new SessionStore(db, users);
      const permissions = new PermissionStore(db);
      users.create({
        email: "admin",
        password: "12345",
        display_name: "Admin",
        is_admin: true,
      });
      const handlers = buildToolHandlers(
        knowledge,
        pages,
        images,
        promptLog,
        activityLog,
        { publicBaseUrl: "http://test" },
        permissions,
        users,
        db,
      );
      const adminApp = buildApp({
        knowledge,
        pages,
        images,
        promptLog,
        activityLog,
        users,
        sessions,
        permissions,
        handlers,
        publicBaseUrl: "http://test",
        webAuth: true,
      });

      // Log in as admin
      let res = await req(adminApp)
        .post("/api/auth/login")
        .send({ email: "admin", password: "12345" });
      const cookie = res.headers["set-cookie"][0];

      // Create alice
      res = await req(adminApp)
        .post("/api/admin/users")
        .set("Cookie", cookie)
        .send({ email: "alice", password: "pw", display_name: "Alice" });
      const aliceId = res.body.user.id;

      // Register two projects
      await req(adminApp)
        .post("/api/projects").set("Cookie", cookie).send({ name: "examples" });
      await req(adminApp)
        .post("/api/projects").set("Cookie", cookie).send({ name: "secret" });

      // GET → empty
      res = await req(adminApp)
        .get(`/api/admin/users/${aliceId}/permissions`)
        .set("Cookie", cookie);
      expect(res.status).toBe(200);
      expect(res.body.permissions).toEqual([]);

      // PUT replaces
      res = await req(adminApp)
        .put(`/api/admin/users/${aliceId}/permissions`)
        .set("Cookie", cookie)
        .send({
          permissions: [
            { project: "examples", level: "view" },
            { project: "secret",   level: "edit" },
          ],
        });
      expect(res.status).toBe(200);

      res = await req(adminApp)
        .get(`/api/admin/users/${aliceId}/permissions`)
        .set("Cookie", cookie);
      expect(res.body.permissions).toEqual([
        { project: "examples", level: "view" },
        { project: "secret",   level: "edit" },
      ]);

      // PUT with smaller list revokes the missing one
      await req(adminApp)
        .put(`/api/admin/users/${aliceId}/permissions`)
        .set("Cookie", cookie)
        .send({ permissions: [{ project: "examples", level: "edit" }] });
      res = await req(adminApp)
        .get(`/api/admin/users/${aliceId}/permissions`)
        .set("Cookie", cookie);
      expect(res.body.permissions).toEqual([{ project: "examples", level: "edit" }]);

      // Non-admin (alice) cannot touch the endpoint
      res = await req(adminApp)
        .post("/api/auth/login")
        .send({ email: "alice", password: "pw" });
      const aliceCookie = res.headers["set-cookie"][0];
      res = await req(adminApp)
        .get(`/api/admin/users/${aliceId}/permissions`)
        .set("Cookie", aliceCookie);
      expect(res.status).toBe(403);

      // Invalid level → 400
      res = await req(adminApp)
        .put(`/api/admin/users/${aliceId}/permissions`)
        .set("Cookie", cookie)
        .send({ permissions: [{ project: "examples", level: "bogus" }] });
      expect(res.status).toBe(400);

      // Unknown project → 400 (FK violation)
      res = await req(adminApp)
        .put(`/api/admin/users/${aliceId}/permissions`)
        .set("Cookie", cookie)
        .send({ permissions: [{ project: "nope", level: "view" }] });
      expect(res.status).toBe(400);
    });

    it("login → me → logout flow", async () => {
      // Set up a user
      const db = openDb(":memory:");
      const knowledge = new KnowledgeStore(db);
      const pages = new PageStore(db, tmpDir);
      const images = new ImageStore(db, path.join(tmpDir, "auth-images"));
      const promptLog = new PromptLogStore(db);
      const activityLog = new ActivityLogStore(db);
      const users = new UserStore(db);
      const sessions = new SessionStore(db, users);
      const permissions = new PermissionStore(db);
      users.create({
        email: "alice@example.com",
        password: "correct-horse-battery-staple",
        display_name: "Alice",
      });
      const handlers = buildToolHandlers(
        knowledge,
        pages,
        images,
        promptLog,
        activityLog,
        { publicBaseUrl: "http://test" },
        permissions,
        users,
        db,
      );
      const authApp = buildApp({
        knowledge,
        pages,
        images,
        promptLog,
        activityLog,
        users,
        sessions,
        permissions,
        handlers,
        publicBaseUrl: "http://test",
        webAuth: true,
      });

      // Wrong password → 401
      let res = await req(authApp)
        .post("/api/auth/login")
        .send({ email: "alice@example.com", password: "wrong" });
      expect(res.status).toBe(401);

      // Correct → 200 + Set-Cookie
      res = await req(authApp)
        .post("/api/auth/login")
        .send({ email: "alice@example.com", password: "correct-horse-battery-staple" });
      expect(res.status).toBe(200);
      expect(res.body.user.email).toBe("alice@example.com");
      const cookie = res.headers["set-cookie"][0];
      expect(cookie).toMatch(/wikikai_session=/);

      // /api/auth/me with cookie → user info
      res = await req(authApp).get("/api/auth/me").set("Cookie", cookie);
      expect(res.body.user.email).toBe("alice@example.com");
      expect(res.body.auth_enabled).toBe(true);

      // Anonymous /api/knowledge → 401
      res = await req(authApp).get("/api/knowledge");
      expect(res.status).toBe(401);

      // With cookie → 200
      res = await req(authApp).get("/api/knowledge").set("Cookie", cookie);
      expect(res.status).toBe(200);

      // Logout clears cookie + session
      res = await req(authApp)
        .post("/api/auth/logout")
        .set("Cookie", cookie);
      expect(res.status).toBe(200);
      expect(res.headers["set-cookie"][0]).toMatch(/Max-Age=0/);
    });

    it("non-admin sees only knowledge in projects they have view+ on", async () => {
      const db = openDb(":memory:");
      const knowledge = new KnowledgeStore(db);
      const pages = new PageStore(db, tmpDir);
      const images = new ImageStore(db, path.join(tmpDir, "rg-images"));
      const promptLog = new PromptLogStore(db);
      const activityLog = new ActivityLogStore(db);
      const users = new UserStore(db);
      const sessions = new SessionStore(db, users);
      const permissions = new PermissionStore(db);
      users.create({
        email: "admin", password: "12345", display_name: "Admin", is_admin: true,
      });
      const handlers = buildToolHandlers(
        knowledge, pages, images, promptLog, activityLog,
        { publicBaseUrl: "http://test" },
        permissions,
        users,
        db,
      );
      const authApp = buildApp({
        knowledge, pages, images, promptLog, activityLog,
        users, sessions, permissions, handlers,
        publicBaseUrl: "http://test", webAuth: true,
      });

      // Admin login
      let res = await req(authApp).post("/api/auth/login")
        .send({ email: "admin", password: "12345" });
      const cookie = res.headers["set-cookie"][0];

      // Register projects
      await req(authApp).post("/api/projects").set("Cookie", cookie).send({ name: "alpha" });
      await req(authApp).post("/api/projects").set("Cookie", cookie).send({ name: "beta" });

      // Two knowledge docs in different projects
      const kA = knowledge.add({ title: "A", project: "alpha" });
      const kB = knowledge.add({ title: "B", project: "beta" });

      // Create alice and grant view on alpha only
      res = await req(authApp).post("/api/admin/users").set("Cookie", cookie)
        .send({ email: "alice", password: "pw", display_name: "Alice" });
      const aliceId = res.body.user.id;
      await req(authApp).put(`/api/admin/users/${aliceId}/permissions`).set("Cookie", cookie)
        .send({ permissions: [{ project: "alpha", level: "view" }] });

      // Alice login
      res = await req(authApp).post("/api/auth/login").send({ email: "alice", password: "pw" });
      const aliceCookie = res.headers["set-cookie"][0];

      // /api/knowledge → only A
      res = await req(authApp).get("/api/knowledge").set("Cookie", aliceCookie);
      expect(res.body.map((k: { title: string }) => k.title)).toEqual(["A"]);

      // GET /api/knowledge/:kA → 200
      res = await req(authApp).get(`/api/knowledge/${kA.id}`).set("Cookie", aliceCookie);
      expect(res.status).toBe(200);

      // GET /api/knowledge/:kB → 403
      res = await req(authApp).get(`/api/knowledge/${kB.id}`).set("Cookie", aliceCookie);
      expect(res.status).toBe(403);

      // GET /api/pages/:pid for a page inside kB → 403
      const pB = pages.add({ knowledge_id: kB.id, title: "P", content: "x" });
      res = await req(authApp).get(`/api/pages/${pB.id}`).set("Cookie", aliceCookie);
      expect(res.status).toBe(403);
    });

    it("view-only user cannot mutate; edit user can; admin can rename project", async () => {
      const db = openDb(":memory:");
      const knowledge = new KnowledgeStore(db);
      const pages = new PageStore(db, tmpDir);
      const images = new ImageStore(db, path.join(tmpDir, "wg-images"));
      const promptLog = new PromptLogStore(db);
      const activityLog = new ActivityLogStore(db);
      const users = new UserStore(db);
      const sessions = new SessionStore(db, users);
      const permissions = new PermissionStore(db);
      users.create({ email: "admin", password: "12345", display_name: "Admin", is_admin: true });

      const handlers = buildToolHandlers(
        knowledge, pages, images, promptLog, activityLog,
        { publicBaseUrl: "http://test" },
        permissions,
        users,
        db,
      );
      const authApp = buildApp({
        knowledge, pages, images, promptLog, activityLog,
        users, sessions, permissions, handlers,
        publicBaseUrl: "http://test", webAuth: true,
      });

      // Admin login
      let res = await req(authApp).post("/api/auth/login")
        .send({ email: "admin", password: "12345" });
      const cookie = res.headers["set-cookie"][0];

      // Projects
      await req(authApp).post("/api/projects").set("Cookie", cookie).send({ name: "alpha" });

      // Knowledge + page in alpha
      const k = knowledge.add({ title: "K", project: "alpha" });
      const p = pages.add({ knowledge_id: k.id, title: "P", content: "x" });

      // Alice
      res = await req(authApp).post("/api/admin/users").set("Cookie", cookie)
        .send({ email: "alice", password: "pw", display_name: "Alice" });
      const aliceId = res.body.user.id;
      await req(authApp).put(`/api/admin/users/${aliceId}/permissions`).set("Cookie", cookie)
        .send({ permissions: [{ project: "alpha", level: "view" }] });

      res = await req(authApp).post("/api/auth/login").send({ email: "alice", password: "pw" });
      const aliceCookie = res.headers["set-cookie"][0];

      // View-only Alice → PATCH page = 403
      res = await req(authApp).patch(`/api/pages/${p.id}`).set("Cookie", aliceCookie)
        .send({ content: "haha" });
      expect(res.status).toBe(403);

      // Upgrade to edit
      await req(authApp).put(`/api/admin/users/${aliceId}/permissions`).set("Cookie", cookie)
        .send({ permissions: [{ project: "alpha", level: "edit" }] });

      // Now PATCH succeeds
      res = await req(authApp).patch(`/api/pages/${p.id}`).set("Cookie", aliceCookie)
        .send({ content: "ok" });
      expect(res.status).toBe(200);

      // Alice DELETE knowledge → 200 with edit
      res = await req(authApp).delete(`/api/knowledge/${k.id}`).set("Cookie", aliceCookie);
      expect(res.status).toBe(200);
    });

    it("/api/projects returns only visible projects for non-admin", async () => {
      const db = openDb(":memory:");
      const knowledge = new KnowledgeStore(db);
      const pages = new PageStore(db, tmpDir);
      const images = new ImageStore(db, path.join(tmpDir, "p1-images"));
      const promptLog = new PromptLogStore(db);
      const activityLog = new ActivityLogStore(db);
      const users = new UserStore(db);
      const sessions = new SessionStore(db, users);
      const permissions = new PermissionStore(db);
      users.create({
        email: "admin", password: "12345", display_name: "Admin", is_admin: true,
      });
      const handlers = buildToolHandlers(
        knowledge, pages, images, promptLog, activityLog,
        { publicBaseUrl: "http://test" },
        permissions,
        users,
        db,
      );
      const authApp = buildApp({
        knowledge, pages, images, promptLog, activityLog,
        users, sessions, permissions, handlers,
        publicBaseUrl: "http://test", webAuth: true,
      });

      // Admin login
      let res = await req(authApp).post("/api/auth/login")
        .send({ email: "admin", password: "12345" });
      const cookie = res.headers["set-cookie"][0];

      // Register two projects
      await req(authApp).post("/api/projects").set("Cookie", cookie).send({ name: "alpha" });
      await req(authApp).post("/api/projects").set("Cookie", cookie).send({ name: "beta" });

      // Create alice and grant view on alpha only
      res = await req(authApp).post("/api/admin/users").set("Cookie", cookie)
        .send({ email: "alice", password: "pw", display_name: "Alice" });
      const aliceId = res.body.user.id;
      await req(authApp).put(`/api/admin/users/${aliceId}/permissions`).set("Cookie", cookie)
        .send({ permissions: [{ project: "alpha", level: "view" }] });

      // Admin sees both
      res = await req(authApp).get("/api/projects").set("Cookie", cookie);
      expect(res.status).toBe(200);
      expect(res.body.projects.map((p: { name: string }) => p.name).sort())
        .toEqual(["alpha", "beta"]);

      // Alice login
      res = await req(authApp).post("/api/auth/login").send({ email: "alice", password: "pw" });
      const aliceCookie = res.headers["set-cookie"][0];

      // Alice sees only alpha
      res = await req(authApp).get("/api/projects").set("Cookie", aliceCookie);
      expect(res.status).toBe(200);
      expect(res.body.projects.map((p: { name: string }) => p.name)).toEqual(["alpha"]);
    });

    it("/api/projects POST/DELETE is admin-only", async () => {
      const db = openDb(":memory:");
      const knowledge = new KnowledgeStore(db);
      const pages = new PageStore(db, tmpDir);
      const images = new ImageStore(db, path.join(tmpDir, "p2-images"));
      const promptLog = new PromptLogStore(db);
      const activityLog = new ActivityLogStore(db);
      const users = new UserStore(db);
      const sessions = new SessionStore(db, users);
      const permissions = new PermissionStore(db);
      users.create({
        email: "admin", password: "12345", display_name: "Admin", is_admin: true,
      });
      const handlers = buildToolHandlers(
        knowledge, pages, images, promptLog, activityLog,
        { publicBaseUrl: "http://test" },
        permissions,
        users,
        db,
      );
      const authApp = buildApp({
        knowledge, pages, images, promptLog, activityLog,
        users, sessions, permissions, handlers,
        publicBaseUrl: "http://test", webAuth: true,
      });

      // Admin login + register alpha
      let res = await req(authApp).post("/api/auth/login")
        .send({ email: "admin", password: "12345" });
      const cookie = res.headers["set-cookie"][0];
      await req(authApp).post("/api/projects").set("Cookie", cookie).send({ name: "alpha" });

      // Create alice + grant view on alpha
      res = await req(authApp).post("/api/admin/users").set("Cookie", cookie)
        .send({ email: "alice", password: "pw", display_name: "Alice" });
      const aliceId = res.body.user.id;
      await req(authApp).put(`/api/admin/users/${aliceId}/permissions`).set("Cookie", cookie)
        .send({ permissions: [{ project: "alpha", level: "view" }] });

      // Alice login
      res = await req(authApp).post("/api/auth/login").send({ email: "alice", password: "pw" });
      const aliceCookie = res.headers["set-cookie"][0];

      // Alice POST /api/projects → 403
      res = await req(authApp).post("/api/projects").set("Cookie", aliceCookie).send({ name: "x" });
      expect(res.status).toBe(403);

      // Alice DELETE /api/projects/alpha → 403
      res = await req(authApp).delete("/api/projects/alpha").set("Cookie", aliceCookie);
      expect(res.status).toBe(403);
    });

    it("/api/activity-log filters by visible projects", async () => {
      const db = openDb(":memory:");
      const knowledge = new KnowledgeStore(db);
      const pages = new PageStore(db, tmpDir);
      const images = new ImageStore(db, path.join(tmpDir, "p3-images"));
      const promptLog = new PromptLogStore(db);
      const activityLog = new ActivityLogStore(db);
      const users = new UserStore(db);
      const sessions = new SessionStore(db, users);
      const permissions = new PermissionStore(db);
      users.create({
        email: "admin", password: "12345", display_name: "Admin", is_admin: true,
      });
      const handlers = buildToolHandlers(
        knowledge, pages, images, promptLog, activityLog,
        { publicBaseUrl: "http://test" },
        permissions,
        users,
        db,
      );
      const authApp = buildApp({
        knowledge, pages, images, promptLog, activityLog,
        users, sessions, permissions, handlers,
        publicBaseUrl: "http://test", webAuth: true,
      });

      // Admin login
      let res = await req(authApp).post("/api/auth/login")
        .send({ email: "admin", password: "12345" });
      const cookie = res.headers["set-cookie"][0];

      // Register projects
      await req(authApp).post("/api/projects").set("Cookie", cookie).send({ name: "alpha" });
      await req(authApp).post("/api/projects").set("Cookie", cookie).send({ name: "beta" });

      // Knowledge + page in each project
      const kA = knowledge.add({ title: "A", project: "alpha" });
      const kB = knowledge.add({ title: "B", project: "beta" });
      const pA = pages.add({ knowledge_id: kA.id, title: "PA", content: "x" });
      const pB = pages.add({ knowledge_id: kB.id, title: "PB", content: "y" });

      // Make an edit through the API in each so activity_log rows are written
      res = await req(authApp).patch(`/api/pages/${pA.id}`).set("Cookie", cookie)
        .send({ content: "x2" });
      expect(res.status).toBe(200);
      res = await req(authApp).patch(`/api/pages/${pB.id}`).set("Cookie", cookie)
        .send({ content: "y2" });
      expect(res.status).toBe(200);

      // Create alice + grant view on alpha only
      res = await req(authApp).post("/api/admin/users").set("Cookie", cookie)
        .send({ email: "alice", password: "pw", display_name: "Alice" });
      const aliceId = res.body.user.id;
      await req(authApp).put(`/api/admin/users/${aliceId}/permissions`).set("Cookie", cookie)
        .send({ permissions: [{ project: "alpha", level: "view" }] });

      // Alice login
      res = await req(authApp).post("/api/auth/login").send({ email: "alice", password: "pw" });
      const aliceCookie = res.headers["set-cookie"][0];

      // Alice /api/activity → no rows with knowledge_id === kB.id
      res = await req(authApp).get("/api/activity").set("Cookie", aliceCookie);
      expect(res.status).toBe(200);
      const entries = res.body.entries as { knowledge_id: number | null }[];
      expect(entries.some((e) => e.knowledge_id === kB.id)).toBe(false);
      // Should still see kA rows
      expect(entries.some((e) => e.knowledge_id === kA.id)).toBe(true);
    });
  });

  it("GET / responds (built dist OR backend-only placeholder)", async () => {
    const res = await req(app).get("/");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/html/);
  });

  it("GET /api/knowledge returns []", async () => {
    const res = await req(app).get("/api/knowledge");
    expect(res.body).toEqual([]);
  });

  it("GET /api/knowledge/:id with pages", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    pages.add({ knowledge_id: k.id, title: "P1", content: "a" });
    pages.add({ knowledge_id: k.id, title: "P2", content: "b" });
    const res = await req(app).get(`/api/knowledge/${k.id}`);
    expect(res.status).toBe(200);
    expect(res.body.pages).toHaveLength(2);
    expect(res.body.pages[0]).toHaveProperty("url");
  });

  it("GET /api/knowledge/:id returns 404 for missing", async () => {
    const res = await req(app).get(`/api/knowledge/9999`);
    expect(res.status).toBe(404);
  });

  it("PATCH /api/knowledge/:id updates tags and tag filter finds it", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const updated = await req(app)
      .patch(`/api/knowledge/${k.id}`)
      .send({ tags: ["roadmap", "urgent"] });
    expect(updated.status).toBe(200);

    const detail = await req(app).get(`/api/knowledge/${k.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.tags).toEqual(["roadmap", "urgent"]);

    const matching = await req(app).get("/api/knowledge?tag=urgent");
    expect(matching.status).toBe(200);
    expect(matching.body.map((item: { id: number }) => item.id)).toEqual([k.id]);

    const missing = await req(app).get("/api/knowledge?tag=backlog");
    expect(missing.status).toBe(200);
    expect(missing.body).toEqual([]);
  });

  it("POST /api/knowledge/:id/pages adds an empty page", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const res = await req(app)
      .post(`/api/knowledge/${k.id}/pages`)
      .send({ title: "New page" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ knowledge_id: k.id, position: 1 });
    expect(res.body).toHaveProperty("url");
    // The page now shows up in the knowledge's page list.
    const list = await req(app).get(`/api/knowledge/${k.id}`);
    expect(list.body.pages).toHaveLength(1);
    expect(list.body.pages[0].title).toBe("New page");
  });

  it("POST /api/knowledge/:id/pages requires a title", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const res = await req(app)
      .post(`/api/knowledge/${k.id}/pages`)
      .send({ title: "   " });
    expect(res.status).toBe(400);
  });

  it("POST /api/knowledge/:id/pages returns 404 for missing knowledge", async () => {
    const res = await req(app)
      .post(`/api/knowledge/9999/pages`)
      .send({ title: "X" });
    expect(res.status).toBe(404);
  });

  it("POST /api/pages/:pid/move moves a page to another knowledge", async () => {
    const k1 = knowledge.add({ title: "K1", project: "examples" });
    const k2 = knowledge.add({ title: "K2", project: "examples" });
    const p = pages.add({ knowledge_id: k1.id, title: "P", content: "body" });
    pages.add({ knowledge_id: k2.id, title: "X", content: "" });

    const res = await req(app)
      .post(`/api/pages/${p.id}/move`)
      .send({ knowledge_id: k2.id });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      from_knowledge_id: k1.id,
      to_knowledge_id: k2.id,
      position: 2,
    });

    const src = await req(app).get(`/api/knowledge/${k1.id}`);
    expect(src.body.pages).toHaveLength(0);
    const dst = await req(app).get(`/api/knowledge/${k2.id}`);
    expect(dst.body.pages.map((pg: { title: string }) => pg.title)).toEqual([
      "X",
      "P",
    ]);
  });

  it("POST /api/pages/:pid/move rejects same-knowledge + bad input", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const p = pages.add({ knowledge_id: k.id, title: "P", content: "" });

    const same = await req(app)
      .post(`/api/pages/${p.id}/move`)
      .send({ knowledge_id: k.id });
    expect(same.status).toBe(400);

    const noKid = await req(app).post(`/api/pages/${p.id}/move`).send({});
    expect(noKid.status).toBe(400);

    const missingTarget = await req(app)
      .post(`/api/pages/${p.id}/move`)
      .send({ knowledge_id: 9999 });
    expect(missingTarget.status).toBe(404);

    const missingPage = await req(app)
      .post(`/api/pages/9999/move`)
      .send({ knowledge_id: k.id });
    expect(missingPage.status).toBe(404);
  });

  it("GET /api/knowledge/:id/outline returns heading tree", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    pages.add({ knowledge_id: k.id, title: "P", content: "# T\n\n## A\n\n## B" });
    const res = await req(app).get(`/api/knowledge/${k.id}/outline`);
    expect(res.status).toBe(200);
    expect(res.body.pages[0].headings).toHaveLength(3);
  });

  it("GET /api/pages/:pid + rendered + raw", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const p = pages.add({ knowledge_id: k.id, title: "P", content: "# H\n\ntext" });

    const meta = await req(app).get(`/api/pages/${p.id}`);
    expect(meta.body.title).toBe("P");
    expect(meta.body.content).toContain("text");
    expect(meta.body.total_lines).toBe(3);

    const rendered = await req(app).get(`/api/pages/${p.id}/rendered`);
    expect(rendered.text).toContain("<h1");

    const raw = await req(app).get(`/api/pages/${p.id}/raw`);
    expect(raw.text).toBe("# H\n\ntext");
  });

  // Cloudflare rewrites addresses in a text/html response into
  // `[email protected]` links unless it carries `no-transform`, and the SPA
  // inserts rendered pages with innerHTML, so its decode script never runs.
  it("marks page HTML no-transform so a proxy leaves emails alone", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const p = pages.add({
      knowledge_id: k.id,
      title: "P",
      content:
        "mail kai@example.com\n\n```mermaid\nflowchart LR\n  A-->B\n```\n\n" +
        '```chart\n{"type":"bar","data":{"labels":["a"],"datasets":[{"data":[1]}]}}\n```\n',
    });
    const token = (await req(app).post(`/api/knowledge/${k.id}/share`)).body
      .share_token as string;
    for (const url of [
      `/api/pages/${p.id}/rendered`,
      `/mermaid/${p.id}/0`,
      `/chart/${p.id}/0`,
      `/api/share/${token}/pages/${p.id}/rendered`,
      `/share/${token}/mermaid/${p.id}/0`,
      `/share/${token}/chart/${p.id}/0`,
    ]) {
      const r = await req(app).get(url);
      expect(r.status, url).toBe(200);
      expect(r.headers["cache-control"], url).toMatch(/\bno-transform\b/);
    }
  });

  it("GET /api/blocks/:id/content returns raw inner for a fence block", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const p = pages.add({
      knowledge_id: k.id,
      title: "P",
      content: "```typescript\nconst x = 1;\n```\n",
    });
    // Re-read after injectBlockIds stamps the {@N}.
    const md = pages.get(p.id)!.content;
    const id = Number(/\{@(\d+)\}/.exec(md)![1]);
    const res = await req(app).get(`/api/blocks/${id}/content`);
    expect(res.status).toBe(200);
    expect(res.text).toBe("const x = 1;");
  });

  it("GET /api/blocks/:id/content returns 404 for unknown id", async () => {
    const res = await req(app).get(`/api/blocks/9999999/content`);
    expect(res.status).toBe(404);
  });

  it("DELETE /api/blocks/:id removes the block lines, leaves rest", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const p = pages.add({
      knowledge_id: k.id,
      title: "P",
      content: "intro line\n\n```typescript\nconst x = 1;\n```\n\ntrailing line\n",
    });
    const md = pages.get(p.id)!.content;
    const id = Number(/\{@(\d+)\}/.exec(md)![1]);

    const res = await req(app).delete(`/api/blocks/${id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      block_id: id,
      page_id: p.id,
      deleted: true,
    });

    const after = pages.get(p.id)!.content;
    expect(after).not.toContain("```");
    expect(after).not.toContain("const x = 1");
    expect(after).toContain("intro line");
    expect(after).toContain("trailing line");
  });

  it("DELETE /api/blocks/:id returns 404 for unknown id", async () => {
    const res = await req(app).delete(`/api/blocks/9999999`);
    expect(res.status).toBe(404);
  });

  it("GET /api/knowledge/:id/content concatenates pages in sidebar order", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    pages.add({ knowledge_id: k.id, title: "First", content: "hello first" });
    pages.add({ knowledge_id: k.id, title: "Second", content: "hello second" });
    const res = await req(app).get(`/api/knowledge/${k.id}/content`);
    expect(res.status).toBe(200);
    expect(res.text).toContain("## First");
    expect(res.text).toContain("hello first");
    expect(res.text).toContain("---");
    expect(res.text).toContain("## Second");
    expect(res.text).toContain("hello second");
    expect(res.text.indexOf("First")).toBeLessThan(res.text.indexOf("Second"));
  });

  it("GET /api/knowledge/:id/content returns 404 for unknown knowledge", async () => {
    const res = await req(app).get(`/api/knowledge/9999999/content`);
    expect(res.status).toBe(404);
  });

  it("PATCH /api/pages/:pid updates content", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const p = pages.add({ knowledge_id: k.id, title: "P", content: "old" });
    const res = await req(app)
      .patch(`/api/pages/${p.id}`)
      .send({ content: "new" });
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(2);
    expect(pages.get(p.id)!.content).toBe("new");
  });

  it("DELETE /api/pages/:pid", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    const p = pages.add({ knowledge_id: k.id, title: "P", content: "x" });
    const res = await req(app).delete(`/api/pages/${p.id}`);
    expect(res.status).toBe(200);
    expect(pages.list(k.id)).toHaveLength(0);
  });

  it("GET /api/search returns hits", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    pages.add({ knowledge_id: k.id, title: "P", content: "Postgres is great" });
    const res = await req(app).get(`/api/search?q=Postgres`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThan(0);
    expect(res.body.hits[0].url).toMatch(/\/&\d+\/#\d+:\d+$/);
  });

  it("GET /api/search returns empty when q missing", async () => {
    const res = await req(app).get(`/api/search`);
    expect(res.body).toEqual({ hits: [], total: 0, tasks: [], tasks_total: 0, notes: [], notes_total: 0 });
  });

  it("DELETE /api/knowledge/:id cascades pages", async () => {
    const k = knowledge.add({ title: "K", project: "examples" });
    pages.add({ knowledge_id: k.id, title: "P", content: "x" });
    await req(app).delete(`/api/knowledge/${k.id}`);
    expect(pages.list(k.id)).toEqual([]);
  });

  it("POST /api/knowledge rejects empty project", async () => {
    const res = await req(app).post("/api/knowledge").send({ title: "X" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/project/);
  });

  it("ActivityLogStore.record emits an activity-logged event", async () => {
    // Lazy-import so the events bus singleton is the one the store uses.
    const { onEvent } = await import("../src/lib/events.js");

    const captured: Array<{ type: string; knowledge_id: number | null }> = [];
    const off = onEvent((e) => {
      if (e.type === "activity-logged") {
        captured.push({ type: e.type, knowledge_id: e.knowledge_id });
      }
    });

    try {
      const k = knowledge.add({ title: "K", project: "examples" });
      // Filter out the knowledge-add ripple — only count rows we record below.
      captured.length = 0;

      const db = openDb(":memory:");
      const log = new ActivityLogStore(db);
      log.record({
        action: "edit",
        target: "knowledge",
        knowledge_id: k.id,
        knowledge_title: "K",
      });

      expect(captured).toHaveLength(1);
      expect(captured[0]).toEqual({
        type: "activity-logged",
        knowledge_id: k.id,
      });

      // null knowledge_id (e.g. image upload) should pass through.
      log.record({ action: "upload", target: "image" });
      expect(captured).toHaveLength(2);
      expect(captured[1]).toEqual({
        type: "activity-logged",
        knowledge_id: null,
      });
    } finally {
      off();
    }
  });

  describe("block height endpoint", () => {
    function makeDiagram() {
      const k = knowledge.add({ title: "D", project: "examples" });
      const p = pages.add({
        knowledge_id: k.id,
        title: "P",
        content: "```mermaid {@7001}\nflowchart LR\n  A-->B\n```",
      });
      return { kid: k.id, pid: p.id };
    }

    it("saves a height, then clears it with null", async () => {
      const { pid } = makeDiagram();

      let r = await req(app)
        .post("/api/blocks/7001/height")
        .send({ height: 320 });
      expect(r.status).toBe(200);
      expect(r.body.height).toBe(320);
      expect(pages.get(pid)!.content).toContain("{@7001 h=320}");

      r = await req(app)
        .post("/api/blocks/7001/height")
        .send({ height: null });
      expect(r.status).toBe(200);
      expect(r.body.height).toBeNull();
      expect(pages.get(pid)!.content).toContain("{@7001}");
    });

    it("clamps a height from a wild drag instead of rejecting it", async () => {
      makeDiagram();
      const tiny = await req(app)
        .post("/api/blocks/7001/height")
        .send({ height: 5 });
      expect(tiny.body.height).toBe(80);
      const huge = await req(app)
        .post("/api/blocks/7001/height")
        .send({ height: 99999 });
      expect(huge.body.height).toBe(1600);
    });

    it("rejects a non-numeric height and an unknown block", async () => {
      makeDiagram();
      expect(
        (
          await req(app)
            .post("/api/blocks/7001/height")
            .send({ height: "tall" })
        ).status,
      ).toBe(400);
      expect(
        (
          await req(app)
            .post("/api/blocks/999999/height")
            .send({ height: 300 })
        ).status,
      ).toBe(404);
    });
  });

  describe("public share links", () => {
    function makeDoc() {
      const k = knowledge.add({ title: "Shared Doc", project: "examples" });
      const p = pages.add({
        knowledge_id: k.id,
        title: "Page 1",
        content: "# Hello\n\nworld",
      });
      return { kid: k.id, pid: p.id };
    }

    it("enable → public read → rotate → disable lifecycle", async () => {
      const { kid, pid } = makeDoc();

      // off by default
      let r = await req(app).get(`/api/knowledge/${kid}/share`);
      expect(r.status).toBe(200);
      expect(r.body.shared).toBe(false);
      expect(r.body.share_token).toBeNull();

      // enable
      r = await req(app).post(`/api/knowledge/${kid}/share`);
      expect(r.body.shared).toBe(true);
      const token = r.body.share_token as string;
      expect(token).toMatch(/^[a-f0-9]{48}$/);
      expect(r.body.url).toBe(`http://test/share/${token}`);

      // enable is idempotent — same token
      r = await req(app).post(`/api/knowledge/${kid}/share`);
      expect(r.body.share_token).toBe(token);

      // public read — scoped to this doc, no auth
      r = await req(app).get(`/api/share/${token}`);
      expect(r.status).toBe(200);
      expect(r.body.knowledge.id).toBe(kid);
      expect(r.body.knowledge.title).toBe("Shared Doc");
      expect(r.body.pages.map((p: { id: number }) => p.id)).toContain(pid);

      // public rendered page
      r = await req(app).get(`/api/share/${token}/pages/${pid}/rendered`);
      expect(r.status).toBe(200);
      expect(r.text).toContain("<h1");

      // rotate → new token, old one dies
      const rot = await req(app).post(`/api/knowledge/${kid}/share/rotate`);
      const token2 = rot.body.share_token as string;
      expect(token2).not.toBe(token);
      expect((await req(app).get(`/api/share/${token}`)).status).toBe(404);
      expect((await req(app).get(`/api/share/${token2}`)).status).toBe(200);

      // disable → public link 404s
      expect(
        (await req(app).delete(`/api/knowledge/${kid}/share`)).status,
      ).toBe(200);
      expect((await req(app).get(`/api/share/${token2}`)).status).toBe(404);
    });

    it("marks shared documents in the knowledge list and detail", async () => {
      const { kid } = makeDoc();
      const plain = knowledge.add({ title: "Private", project: "examples" });

      const flags = async () => {
        const list = (await req(app).get("/api/knowledge")).body as {
          id: number;
          shared: boolean;
        }[];
        const byId = new Map(list.map((k) => [k.id, k.shared]));
        const detail = await req(app).get(`/api/knowledge/${kid}`);
        return {
          listShared: byId.get(kid),
          listPlain: byId.get(plain.id),
          detailShared: detail.body.shared as boolean,
        };
      };

      expect(await flags()).toEqual({
        listShared: false,
        listPlain: false,
        detailShared: false,
      });

      await req(app).post(`/api/knowledge/${kid}/share`);
      expect(await flags()).toEqual({
        listShared: true,
        listPlain: false,
        detailShared: true,
      });

      // Rotating keeps it shared; disabling clears the flag again.
      await req(app).post(`/api/knowledge/${kid}/share/rotate`);
      expect((await flags()).listShared).toBe(true);
      await req(app).delete(`/api/knowledge/${kid}/share`);
      expect(await flags()).toEqual({
        listShared: false,
        listPlain: false,
        detailShared: false,
      });
    });

    it("never exposes the share token through the knowledge list", async () => {
      const { kid } = makeDoc();
      await req(app).post(`/api/knowledge/${kid}/share`);
      const body = (await req(app).get("/api/knowledge")).text;
      expect(body).toContain('"shared":true');
      expect(body).not.toMatch(/share_token/);
    });

    it("unknown token → 404", async () => {
      expect((await req(app).get(`/api/share/deadbeef`)).status).toBe(404);
    });

    it("a page id from another knowledge is rejected (scope guard)", async () => {
      const { kid } = makeDoc();
      const other = knowledge.add({ title: "Other", project: "examples" });
      const otherPage = pages.add({
        knowledge_id: other.id,
        title: "Secret",
        content: "secret",
      });
      const token = (await req(app).post(`/api/knowledge/${kid}/share`))
        .body.share_token as string;
      const r = await req(app).get(
        `/api/share/${token}/pages/${otherPage.id}/rendered`,
      );
      expect(r.status).toBe(404);
    });

    it("serves the mermaid + chart viewers for a shared page", async () => {
      const k = knowledge.add({ title: "Diagrams", project: "examples" });
      const page = pages.add({
        knowledge_id: k.id,
        title: "Page 1",
        content:
          "# D\n\n```mermaid\nflowchart LR\n  A-->B\n```\n\n" +
          '```chart\n{"type":"bar","data":{"labels":["a"],"datasets":[{"label":"n","data":[1]}]}}\n```\n',
      });
      const token = (await req(app).post(`/api/knowledge/${k.id}/share`))
        .body.share_token as string;

      const m = await req(app).get(`/share/${token}/mermaid/${page.id}/0`);
      expect(m.status).toBe(200);
      expect(m.text).toContain("flowchart LR");

      const c = await req(app).get(`/share/${token}/chart/${page.id}/0`);
      expect(c.status).toBe(200);
      expect(c.text).toContain("Chart");
    });

    it("the viewers refuse a page outside the shared knowledge", async () => {
      // Without this guard a share link would double as a reader for the
      // diagrams on every private page, by editing the id in the URL.
      const { kid } = makeDoc();
      const other = knowledge.add({ title: "Other", project: "examples" });
      const secret = pages.add({
        knowledge_id: other.id,
        title: "Secret",
        content: "# S\n\n```mermaid\nflowchart LR\n  X-->Y\n```\n",
      });
      const token = (await req(app).post(`/api/knowledge/${kid}/share`))
        .body.share_token as string;

      expect(
        (await req(app).get(`/share/${token}/mermaid/${secret.id}/0`))
          .status,
      ).toBe(404);
      expect(
        (await req(app).get(`/share/${token}/chart/${secret.id}/0`)).status,
      ).toBe(404);
      expect(
        (await req(app).get(`/share/nosuchtoken/mermaid/${secret.id}/0`))
          .status,
      ).toBe(404);
    });
  });

  describe("password-protected share links", () => {
    function makeShared() {
      const k = knowledge.add({ title: "Locked Doc", project: "examples" });
      const p = pages.add({
        knowledge_id: k.id,
        title: "Page 1",
        content:
          "# Hi\n\n```mermaid\nflowchart LR\n  A-->B\n```\n\n" +
          '```chart\n{"type":"bar","data":{"labels":["a"],"datasets":[{"label":"n","data":[1]}]}}\n```\n',
      });
      const token = knowledge.enableShare(k.id);
      return { kid: k.id, pid: p.id, token };
    }
    const cookieOf = (r: request.Response): string => {
      const raw = r.headers["set-cookie"];
      const first = Array.isArray(raw) ? raw[0] : String(raw ?? "");
      return first.split(";")[0];
    };

    it("status reports an open link with no users by default", async () => {
      const { kid } = makeShared();
      const r = await req(app).get(`/api/knowledge/${kid}/share`);
      expect(r.body.protected).toBe(false);
      expect(r.body.users).toEqual([]);
    });

    it("adds users (with and without expiry), lists them, deletes one", async () => {
      const { kid } = makeShared();
      let r = await req(app)
        .post(`/api/knowledge/${kid}/share/users`)
        .send({ username: "forever", password: "pw1" });
      expect(r.status).toBe(200);
      r = await req(app)
        .post(`/api/knowledge/${kid}/share/users`)
        .send({ username: "week", password: "pw2", expires_in_days: 7 });
      expect(r.status).toBe(200);
      const users = r.body.users as { id: number; username: string; expires_at: string | null; expired: boolean }[];
      expect(users.map((u) => u.username)).toEqual(["forever", "week"]);
      expect(users[0].expires_at).toBeNull();
      expect(users[1].expires_at).not.toBeNull();
      expect(users.every((u) => u.expired === false)).toBe(true);
      expect(JSON.stringify(r.body)).not.toMatch(/password/);

      // duplicate → 400, bad expiry → 400
      expect(
        (await req(app).post(`/api/knowledge/${kid}/share/users`).send({ username: "week", password: "x" })).status,
      ).toBe(400);
      expect(
        (await req(app).post(`/api/knowledge/${kid}/share/users`).send({ username: "z", password: "x", expires_in_days: 0 })).status,
      ).toBe(400);

      r = await req(app).delete(`/api/knowledge/${kid}/share/users/${users[0].id}`);
      expect(r.status).toBe(200);
      expect((r.body.users as { username: string }[]).map((u) => u.username)).toEqual(["week"]);
      expect((await req(app).delete(`/api/knowledge/${kid}/share/users/999`)).status).toBe(404);
    });

    it("protecting the link closes every public route until login", async () => {
      const { kid, pid, token } = makeShared();
      await req(app).post(`/api/knowledge/${kid}/share/users`).send({ username: "r", password: "p" });
      let r = await req(app).put(`/api/knowledge/${kid}/share/protected`).send({ protected: true });
      expect(r.status).toBe(200);
      expect(r.body.protected).toBe(true);

      r = await req(app).get(`/api/share/${token}`);
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: "login required", protected: true });
      expect(JSON.stringify(r.body)).not.toContain("Locked Doc");
      expect((await req(app).get(`/api/share/${token}/pages/${pid}/rendered`)).status).toBe(401);
      expect((await req(app).get(`/share/${token}/mermaid/${pid}/0`)).status).toBe(401);
      expect((await req(app).get(`/share/${token}/chart/${pid}/0`)).status).toBe(401);
      // The SPA shell itself still loads so the login form can render.
      // (Served from client/dist when built; a 404 here only means no build.)

      // wrong password / unknown user
      r = await req(app).post(`/api/share/${token}/login`).send({ username: "r", password: "nope" });
      expect(r.status).toBe(401);
      expect(r.body.error).toBe("invalid");
      expect(r.headers["set-cookie"]).toBeUndefined();

      // right password → cookie → everything opens
      r = await req(app).post(`/api/share/${token}/login`).send({ username: "r", password: "p" });
      expect(r.status).toBe(200);
      expect(r.body.ok).toBe(true);
      const cookie = cookieOf(r);
      expect(cookie).toMatch(new RegExp(`^wikikai_share_${token}=`));
      expect(r.headers["set-cookie"][0]).toMatch(/HttpOnly/);

      r = await req(app).get(`/api/share/${token}`).set("Cookie", cookie);
      expect(r.status).toBe(200);
      expect(r.body.knowledge.title).toBe("Locked Doc");
      expect(r.body.protected).toBe(true);
      expect(r.body.viewer).toBe("r");
      expect((await req(app).get(`/api/share/${token}/pages/${pid}/rendered`).set("Cookie", cookie)).status).toBe(200);
      expect((await req(app).get(`/share/${token}/mermaid/${pid}/0`).set("Cookie", cookie)).status).toBe(200);
      expect((await req(app).get(`/share/${token}/chart/${pid}/0`).set("Cookie", cookie)).status).toBe(200);

      // logout clears it
      r = await req(app).post(`/api/share/${token}/logout`).set("Cookie", cookie);
      expect(r.status).toBe(200);
      expect(r.headers["set-cookie"][0]).toMatch(/Max-Age=0/);

      // a forged cookie for another user id is rejected
      const forged = cookie.replace(/=\d+\./, "=999.");
      expect((await req(app).get(`/api/share/${token}`).set("Cookie", forged)).status).toBe(401);

      // turning protection off reopens the link with no cookie
      await req(app).put(`/api/knowledge/${kid}/share/protected`).send({ protected: false });
      r = await req(app).get(`/api/share/${token}`);
      expect(r.status).toBe(200);
      expect(r.body.protected).toBe(false);
    });

    it("a deleted user, an expired user, and a rotated link all lock the reader out", async () => {
      const { kid, token } = makeShared();
      await req(app).put(`/api/knowledge/${kid}/share/protected`).send({ protected: true });
      const added = await req(app)
        .post(`/api/knowledge/${kid}/share/users`)
        .send({ username: "r", password: "p", expires_in_days: 3 });
      const uid = (added.body.users as { id: number }[])[0].id;
      const login = await req(app).post(`/api/share/${token}/login`).send({ username: "r", password: "p" });
      const cookie = cookieOf(login);
      expect((await req(app).get(`/api/share/${token}`).set("Cookie", cookie)).status).toBe(200);

      // expired: login says so explicitly, and the old cookie stops working
      shareUsers.setExpiresAtForTest(uid, new Date(Date.now() - 1000).toISOString());
      const late = await req(app).post(`/api/share/${token}/login`).send({ username: "r", password: "p" });
      expect(late.status).toBe(401);
      expect(late.body.error).toBe("expired");
      expect((await req(app).get(`/api/share/${token}`).set("Cookie", cookie)).status).toBe(401);
      const listed = await req(app).get(`/api/knowledge/${kid}/share`);
      expect((listed.body.users as { expired: boolean }[])[0].expired).toBe(true);

      // deleted
      shareUsers.setExpiresAtForTest(uid, null);
      expect((await req(app).get(`/api/share/${token}`).set("Cookie", cookie)).status).toBe(200);
      await req(app).delete(`/api/knowledge/${kid}/share/users/${uid}`);
      expect((await req(app).get(`/api/share/${token}`).set("Cookie", cookie)).status).toBe(401);

      // rotated link: the cookie is bound to the old token name
      await req(app).post(`/api/knowledge/${kid}/share/users`).send({ username: "r", password: "p" });
      const again = cookieOf(await req(app).post(`/api/share/${token}/login`).send({ username: "r", password: "p" }));
      const rot = await req(app).post(`/api/knowledge/${kid}/share/rotate`);
      const token2 = rot.body.share_token as string;
      expect((await req(app).get(`/api/share/${token2}`).set("Cookie", again)).status).toBe(401);
    });

    it("throttles repeated failed logins per link", async () => {
      const { kid, token } = makeShared();
      await req(app).put(`/api/knowledge/${kid}/share/protected`).send({ protected: true });
      await req(app).post(`/api/knowledge/${kid}/share/users`).send({ username: "r", password: "p" });
      for (let i = 0; i < 10; i++) {
        expect((await req(app).post(`/api/share/${token}/login`).send({ username: "r", password: "bad" })).status).toBe(401);
      }
      const blocked = await req(app).post(`/api/share/${token}/login`).send({ username: "r", password: "p" });
      expect(blocked.status).toBe(429);
    });

    it("login on an unprotected or unknown link is a no-op", async () => {
      const { token } = makeShared();
      expect((await req(app).post(`/api/share/${token}/login`).send({ username: "r", password: "p" })).status).toBe(400);
      expect((await req(app).post(`/api/share/nosuch/login`).send({ username: "r", password: "p" })).status).toBe(404);
    });
  });

  describe("attachment downloads", () => {
    it("serves /file/<hash>.<ext> as an attachment under the original name", async () => {
      const meta = files.add(Buffer.from("hello,world"), "รายงาน Q3.csv");
      const r = await req(app).get(meta.src);
      expect(r.status).toBe(200);
      expect(r.headers["content-type"]).toMatch(/application\/octet-stream/);
      expect(r.headers["content-disposition"]).toContain("attachment;");
      expect(r.headers["content-disposition"]).toContain(
        `filename*=UTF-8''${encodeURIComponent("รายงาน Q3.csv")}`,
      );
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(Buffer.from(r.body).toString()).toBe("hello,world");
    });

    it("?view=1 shows safe types inline and falls back to download otherwise", async () => {
      const pdf = files.add(Buffer.from("%PDF-1.4"), "doc.pdf");
      let r = await req(app).get(`${pdf.src}?view=1`);
      expect(r.status).toBe(200);
      expect(r.headers["content-type"]).toMatch(/application\/pdf/);
      expect(r.headers["content-disposition"]).toMatch(/^inline;/);
      expect(r.headers["content-security-policy"]).toContain("sandbox");

      const csv = files.add(Buffer.from("a,b"), "t.csv");
      r = await req(app).get(`${csv.src}?view=1`);
      expect(r.headers["content-type"]).toMatch(/^text\/plain/);

      // Any text file previews as text, whatever its extension.
      const http = files.add(Buffer.from("GET /api/x HTTP/1.1\nAccept: */*\n"), "req.http");
      r = await req(app).get(`${http.src}?view=1`);
      expect(r.headers["content-type"]).toMatch(/^text\/plain/);
      expect(r.headers["content-disposition"]).toMatch(/^inline;/);
      expect(r.text).toContain("GET /api/x");
      const noext = files.add(Buffer.from("ทดสอบ utf-8"), "NOTES");
      r = await req(app).get(`${noext.src}?view=1`);
      expect(r.headers["content-type"]).toMatch(/^text\/plain/);

      // Binary stays a download.
      const zip = files.add(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0xff]), "a.zip");
      r = await req(app).get(`${zip.src}?view=1`);
      expect(r.headers["content-type"]).toMatch(/octet-stream/);
      expect(r.headers["content-disposition"]).toMatch(/^attachment;/);

      // HTML / SVG are text, so they preview — but only ever as text/plain
      // under nosniff + a sandbox CSP, never as a document in our origin.
      const html = files.add(Buffer.from("<script>alert(1)</script>"), "evil.html");
      r = await req(app).get(`${html.src}?view=1`);
      expect(r.headers["content-type"]).toMatch(/^text\/plain/);
      expect(r.headers["content-type"]).not.toMatch(/html/);
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["content-security-policy"]).toContain("sandbox");
      const svg = files.add(Buffer.from("<svg onload=alert(1)/>"), "x.svg");
      r = await req(app).get(`${svg.src}?view=1`);
      expect(r.headers["content-type"]).toMatch(/^text\/plain/);
      expect(r.headers["content-type"]).not.toMatch(/svg/);
    });

    it("?view=page renders HTML, but never in the portal's origin", async () => {
      const page = files.add(Buffer.from("<h1>ใบแจ้ง</h1><script>1</script>"), "ใบแจ้ง.HTML");
      let r = await req(app).get(`${page.src}?view=page`);
      expect(r.status).toBe(200);
      expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(r.headers["content-disposition"]).toMatch(/^inline;/);
      expect(r.text).toContain("<h1>ใบแจ้ง</h1>");
      const csp = r.headers["content-security-policy"];
      expect(csp).toMatch(/^sandbox .*allow-scripts/);
      expect(csp).not.toContain("allow-same-origin");
      expect(csp).not.toContain("allow-top-navigation");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      expect(r.headers["cache-control"]).toBe("private, no-cache, no-transform");
      expect((await req(app).get(`${page.src}?view=page`).set("If-None-Match", r.headers.etag)).status).toBe(304);

      // An older Thai encoding: the file's own <meta> has to decide.
      const old = files.add(Buffer.from([0x3c, 0x70, 0x3e, 0xa1, 0xd2, 0xc3]), "old.htm");
      r = await req(app).get(`${old.src}?view=page`);
      expect(r.headers["content-type"]).toBe("text/html");

      // Asking for a page does not make one of anything else.
      const svg = files.add(Buffer.from("<svg onload=alert(1)/>"), "y.svg");
      r = await req(app).get(`${svg.src}?view=page`);
      expect(r.headers["content-type"]).toMatch(/^text\/plain/);
      expect((await req(app).get(page.src)).headers["content-disposition"]).toMatch(/^attachment;/);
    });

    it("404s for unknown hashes, wrong extensions, and traversal", async () => {
      const meta = files.add(Buffer.from("x"), "x.txt");
      expect((await req(app).get(`/file/${"0".repeat(64)}.txt`)).status).toBe(404);
      expect((await req(app).get(`/file/${meta.hash}.exe`)).status).toBe(404);
      expect((await req(app).get(`/file/..%2F..%2Fetc%2Fpasswd`)).status).toBe(404);
    });

    it("Edit raw → Save through the web route keeps a dropped attachment for the grace period", async () => {
      const k = knowledge.add({ title: "Doc", project: "examples" });
      const meta = files.add(Buffer.from("bytes"), "a.bin");
      const fence = "```file\n" + JSON.stringify({ src: meta.src, name: meta.name }) + "\n```\n";
      const p = pages.add({ knowledge_id: k.id, title: "P", content: "# P\n\n" + fence });
      const onDisk = files.filePath(meta.hash, meta.ext);
      expect(fs.existsSync(onDisk)).toBe(true);
      const r = await req(app).patch(`/api/pages/${p.id}`).send({ content: "# P\n\nno attachment" });
      expect(r.status).toBe(200);
      // Stamped, not deleted — the bytes go only after the orphan grace period.
      expect(fs.existsSync(onDisk)).toBe(true);
      expect(files.get(meta.hash)).not.toBeNull();
    });
  });

  it("share routes bypass the login wall when web auth is on", async () => {
    const db = openDb(":memory:");
    const k2 = new KnowledgeStore(db);
    const p2 = new PageStore(db, tmpDir);
    const images = new ImageStore(db, path.join(tmpDir, "sh-img"));
    const promptLog = new PromptLogStore(db);
    const activityLog = new ActivityLogStore(db);
    const users = new UserStore(db);
    const sessions = new SessionStore(db, users);
    const permissions = new PermissionStore(db);
    users.create({
      email: "admin",
      password: "pw",
      display_name: "Admin",
      is_admin: true,
    });
    const handlers = buildToolHandlers(
      k2, p2, images, promptLog, activityLog,
      { publicBaseUrl: "http://test" }, permissions, users, db,
    );
    const authedApp = buildApp({
      knowledge: k2, pages: p2, images, promptLog, activityLog,
      users, sessions, permissions, handlers,
      publicBaseUrl: "http://test", webAuth: true,
    });

    const k = k2.add({ title: "Doc", project: "examples" });
    const page = p2.add({
      knowledge_id: k.id,
      title: "P",
      content: "hi\n\n```mermaid\nflowchart LR\n  A-->B\n```\n",
    });
    const token = k2.enableShare(k.id);

    // a normal gated route without a session → bounced (401 for /api/*)
    expect((await req(authedApp).get(`/api/knowledge/${k.id}`)).status).toBe(
      401,
    );
    // the share route is reachable without a session
    const r = await req(authedApp).get(`/api/share/${token}`);
    expect(r.status).toBe(200);
    expect(r.body.knowledge.id).toBe(k.id);

    // so is the share-scoped diagram viewer — a public reader clicking a
    // diagram must get the diagram, not a redirect to the login page.
    const viewer = await req(authedApp).get(
      `/share/${token}/mermaid/${page.id}/0`,
    );
    expect(viewer.status).toBe(200);
    expect(viewer.text).toContain("flowchart LR");

    // the un-scoped viewer stays behind the wall
    expect(
      (await req(authedApp).get(`/mermaid/${page.id}/0`)).status,
    ).toBe(302);
  });
});
