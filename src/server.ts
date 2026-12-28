import { loadConfig, type Config } from "./lib/config.js";
import { openDb } from "./store/db.js";
import { KnowledgeStore } from "./store/knowledge.js";
import { PageStore } from "./store/pages.js";
import { ImageStore } from "./store/images.js";
import { FileStore } from "./store/files.js";
import { PromptLogStore } from "./store/promptLog.js";
import { ActivityLogStore } from "./store/activityLog.js";
import { SessionStore, UserStore } from "./store/users.js";
import { PermissionStore } from "./store/permissions.js";
import { ShareUserStore } from "./store/shareUsers.js";
import { NoteStore } from "./store/notes.js";
import { AppStore } from "./store/apps.js";
import { ProjectFileStore } from "./store/projectFiles.js";
import { TaskStore } from "./store/tasks.js";
import { sweepOrphanedAssets } from "./store/orphanGc.js";
import { buildToolHandlers } from "./mcp/handlers.js";
import { createMcpServer } from "./mcp/server.js";
import { buildApp } from "./web/app.js";
import { createMcpHandler } from "./web/mcpRoute.js";
import { UploadTicketStore } from "./lib/uploadTickets.js";

export interface RunningServer {
  config: Config;
  knowledge: KnowledgeStore;
  pages: PageStore;
  images: ImageStore;
  promptLog: PromptLogStore;
  activityLog: ActivityLogStore;
  users: UserStore;
  sessions: SessionStore;
  close: () => Promise<void>;
}

export async function startServer(): Promise<RunningServer> {
  const config = loadConfig();
  const db = openDb(config.dbPath);
  const knowledge = new KnowledgeStore(db);
  const pages = new PageStore(db, config.itemsDir);
  // Links to our own /img/ and /file/ written with this server's domain are
  // stored as plain paths, so content survives a domain change.
  pages.setAssetOrigins([config.publicBaseUrl]);
  const images = new ImageStore(db, config.imagesDir);
  const files = new FileStore(db, config.filesDir);
  const promptLog = new PromptLogStore(db);
  const activityLog = new ActivityLogStore(db);
  const tasks = new TaskStore(db, activityLog, { aclEnabled: config.projectAclEnabled });
  const notes = new NoteStore(db, activityLog);
  const projectFiles = new ProjectFileStore(db, activityLog);
  const apps = new AppStore(db, activityLog, projectFiles);
  const users = new UserStore(db);
  const sessions = new SessionStore(db, users);
  const permissions = new PermissionStore(db);
  const shareUsers = new ShareUserStore(db);
  sessions.purgeExpired();
  // Backfill MCP tokens for any user that predates the column.
  const issued = users.ensureMcpTokens();
  if (issued > 0) {
    // eslint-disable-next-line no-console
    console.log(`[wikikai] issued MCP tokens for ${issued} pre-existing user(s)`);
  }

  // Bootstrap admin from env vars when the users table is empty —
  // lets a fresh install come up usable without a separate CLI.
  let mcpDefaultUserId = config.mcpDefaultUserId;
  if (users.count() === 0 && config.bootstrapAdmin) {
    const admin = users.create({
      email: config.bootstrapAdmin.email,
      password: config.bootstrapAdmin.password,
      display_name: config.bootstrapAdmin.display_name,
      is_admin: true,
    });
    // eslint-disable-next-line no-console
    console.log(
      `[wikikai] bootstrap admin created — ${admin.email} (#${admin.id})`,
    );
    if (mcpDefaultUserId == null) mcpDefaultUserId = admin.id;
  }
  // Last-resort MCP default user: when none configured but at least one
  // user exists, tag MCP rows with user #1 so the activity log isn't
  // empty of user info.
  if (mcpDefaultUserId == null && users.count() > 0) {
    const first = users.list()[0];
    if (first) mcpDefaultUserId = first.id;
  }

  const uploadTickets = new UploadTicketStore();
  const handlers = buildToolHandlers(
    knowledge,
    pages,
    images,
    promptLog,
    activityLog,
    {
      publicBaseUrl: config.publicBaseUrl,
      projectAclEnabled: config.projectAclEnabled,
      imageImportRoots: config.imageImportRoots,
      imageImportEnabled: config.imageImportEnabled,
      secretKey: config.secretKey,
      uploadTickets,
      imageReadMaxEdge: config.imageReadMaxEdge,
    },
    permissions,
    users,
    db,
      files,
  );
  const mcpHandler = createMcpHandler(() =>
    createMcpServer(handlers, { defaultUserId: mcpDefaultUserId }),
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
    shareUsers,
    files,
    tasks,
    notes,
    projectFiles,
    apps,
    projectAclEnabled: config.projectAclEnabled,
    handlers,
    publicBaseUrl: config.publicBaseUrl,
    mcpHandler,
    mcpToken: config.mcpToken,
    webAuth: config.webAuth,
    mcpDefaultUserId,
    uploadTickets,
  });

  // Orphan housekeeping. Edits only STAMP an image / attachment that lost its
  // last reference; the bytes go here, once it has stayed unreferenced for the
  // whole grace period. Once a day is plenty, and the first pass waits a
  // minute so it never competes with startup.
  const runOrphanSweep = (): void => {
    try {
      const r = sweepOrphanedAssets({ db, pages, images, files });
      if (r.removed_images + r.removed_files > 0) {
        // eslint-disable-next-line no-console
        console.log(
          `[wikikai] orphan sweep removed ${r.removed_images} image(s), ${r.removed_files} file(s)`,
        );
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[wikikai] orphan sweep failed:", e);
    }
  };
  const firstSweep = setTimeout(runOrphanSweep, 60_000);
  const dailySweep = setInterval(runOrphanSweep, 24 * 60 * 60 * 1000);
  firstSweep.unref();
  dailySweep.unref();

  return new Promise((resolve, reject) => {
    const httpServer = app.listen(config.port, config.host, () => {
      // eslint-disable-next-line no-console
      console.log(
        `[wikikai] listening on ${config.publicBaseUrl}  (MCP: ${config.publicBaseUrl}/mcp)` +
          (config.mcpToken ? "  [auth: Bearer token required]" : "  [auth: OFF — no token set]"),
      );
      resolve({
        config,
        knowledge,
        pages,
        images,
        promptLog,
        activityLog,
        users,
        sessions,
        close: () =>
          new Promise<void>((resolveClose, rejectClose) => {
            clearTimeout(firstSweep);
            clearInterval(dailySweep);
            httpServer.close((err) => {
              db.close();
              if (err) rejectClose(err);
              else resolveClose();
            });
          }),
      });
    });
    httpServer.on("error", reject);
  });
}
