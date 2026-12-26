# Project Files Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every project a Files tab with folders, filters, file info, total space and a viewer, filled automatically from its documents.

**Architecture:** Folders and names live in SQLite; bytes stay in the two content-addressed pools. `src/store/filePlacement.ts` holds the rules that run by themselves (saving a page or task, moving or deleting a document, the upgrade) as functions over the database, so the page, knowledge and task stores need no new wiring. `src/store/projectFiles.ts` holds what people and agents do on purpose. REST and MCP are thin callers.

**Tech Stack:** Node, TypeScript, Express, better-sqlite3, Zod, React 18, Redux Toolkit Query, Vitest, Supertest.

**Spec:** `docs/superpowers/specs/2026-12-26-project-files-design.md`

## Global Constraints

- No new packages. Strict TypeScript, no `any` in new code. CSS uses theme tokens only.
- Folder names: 1 to 100 characters, no `/` or control characters, not `.` or `..`, unique in their parent ignoring case. File names: up to 200 characters, unique in their folder ignoring case, a clash gets ` (2)`.
- Images up to 10 MB go to the image pool; everything else, up to 50 MB, to the attachment pool.
- `/img/<hash>` and `/file/<hash>` links keep working and stay open. `/api/share/*` and `PublicView` do not change.
- MCP text is English. 47 tools, catalog under 47,000 characters. Agents cannot delete files.
- URL: `/?calendar=7&view=files&folder=12&file=34`.
- The repository is public: no hosts, addresses, real paths or live document ids.

## Review Focus

- A document's title contains `/`, or is longer than 100 characters: its folder still works, and is cut only when it unlocks. Task 1.
- Many images share one alt text: each gets its own name. Task 1.
- A page mentions a file whose bytes are gone: no entry, no error. Task 1.
- An upload is a `.json`, an empty file, or a `.html` that contains `<svg`: stored as an attachment, refused, stored as an attachment. Task 2.
- A folder is moved into its own subfolder, or a file is moved to another project's folder: refused. Task 2.

---

### Task 1: Placement rules, schema, upgrade and cleanup

**Files:** create `src/store/filePlacement.ts`, `test/file-placement.test.ts`; modify `src/store/schema.sql`, `src/store/db.ts`, `src/store/pages.ts` (`constructor`, `syncFts`, `moveToKnowledge`), `src/store/knowledge.ts` (`update`, `remove`, `unregisterProject`), `src/store/tasks.ts` (`add`, `edit`), `src/store/orphanGc.ts`, `src/store/images.ts` (`add` takes a name), `src/lib/events.ts`; update `test/tools.test.ts`, `test/files-tool.test.ts`.

**Produces:**

```ts
export type AssetKind = "image" | "file";
export interface AssetRef { kind: AssetKind; hash: string }
export function assetRefs(content: string): AssetRef[];
export function cleanFileName(raw: string): string;
export function splitFileName(name: string): { stem: string; ext: string };   // ext keeps its dot
export function freeFileName(db: Db, projectId: number, folderId: number | null, wanted: string, exceptId?: number): string;
export function isUsed(db: Db, projectId: number, hash: string): boolean;
export function savePageAssets(db: Db, pageId: number, content: string): void;             // page_assets + rule 3
export function placeTaskFiles(db: Db, projectId: number, description: string): void;
export function carryPageFiles(db: Db, pageId: number, from: { project: string | null; knowledgeId: number }): void;
export function carryDocumentFiles(db: Db, knowledgeId: number, fromProject: string | null): void;
export function renameDocumentFolders(db: Db, knowledgeId: number): void;
export function releaseDocumentFolders(db: Db, knowledgeId: number): void;                   // unlock or drop
export function repairProjectFiles(db: Db, readPage: (pageId: number, knowledgeId: number) => string): void;
export class ProjectHasFilesError extends Error {}
```

- [ ] Write `test/file-placement.test.ts`, one test per rule: page save places in `Documents/&N title`; second save adds nothing; title edit renames the folder; task description places at the top level; same content in two projects; same PNG in both pools gives one entry; name clash gets ` (2)`; page move carries a file from the document's folder, and copies one from a person's folder; document move does the same and releases the old folder; delete unlocks or drops the folder; upgrade fills old data and changes nothing the second time; a stale `assets_version` is rescanned; a document moved by an older build is repaired; unregister refused with files and allowed with empty folders; cleanup spares a held file and removes one nobody holds.
- [ ] Run it: fails on the missing module.
- [ ] Implement. Old tests that expect a stamp after a page drops its image now expect none, because the project still holds it.
- [ ] `npx vitest run test/file-placement.test.ts test/tools.test.ts test/files-tool.test.ts test/files.test.ts` passes.

### Task 2: ProjectFileStore and REST

**Files:** create `src/store/projectFiles.ts`, `src/web/fileRoutes.ts`, `src/web/sendStored.ts`, `test/project-files.test.ts`, `test/files-web.test.ts`; modify `src/web/app.ts`, `src/server.ts`, `src/store/files.ts` (more media types).

**Consumes:** Task 1. **Produces:** the routes in section 5 of the spec, and:

```ts
export type FileType = "image" | "video" | "pdf" | "other";
export class ProjectFileStore {
  constructor(db: Db, activityLog: ActivityLogStore);
  getProject(id: number): { id: number; name: string } | null;
  counts(): Map<number, number>;
  tree(projectId: number): FileTree;                       // { folders, files, totals }
  info(id: number): ProjectFileInfo;                       // used_in with titles, storage_path
  put(projectId: number, input: { kind: AssetKind; hash: string; name?: string; folderId: number | null }): { file: ProjectFile; existing: boolean };
  checkFolderPath(projectId: number, path: string): void;
  folderAt(projectId: number, path: string, opts: { create: boolean }): number | null;
  addFolder(projectId: number, parentId: number | null, name: string): FileFolder;
  editFolder(id: number, input: { name?: string; parent_id?: number | null }): FileFolder;
  removeFolder(id: number): void;
  edit(id: number, input: { name?: string; folder_id?: number | null }): ProjectFile;
  remove(id: number): void;
}
```

- [ ] Write both test files: locked folders refuse rename, move, delete and subfolders; cycles refused; used file and folder with a used file refused with the document named; rename keeps the extension; access levels (401, 403, view cannot change); raw upload of `.json`, empty body, over-size, duplicate; download name; `Range` on `/img`, `/file` and download; `?thumb=1`; `file_count`.
- [ ] Implement, then `npx vitest run test/project-files.test.ts test/files-web.test.ts test/web.test.ts` passes.

### Task 3: MCP

**Files:** modify `src/mcp/handlers.ts`, `src/mcp/server.ts`, `src/lib/uploadTickets.ts`, `src/web/app.ts` (ticket upload); create `test/project-files-tools.test.ts`; modify `test/mcp-catalog.test.ts`.

- [ ] Tests: `add_file` and `add_image` with `project` and `folder` return `path` and `file_id`; a ticket carries its folder; `folder` without `project` is refused; view-only callers are refused; `list_files` filters and counts past `limit`; `edit_file` renames and moves; no `delete_file`.
- [ ] Implement; catalog test passes at 47 tools.

### Task 4: Portal

**Files:** create `client/src/lib/projectFiles.ts`, `client/src/lib/uploadFile.ts`, `client/src/components/FilesView.tsx`, `client/src/components/FileDialog.tsx`, `client/src/components/FolderPicker.tsx`, `test/project-files-client.test.ts`; modify `useHash.ts`, `projectViews.ts`, `ProjectView.tsx`, `ProjectViewIcon.tsx`, `NotesApp.tsx` if it lists tabs itself, `api.ts`, `useServerEvents.ts`, `fileViewer.ts` (share its preview with the dialog), `ActivityLogModal.tsx`, `theme.css`, `vite.config.ts` (proxy `/file`).

- [ ] Tests for the pure helpers: URL params, filter by type, text and Unused with paths, sort, folder sizes, breadcrumbs, document snippet.
- [ ] Implement, then typecheck and build.
- [ ] Drive it in a browser: light, dark, phone width; browse, filter, upload, seek a video, rename, move, delete refused and allowed.

### Task 5: Documentation and gates

- [ ] HelpModal (EN and TH), `docs/skill/SKILL.md` and its global copy, `README.md`, `AGENTS.md` layout.
- [ ] `npm run typecheck`, full `npm test`, `npm run build`, leak scan, then the development site.
