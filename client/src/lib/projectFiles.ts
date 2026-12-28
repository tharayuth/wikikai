import type { FileFolder, FileType, ProjectApp, ProjectFile } from "../store/api";

/** What the Files tab shows, worked out from the whole tree of a project. */

export type FileFilter = "all" | "app" | FileType | "unused";
export type FileSortKey = "name" | "size" | "added";

export interface FileSort {
  key: FileSortKey;
  desc: boolean;
}

export const FILE_FILTERS: readonly { filter: FileFilter; label: string }[] = [
  { filter: "all", label: "All" },
  { filter: "app", label: "Apps" },
  { filter: "image", label: "Images" },
  { filter: "video", label: "Video" },
  { filter: "pdf", label: "PDF" },
  { filter: "other", label: "Other" },
  { filter: "unused", label: "Unused" },
];

export interface FolderRow extends FileFolder {
  /** Everything in it, at any depth. */
  count: number;
  bytes: number;
}

export interface FileRow extends ProjectFile {
  /** Set while filtering, when files of several folders are listed together. */
  where: string | null;
}

export interface AppRow extends ProjectApp {
  where: string | null;
}

export interface FileTree {
  folders: readonly FileFolder[];
  files: readonly ProjectFile[];
  apps: readonly ProjectApp[];
}

export function isUnusedFile(file: Pick<ProjectFile, "used_by">): boolean {
  const { documents, tasks, apps } = file.used_by;
  return documents.length + tasks.length + apps.length === 0;
}

export function isUnusedApp(app: Pick<ProjectApp, "used_by">): boolean {
  const { documents, tasks, elsewhere } = app.used_by;
  return documents.length + tasks.length + elsewhere === 0;
}

function matches(file: ProjectFile, filter: FileFilter): boolean {
  return filter === "all" || (filter === "unused" ? isUnusedFile(file) : file.type === filter);
}

function matchesApp(app: ProjectApp, filter: FileFilter): boolean {
  return filter === "all" || filter === "app" || (filter === "unused" && isUnusedApp(app));
}

/** From the top level down to `id`. Empty for the top level or a folder that is gone. */
export function folderTrail(folders: readonly FileFolder[], id: number | null): FileFolder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const trail: FileFolder[] = [];
  for (let at = id === null ? undefined : byId.get(id); at && !trail.includes(at); ) {
    trail.unshift(at);
    at = at.parent_id === null ? undefined : byId.get(at.parent_id);
  }
  return trail;
}

export function folderPath(folders: readonly FileFolder[], id: number | null): string {
  return folderTrail(folders, id)
    .map((f) => f.name)
    .join("/");
}

/** `id` and every folder below it. */
export function folderWithDescendants(folders: readonly FileFolder[], id: number): Set<number> {
  const out = new Set([id]);
  // A Set visits what is added while it is being walked.
  for (const at of out) for (const f of folders) if (f.parent_id === at) out.add(f.id);
  return out;
}

/** The files or apps in a folder at any depth. Null is the top level, so all of them. */
export function filesBelow<T extends { folder_id: number | null }>(
  files: readonly T[],
  folders: readonly FileFolder[],
  folderId: number | null,
): readonly T[] {
  if (folderId === null) return files;
  const inside = folderWithDescendants(folders, folderId);
  return files.filter((f) => f.folder_id !== null && inside.has(f.folder_id));
}

export function filterCounts(files: readonly ProjectFile[], apps: readonly ProjectApp[]): Record<FileFilter, number> {
  const counts: Record<FileFilter, number> = { all: apps.length, app: apps.length, image: 0, video: 0, pdf: 0, other: 0, unused: apps.filter(isUnusedApp).length };
  for (const file of files) {
    counts.all++;
    counts[file.type]++;
    if (isUnusedFile(file)) counts.unused++;
  }
  return counts;
}

/** Numbers inside names sort by value, so `&9` comes before `&12`. */
const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

function sorted<T extends { id: number; name: string }>(rows: T[], sort: FileSort, value: (row: T) => number | string): T[] {
  const by = (a: T, b: T): number => {
    if (sort.key === "name") return byName(a, b);
    const [x, y] = [value(a), value(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  };
  return rows.sort((a, b) => (sort.desc ? -by(a, b) : by(a, b)) || byName(a, b) || a.id - b.id);
}

/**
 * One folder: folders, then apps, then files. With a filter or search text, every
 * match in it and below, with its path. Folders have no date, so sorting by one
 * leaves them by name.
 */
export function browseFiles(
  tree: FileTree,
  view: { folderId: number | null; filter: FileFilter; text: string; sort: FileSort },
): { folders: FolderRow[]; apps: AppRow[]; files: FileRow[] } {
  const { folderId, filter, sort } = view;
  const text = view.text.trim().toLowerCase();
  const paths = new Map(tree.folders.map((f) => [f.id, folderPath(tree.folders, f.id)]));
  const value = (row: ProjectFile | ProjectApp): number | string => (sort.key === "size" ? row.size_bytes : row.created_at);

  if (filter !== "all" || text) {
    const found = <T extends ProjectFile | ProjectApp>(rows: readonly T[], fits: (row: T) => boolean): (T & { where: string })[] =>
      sorted(
        filesBelow(rows, tree.folders, folderId)
          .map((row) => ({ ...row, where: row.folder_id === null ? "" : paths.get(row.folder_id) ?? "" }))
          .filter((row) => fits(row) && `${row.where}/${row.name}`.toLowerCase().includes(text)),
        sort,
        value,
      );
    return {
      folders: [],
      apps: found(tree.apps, (app) => matchesApp(app, filter)),
      files: found(tree.files, (file) => matches(file, filter)),
    };
  }

  const folders = tree.folders
    .filter((f) => f.parent_id === folderId)
    .map((f) => {
      const below = [...filesBelow(tree.files, tree.folders, f.id), ...filesBelow(tree.apps, tree.folders, f.id)];
      return { ...f, count: below.length, bytes: below.reduce((sum, row) => sum + row.size_bytes, 0) };
    });
  const here = <T extends ProjectFile | ProjectApp>(rows: readonly T[]): (T & { where: null })[] =>
    sorted(rows.filter((row) => row.folder_id === folderId).map((row) => ({ ...row, where: null })), sort, value);
  return {
    folders: sorted(folders, sort.key === "added" ? { key: "name", desc: false } : sort, (f) => f.bytes),
    apps: here(tree.apps),
    files: here(tree.files),
  };
}

export interface MoveTarget {
  id: number | null;
  name: string;
  depth: number;
  disabled: boolean;
}

/** Every place a selection could go, as an indented tree. Mirrors what the server
 *  allows: `Documents` itself takes nothing, a document's folder takes files only,
 *  and a folder cannot go inside itself. */
export function moveTargets(
  folders: readonly FileFolder[],
  movingFolders: readonly number[],
  movingApps = false,
): MoveTarget[] {
  const blocked = new Set(movingFolders.flatMap((id) => [...folderWithDescendants(folders, id)]));
  const out: MoveTarget[] = [{ id: null, name: "Top level", depth: 0, disabled: false }];
  const visit = (parentId: number | null, depth: number): void => {
    for (const f of folders.filter((x) => x.parent_id === parentId).sort(byName)) {
      const holdsFiles = !f.locked || f.knowledge_id !== null;
      out.push({
        id: f.id,
        name: f.name,
        depth,
        disabled: blocked.has(f.id) || !holdsFiles || (f.locked && (movingApps || movingFolders.length > 0)),
      });
      visit(f.id, depth + 1);
    }
  };
  visit(null, 1);
  return out;
}

/** The name without its extension, which a rename keeps. */
export function fileStem(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** What to paste into a page: an image, or a card for anything else. */
export function documentSnippet(file: ProjectFile): string {
  if (file.kind === "image") return `![${fileStem(file.name).replace(/[[\]\\]/g, " ").trim()}](${file.src})`;
  const { src, name, size_bytes, mime } = file;
  return "```file\n" + JSON.stringify({ src, name, size_bytes, mime }) + "\n```";
}

/** What to paste into a page to show an app there. */
export function appSnippet(app: Pick<ProjectApp, "id">): string {
  return "```app\n" + JSON.stringify({ src: `/app/${app.id}`, height: 480 }) + "\n```";
}

/** `3 files, 1 app`, leaving out what there is none of. */
export function contentsLabel(files: number, apps: number): string {
  const count = (n: number, one: string): string => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;
  if (apps === 0) return count(files, "file");
  return files === 0 ? count(apps, "app") : `${count(files, "file")}, ${count(apps, "app")}`;
}
