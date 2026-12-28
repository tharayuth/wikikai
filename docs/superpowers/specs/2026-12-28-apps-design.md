# Apps: small web apps an agent writes and people open

Approved 2026-12-28.

## Why

A mockup, an infographic or an interactive explanation is a small web app: some HTML,
scripts and styles that belong together. Stored as ordinary files it does not work.
Every edit makes a new file with a new link, so links in documents go stale, and files
stored one by one cannot refer to each other.

## What

- An **app** is a set of files in a project, opened as one thing at a fixed link, `/app/12`.
- An agent creates it, reads it, and changes part of it without sending the rest again.
- Every change is a version. Any kept version can be opened and restored.
- It is listed in the project's Files tab, with an **Apps** filter, and opens there.
- A document shows it in place with an ```` ```app ```` block, on public share pages too.
- Common libraries are built in: React, React Flow, ECharts, D3, Mermaid, Tailwind.
  An app loads only what it imports. It may also bring its own code or use a CDN.

Not in the first version: an app cannot save what is typed into it, and cannot read
WikiKai's data. There is no editor for an app's code in the portal.

## Approaches

1. **A set of files with its own tables** (chosen). A fixed link, relative paths between
   files, versions, and small edits all follow from it.
2. **Plain HTML files in Files.** Nothing to build, but it has the problems above.
3. **An inline code block in a page.** Simple for ten lines, but a real app would fill the
   page's text, its revisions and its search index, and could not be used twice.

## Storage

In SQLite, not on disk. One transaction writes a version, a deleted app leaves no stray
files, and the database backup that already runs holds every app.

- `apps`: project, folder, name, description, current version.
- `app_versions`: number, note, who, when, and a random `key`.
- `app_files`: one row per content of a path, valid for versions `[since, until)`. An edit
  to one file stores that file only.
- `page_apps`: which pages show which app. `app_assets`: which stored files the current
  version mentions.

Limits: 2 MB a file, 10 MB and 200 files an app, and the last 50 versions. Large media
belongs in the project's Files, linked as `/img/…` or `/file/…`. Such a file counts as used
by the app, so it cannot be deleted from under it, and is kept while a kept version
mentions it.

## Addresses and access

- `/app/12` is the link people use. It needs a login and access to the project, and shows
  the current version (`?version=3` for another) in a frame that fills the window.
- `/app/12/<key>/…` serves the files. A sandboxed page sends no login cookie with its own
  requests, so the key in the path is what gives access, as the hash does for `/file/…`.
  Each version has its own key, and its content never changes, so browsers can keep it.
- Every response carries the sandbox used for stored HTML files: scripts run in an origin
  of their own, with no session, no storage, no API, and no way to move the portal.
  `allow-same-origin` must never be added.
- A document shows an app only when the reader may see the app's project. A public share
  page shows only apps of the document's own project, or an editor of one project could
  publish another project's app by guessing its number.
- An app moves with a document to another project when nothing outside that project
  uses it.

## Libraries

`npm run build:app-lib` bundles them into `app-lib/`, served at `/app-lib/`. The server adds
an import map to each HTML file, so `import * as echarts from "echarts"` works as written.
An app's own import map is kept and wins. Tailwind is a script tag, because it has to run
before the page is drawn.

Addresses carry the major version (`/app-lib/echarts@6.js`). **A major version that has
shipped is never removed**: add the new one beside it (an npm alias) and point the import
map at it for new versions only if old apps keep working.

`.jsx`, `.ts` and `.tsx` files are compiled when served.

## Checking

An agent usually cannot see the app. Saving returns `problems`: syntax errors, imports and
links to files that are not there, and libraries that are not built in. The version is saved
anyway, since a half-finished set is a normal step.

## MCP

Three tools: `add_app`, `read_app`, `edit_app`. `list_files` lists apps as well. There is no
delete, as for files, notes and tasks. `get_example` has an `app` template that holds the
how-to, so the catalog does not.

## Rules shared with files

- An app that a document or task of its own project uses cannot be deleted, nor can a
  folder holding it. Uses in other projects are only counted, and the portal says so
  before deleting. They must not block it: its owners cannot see or fix them, so anybody
  could make an app undeletable by naming its number.
- App code is untrusted input for the server too. The compiler runs one job at a time,
  with a time limit, and is restarted when a job ends its process. HTML is read in one
  pass, never with patterns that start over at every tag.
- An app cannot be put in `Documents` or a document's folder: those come and go with the
  document.
- A project that holds apps cannot be unregistered.
