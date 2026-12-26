# Project Files

**Date:** 2026-12-26
**Status:** Approved by the owner on 2026-12-26
**Scope:** Give every project a Files tab: folders, a filterable list, file info,
total space used, and a viewer. Files attached to documents land there too, and
their links keep working.

---

## 1. Motivation

Uploads go into two shared pools, `images` and `files`, keyed by content hash. No
record says which project a file belongs to, what it was called (images keep only
alt text), or where it is used. Nobody can see what a project stores or how much
space it takes, and a file that no document mentions is deleted after a grace
period, so there is no way to simply keep one.

### 1.1 Success criteria

- A project's files can be browsed by folder, filtered by type and opened, with
  the total space shown.
- A file attached to a document appears in that document's project without anyone
  doing anything extra, whichever way it was uploaded.
- Every `/img/<hash>` and `/file/<hash>` link that works today still works after
  the upgrade, and after any later move or rename.
- A file placed in a project stays until a person deletes it.
- A file a document still uses cannot be deleted from the Files tab.

### 1.2 Non-goals

- Real folders on disk. The owner chose to manage folders in the database.
- Versions of a file, a trash for files, per-folder permissions, sharing a folder
  publicly, storage quotas, uploads above the current 50 MB.
- File names in the portal's global search, and a "pick from Files" button in the
  page editor. Both fit later without a schema change.

## 2. Approaches considered

| | How | Trade-off |
|---|---|---|
| **A. Folders in the database** (chosen) | Bytes stay content-addressed. A row per project places a file in a folder under a name. | Nothing moves on disk, moves and renames are instant, a file shared by projects is stored once, rollback is easy. On the server's disk the names stay hashes. |
| B. Real folders on disk | Bytes live at `<project>/<folder>/<name>`. | Disk matches the portal, but every stored file must be moved once, a rename of a project moves a tree, and shared files are duplicated. |
| C. Listing only | Derive a flat list from documents; no folders. | Cheapest, but nothing can be kept without a document, and there is no folder system, which was asked for. |

The owner picked A over B on 2026-12-26.

## 3. Rules

**Placement**

1. A *project file* is a stored image or attachment placed in one project, under
   one folder, with a name. The bytes are shared; the placement is not.
2. A project holds the same content at most once, whichever pool its bytes are in.
   Uploading it again returns the existing entry and its path instead of making a
   second one.
3. Whenever a page is saved, every `/img/` and `/file/` hash in it that its project
   does not hold yet gets an entry in that document's folder. Task descriptions
   work the same way, except that their files go to the project's top level.
4. An upload may name a project and folder up front. Missing folders are created.
   Without a project, the upload belongs to none until a page or task uses it, and
   the existing 7-day cleanup applies until then.

**Folders**

5. Folders nest freely. Names are 1 to 100 characters, unique within their parent
   ignoring case, and cannot contain `/` or control characters, or be `.` or `..`.
6. `Documents` is a locked folder at the top level, created when first needed. It
   holds one locked folder per document, shown as `&12 <current title>` with any
   `/` in the title replaced by `-`. Locked folders cannot be renamed, moved or
   deleted, and take no subfolders. Files can be moved in and out of a document's
   folder; it goes with its last file and comes back when the document next needs
   it. The 100-character limit does not apply to these names; a name is cut to
   it when the folder unlocks.
7. When a document is deleted its folder unlocks and keeps its last name, or goes
   if it is empty. When a page or document moves to another project:
   - A file it uses that sits in the document's own folder, and that nothing left in
     the old project uses, moves to the document's folder in the new project.
   - Any other file it uses stays where it is and gets a second entry in the new
     project. A file someone filed in their own folder is never taken out of it.
   - After a document moves, its old folder is treated as if the document had been
     deleted.
8. A folder can be deleted only when it is empty, or together with its contents
   when none of them is in use.

**Names**

9. File names are unique within a folder ignoring case; a clash gets ` (2)`, ` (3)`.
   Renaming keeps the extension. The name of an image comes from its original
   filename when the upload gave one, else its alt text, else `image-<8 hex>`.
10. Renaming changes the listing and the download from the Files tab. The card in a
    document keeps the name written in the document.

**Lifetime**

11. A file is *used* in a project when one of that project's pages (archived ones
    included) or task descriptions mentions it. The Files tab marks the rest
    **Unused** and can list only those. Use by another project does not count: that
    project has its own entry, which keeps the bytes.
12. A used file cannot be deleted; the message names the documents and tasks. An
    unused one can, after a confirmation. Its bytes go once no project holds it, by
    the existing cleanup, which still spares anything an old page revision mentions.
13. The cleanup never removes a file that any project holds. This changes today's
    behaviour: an image dropped from a page, or left by a deleted page, used to go
    after 7 days and now stays, marked Unused, until a person deletes it.
14. A project that holds files cannot be unregistered, as with tasks and notes. Once
    no file is left, its folders go with it.

**Access**

15. Viewing a project's files needs view access to it; changing them needs edit.
    The raw `/img/` and `/file/` links stay open to anyone who has them, as today.
    Nothing about use in other projects is shown or returned.

## 4. Data model

```sql
CREATE TABLE IF NOT EXISTS file_folders (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id    INTEGER REFERENCES file_folders(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  role         TEXT CHECK (role IN ('documents','document')),  -- NULL = a person's folder
  knowledge_id INTEGER REFERENCES knowledge(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_file_folders_name
  ON file_folders(project_id, COALESCE(parent_id, 0), name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS project_files (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  folder_id   INTEGER REFERENCES file_folders(id) ON DELETE RESTRICT,  -- NULL = top level
  kind        TEXT NOT NULL CHECK (kind IN ('image','file')),          -- pool to open it from
  hash        TEXT NOT NULL,
  name        TEXT NOT NULL,
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (project_id, hash)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_project_files_name
  ON project_files(project_id, COALESCE(folder_id, 0), name COLLATE NOCASE);

-- Which pages mention which stored file. Written beside pages_fts.
CREATE TABLE IF NOT EXISTS page_assets (
  page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,
  hash    TEXT NOT NULL,
  PRIMARY KEY (page_id, kind, hash)
);
CREATE INDEX IF NOT EXISTS idx_page_assets_hash ON page_assets(hash);
```

Both pools hash the bytes the same way, so usage and cleanup compare hashes alone:
an entry keeps the content alive in whichever pool, or pools, hold it.

Added by migration: `images.name` (original filename, nullable) and
`pages.assets_version` (the page version `page_assets` was built from).

**Upgrade.** Three idempotent steps run on every open, in document order:

1. Pages whose `assets_version` differs from their `version` are scanned into
   `page_assets`.
2. Every file mentioned by a page or a task description that its project does not
   hold gets an entry by rule 3.
3. `Documents` subfolders whose document is gone, or now belongs to another
   project, unlock by rule 7.

The first open after the upgrade fills every project from existing documents; later
opens find nothing to do. The same steps repair edits and moves made by an older
build after a rollback. Nothing on disk moves.

**Rollback.** An older build ignores the new tables. Its cleanup does not know rule
13, so files kept without a document would be removed after 7 days on that build.

## 5. Server

- `src/store/projectFiles.ts` (`ProjectFileStore`) owns every rule in section 3:
  folders, placement, naming, moves, deletion, usage, totals.
- `PageStore.syncFts` is the one place all page writes pass, so it also writes
  `page_assets` and applies rule 3. Moving a page or a document calls rule 7.
- `orphanGc.ts` counts every hash in `project_files` as live, in both pools. The
  tool descriptions, the skill and the tests that promise removal after 7 days
  change to match rule 13.
- REST in `src/web/fileRoutes.ts`, thin over the store:

| Route | Does |
|---|---|
| `GET /api/projects/:id/files` | The whole tree: folders, files, totals by type, `can_edit` |
| `POST /api/projects/:id/files?name=&folder=` | Upload one file as the raw body |
| `POST /api/projects/:id/folders` | Create a folder |
| `PATCH /api/folders/:id`, `DELETE /api/folders/:id` | Rename or move; delete |
| `GET /api/files/:id` | Info, including where it is used |
| `PATCH /api/files/:id`, `DELETE /api/files/:id` | Rename or move; delete |
| `GET /api/files/:id/download` | The bytes, under the project's name for the file |

- The portal uploads with `Content-Type: application/octet-stream` and the type
  comes from the name, because the app-wide JSON parser would otherwise consume a
  `.json` file before the route sees it.
- `GET /api/projects` gains `file_count`.
- An uploaded PNG, JPEG, GIF, WebP or SVG up to 10 MB goes to the image pool, so it
  can be embedded in a page; everything else goes to the attachment pool.
- `/img/` and `/file/` answer range requests. Without them a video cannot be seeked
  and Safari may refuse to play it. `/img/<hash>?thumb=1` serves a small WebP from
  the existing variant cache.
- Changes emit `file-changed` with the project id and are recorded in the activity
  log. Entries created by saving a page are not logged; the page edit already is.

## 6. MCP

Agents can place and organise files but not delete them, as with tasks and notes.

- `get_upload_url`, `add_image` and `add_file` take optional `project` and `folder`
  (a path such as `payment/slips`). The image upload link also takes `name`.
  Answers include the file's `path` in the project.
- `list_files({ project, folder?, type?, query?, unused? })` returns path, size,
  type, `src`, and the pages that use each file.
- `edit_file({ id, name?, folder? })` renames or moves.

47 tools. The catalog is at 44,750 of 45,000 characters, so the budget rises to
47,000, with the reason noted in the test as before.

## 7. Portal

**Where it is.** `Files` is the last tab, after Notes, with its icon in the sidebar
row, blue when the project holds any file, and in the header tabs of the phone app.

```
Files · 128 files · 74 MB                 [New folder] [Upload]
[All 128] [Images 96] [Video 3] [PDF 14] [Other 15] [Unused 4]   Search…
webshop / payment
  Name             Size     Added        Used in
  slips/           4.1 MB   12 files
  checkout.png     320 KB   2026-12-20   &12
  contract.pdf     2.1 MB   2026-12-18   &12 &40
```

- Without a filter the list shows one folder, folders first. With a type, search
  text or Unused it shows every match in this folder and below, with its path.
- Sorted by name, size or date added. Images show a small thumbnail.
- The totals in the header are for the whole project and count each file once.
  Each folder row shows the size of everything below it.
- Opening a file shows it in a dialog: images, PDF, video, audio and text in place,
  others with a download button. Beside it is the info: name, path, type, size,
  pixel size, who added it and when, where it is used, and where the bytes are
  stored relative to the data directory. It has Download, Copy link and Copy for a
  document (image markdown or a `file` fence).
- People with edit access can upload by button or by dropping files, with progress,
  and rename, move or delete one file or a selection.
- URL: `/?calendar=7&view=files&folder=12&file=34`.

## 8. Testing

- Store tests for each rule in section 3, including: the same content in two
  projects; moving a page and a document between projects; deleting a document;
  name clashes; the upgrade scan run twice; a page edited while `assets_version` is
  stale; a document moved by an older build; the same PNG in both pools;
  unregistering a project whose folders are empty; cleanup sparing a held file and
  removing one that nobody holds.
- Route tests for access levels, raw upload, download names and range requests.
- Tool tests for the new parameters and tools, and the catalog budget.
- Browser checks in light, dark and phone width: browse, filter, upload, open a
  video and seek, rename, move, delete refused and allowed.

## 9. Documentation

HelpModal (EN and TH), `docs/skill/SKILL.md` with its global copy, `README.md`,
the repo layout in `AGENTS.md`, and the tutorial document after the release.

## 10. Left to the builder

Component structure, exact wording, thumbnail size, the order of work, and how the
folder picker in the move dialog looks.
