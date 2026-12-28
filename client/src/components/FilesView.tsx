import { useEffect, useMemo, useRef, useState } from "react";
import { useAppDispatch } from "../store";
import { showToast } from "../store/uiSlice";
import {
  portalApi,
  useAddFileFolderMutation,
  useDeleteFileFolderMutation,
  useDeleteProjectAppMutation,
  useDeleteProjectFileMutation,
  useListProjectFilesQuery,
  useUpdateFileFolderMutation,
  useUpdateProjectAppMutation,
  useUpdateProjectFileMutation,
  type FileFolder,
  type ProjectApp,
  type ProjectFile,
} from "../store/api";
import { buildFileSearch, buildFolderSearch, currentQueryString, navigateTo } from "../hooks/useHash";
import { apiErrorMessage } from "../lib/taskBoard";
import {
  FILE_FILTERS,
  browseFiles,
  contentsLabel,
  filesBelow,
  fileStem,
  filterCounts,
  folderTrail,
  isUnusedApp,
  isUnusedFile,
  type AppRow,
  type FileFilter,
  type FileRow,
  type FileSort,
  type FileSortKey,
  type FolderRow,
} from "../lib/projectFiles";
import { droppedFiles, inBatches, uploadProjectFile } from "../lib/uploadFile";
import { formatBytes } from "../../../src/lib/formatBytes.js";
import { AppDialog } from "./AppDialog";
import { AppLink, FileDialog, PageLink, TaskLink } from "./FileDialog";
import { FileIcon } from "./FileIcon";
import { FolderPicker, NameDialog } from "./FileForms";

/** Requests in flight at once, for uploads and for changes to a selection. */
const CONCURRENCY = 3;
/** Documents and tasks named in a row before "+N". */
const ROW_USES = 3;

interface Upload {
  id: number;
  name: string;
  progress: number;
  /** Set when it is over, unless it simply worked. */
  note: string | null;
  state: "sending" | "done" | "failed";
}

interface Selection {
  files: ProjectFile[];
  folders: FileFolder[];
  apps: ProjectApp[];
}

const NOTHING: Selection = { files: [], folders: [], apps: [] };

type Form =
  | { kind: "new-folder" }
  | { kind: "rename-file"; file: ProjectFile }
  | { kind: "rename-folder"; folder: FileFolder }
  | { kind: "rename-app"; app: ProjectApp }
  | { kind: "move"; items: Selection };

interface Props {
  projectId: number;
  folderId: number | null;
  fileId: number | null;
  appId: number | null;
}

const countLabel = (n: number): string => `${n.toLocaleString()} file${n === 1 ? "" : "s"}`;

function openFolder(id: number | null): void {
  navigateTo({ kid: null }, { search: buildFolderSearch(currentQueryString(), id) });
}

function openFile(id: number | null, kind: "file" | "app" = "file"): void {
  navigateTo({ kid: null }, { search: buildFileSearch(currentQueryString(), id, kind) });
}

/** A project's files: folders, what documents use, and what was added by hand.
 *  Give it the project as its `key`: a list, a tick or an upload carried over
 *  from another project would act on that project's files. */
export function FilesView({ projectId, folderId: requestedFolderId, fileId, appId }: Props): JSX.Element {
  const dispatch = useAppDispatch();
  const { data, error, isLoading } = useListProjectFilesQuery(projectId);
  const [addFolder] = useAddFileFolderMutation();
  const [updateFolder] = useUpdateFileFolderMutation();
  const [deleteFolder] = useDeleteFileFolderMutation();
  const [updateFile] = useUpdateProjectFileMutation();
  const [deleteFile] = useDeleteProjectFileMutation();
  const [updateApp] = useUpdateProjectAppMutation();
  const [deleteApp] = useDeleteProjectAppMutation();

  const [filter, setFilter] = useState<FileFilter>("all");
  const [text, setText] = useState("");
  const [sort, setSort] = useState<FileSort>({ key: "name", desc: false });
  const [pickedFiles, setPickedFiles] = useState<ReadonlySet<number>>(new Set());
  const [pickedFolders, setPickedFolders] = useState<ReadonlySet<number>>(new Set());
  const [pickedApps, setPickedApps] = useState<ReadonlySet<number>>(new Set());
  const [form, setForm] = useState<Form | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const nextUpload = useRef(1);
  const fileInput = useRef<HTMLInputElement>(null);

  const tree = useMemo(() => ({ folders: data?.folders ?? [], files: data?.files ?? [], apps: data?.apps ?? [] }), [data]);
  const trail = useMemo(() => folderTrail(tree.folders, requestedFolderId), [tree, requestedFolderId]);
  // A link to a folder that is gone shows the top level.
  const folder = trail[trail.length - 1] ?? null;
  const folderId = folder?.id ?? null;
  const counts = useMemo(
    () => filterCounts(filesBelow(tree.files, tree.folders, folderId), filesBelow(tree.apps, tree.folders, folderId)),
    [tree, folderId],
  );
  const rows = useMemo(() => browseFiles(tree, { folderId, filter, text, sort }), [tree, folderId, filter, text, sort]);
  const canEdit = data?.can_edit ?? false;
  const isDocumentsRoot = folder !== null && folder.locked && folder.knowledge_id === null;
  const canUploadHere = canEdit && !isDocumentsRoot;

  // What is ticked must be on screen, or a delete could take more than it shows.
  useEffect(() => clearPicked(), [folderId, filter, text]);

  const picked: Selection = {
    files: rows.files.filter((f) => pickedFiles.has(f.id)),
    folders: rows.folders.filter((f) => pickedFolders.has(f.id)),
    apps: rows.apps.filter((a) => pickedApps.has(a.id)),
  };
  const pickedCount = sizeOf(picked);
  const pickable = rows.files.length + rows.apps.length + rows.folders.filter((f) => !f.locked).length;

  function clearPicked(): void {
    setPickedFiles(new Set());
    setPickedFolders(new Set());
    setPickedApps(new Set());
  }
  const toggle = (set: ReadonlySet<number>, id: number): Set<number> => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  };
  const toggleAll = (): void => {
    if (pickedCount === pickable) {
      clearPicked();
      return;
    }
    setPickedFiles(new Set(rows.files.map((f) => f.id)));
    setPickedFolders(new Set(rows.folders.filter((f) => !f.locked).map((f) => f.id)));
    setPickedApps(new Set(rows.apps.map((a) => a.id)));
  };

  const toast = (message: string, kind: "success" | "error" | "info"): void => {
    dispatch(showToast({ message, kind }));
  };

  /** Change each item on its own, then say what happened to all of them. */
  const applyToAll = async (
    items: Selection,
    done: string,
    failed: string,
    change: {
      file: (f: ProjectFile) => Promise<unknown>;
      folder: (f: FileFolder) => Promise<unknown>;
      app: (a: ProjectApp) => Promise<unknown>;
    },
  ): Promise<boolean> => {
    const errors: string[] = [];
    let ok = 0;
    // One kind at a time, apps first: a file an app shows cannot be deleted before it.
    const work = [
      items.apps.map((a) => () => change.app(a)),
      items.folders.map((f) => () => change.folder(f)),
      items.files.map((f) => () => change.file(f)),
    ];
    for (const kind of work) {
      await inBatches(kind, CONCURRENCY, async (run) => {
        try {
          await run();
          ok++;
        } catch (e) {
          errors.push(apiErrorMessage(e, failed));
        }
      });
    }
    clearPicked();
    if (errors.length === 0) toast(`${done} ${ok} item${ok === 1 ? "" : "s"}`, "success");
    else toast(`${ok > 0 ? `${done} ${ok}. ` : ""}${errors[0]}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ""}`, "error");
    return errors.length === 0;
  };

  const move = (items: Selection, to: number | null): void => {
    setForm(null);
    void applyToAll(items, "Moved", "Could not move it", {
      file: (f) => updateFile({ id: f.id, projectId, patch: { folder_id: to } }).unwrap(),
      folder: (f) => updateFolder({ id: f.id, projectId, patch: { parent_id: to } }).unwrap(),
      app: (a) => updateApp({ id: a.id, projectId, patch: { folder_id: to } }).unwrap(),
    });
  };

  const remove = async (items: Selection): Promise<boolean> => {
    const below = (of: readonly { folder_id: number | null }[]): number =>
      items.folders.reduce((n, f) => n + filesBelow(of, tree.folders, f.id).length, 0);
    const [filesInside, appsInside] = [below(tree.files), below(tree.apps)];
    const only = sizeOf(items) === 1 ? [...items.files, ...items.folders, ...items.apps][0] : null;
    const what = only ? `${items.apps.length === 1 ? "the app " : ""}"${only.name}"` : `${sizeOf(items)} items`;
    const inside = filesInside + appsInside > 0 ? `, with ${contentsLabel(filesInside, appsInside)} inside` : "";
    const apps = [...items.apps, ...items.folders.flatMap((f) => filesBelow(tree.apps, tree.folders, f.id))];
    const elsewhere = apps.reduce((n, app) => n + app.used_by.elsewhere, 0);
const warning = elsewhere > 0 ? ` Other projects use it too (${elsewhere}), and will no longer show it.` : "";
    if (!window.confirm(`Delete ${what}${inside}? This cannot be undone.${warning}`)) return false;
    return applyToAll(items, "Deleted", "Could not delete it", {
      file: (f) => deleteFile({ id: f.id, projectId }).unwrap(),
      folder: (f) => deleteFolder({ id: f.id, projectId }).unwrap(),
      app: (a) => deleteApp({ id: a.id, projectId }).unwrap(),
    });
  };

  const upload = async (files: File[]): Promise<void> => {
    if (files.length === 0) return;
    const batch = files.map((file) => ({ id: nextUpload.current++, file }));
    const update = (id: number, change: Partial<Upload>): void =>
      setUploads((all) => all.map((u) => (u.id === id ? { ...u, ...change } : u)));
    setUploads((all) => [
      ...all.filter((u) => u.state !== "done"),
      ...batch.map(({ id, file }): Upload => ({ id, name: file.name, progress: 0, note: null, state: "sending" })),
    ]);
    let toRead = false;
    await inBatches(batch, CONCURRENCY, async ({ id, file }) => {
      try {
        const result = await uploadProjectFile({
          projectId,
          folderId,
          file,
          onProgress: (progress) => update(id, { progress }),
        });
        toRead ||= result.existing;
        update(id, {
          state: "done",
          progress: 1,
          note: result.existing ? `already in this project: ${result.file.path}` : null,
        });
      } catch (e) {
        toRead = true;
        update(id, { state: "failed", note: (e as Error).message });
      }
    });
    if (!toRead) {
      const sent = new Set(batch.map((b) => b.id));
      setUploads((all) => all.filter((u) => !sent.has(u.id)));
      toast(`Uploaded ${countLabel(batch.length)}`, "success");
    }
    dispatch(
      portalApi.util.invalidateTags([
        { type: "ProjectFiles", id: projectId },
        { type: "Projects", id: "LIST" },
      ]),
    );
  };

  /** For NameDialog: null when it worked, else what to say. */
  const tried = async (work: Promise<unknown>, fallback: string): Promise<string | null> => {
    try {
      await work;
      return null;
    } catch (e) {
      return apiErrorMessage(e, fallback);
    }
  };

  if (error) {
    return (
      <div className="viewer-empty">
        <h2>{(error as { status?: number }).status === 403 ? "No access to this project" : "Could not load the files"}</h2>
      </div>
    );
  }
  if (isLoading || !data) return <p className="task-loading">Loading files…</p>;

  const narrowed = filter !== "all" || text.trim() !== "";
  const empty = rows.folders.length + rows.apps.length + rows.files.length === 0;
  const appBytes = tree.apps.reduce((sum, app) => sum + app.size_bytes, 0);
  const sortBy = (key: FileSortKey): void =>
    // Sizes and dates start with the largest and the newest.
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "name" }));
  return (
    <div
      className={`files-view${dragOver ? " drag-over" : ""}`}
      onDragOver={(e) => {
        if (!canUploadHere || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!canUploadHere) return;
        e.preventDefault();
        setDragOver(false);
        const { files, skippedFolders } = droppedFiles(e.dataTransfer);
        if (skippedFolders) toast("Folders cannot be dropped here. Drop the files inside them.", "error");
        void upload(files);
      }}
    >
      <div className="files-toolbar">
        <div className="files-totals">
          <strong>{contentsLabel(data.totals.count, tree.apps.length)}</strong> · {formatBytes(data.totals.bytes + appBytes)}
        </div>
        <div className="project-segments files-filters" role="group" aria-label="Filter files">
          {FILE_FILTERS.map((f) => (
            <button
              key={f.filter}
              type="button"
              aria-pressed={filter === f.filter}
              className={filter === f.filter ? "active" : undefined}
              onClick={() => setFilter(f.filter)}
            >
              {f.label} <span className="files-filter-count">{counts[f.filter]}</span>
            </button>
          ))}
        </div>
        <input
          type="search"
          className="notes-search"
          placeholder="Search files"
          aria-label="Search files"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {canEdit && (
          <div className="files-actions">
            <button type="button" className="file-btn" disabled={folder?.locked} onClick={() => setForm({ kind: "new-folder" })}>
              New folder
            </button>
            <button type="button" className="file-btn primary" disabled={!canUploadHere} onClick={() => fileInput.current?.click()}>
              Upload
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                void upload(Array.from(e.target.files ?? []));
                // So that choosing the same file again counts as a change.
                e.target.value = "";
              }}
            />
          </div>
        )}
      </div>

      <div className="files-bar">
        <nav className="files-trail" aria-label="Folder">
          <button type="button" aria-current={folderId === null ? "page" : undefined} onClick={() => openFolder(null)}>
            All files
          </button>
          {trail.map((f) => (
            <span key={f.id}>
              <i aria-hidden="true">/</i>
              <button type="button" aria-current={f.id === folderId ? "page" : undefined} onClick={() => openFolder(f.id)}>
                {f.name}
              </button>
            </span>
          ))}
        </nav>
        {pickedCount > 0 && (
          <div className="files-picked" role="group" aria-label="Selected files">
            <span>{pickedCount} selected</span>
            {pickedCount === 1 && (
              <button
                type="button"
                className="file-btn"
                onClick={() => setForm(renameForm(picked))}
              >
                Rename
              </button>
            )}
            <button type="button" className="file-btn" onClick={() => setForm({ kind: "move", items: picked })}>Move</button>
            <button type="button" className="file-btn danger" onClick={() => void remove(picked)}>Delete</button>
            <button type="button" className="file-btn" onClick={clearPicked}>Clear</button>
          </div>
        )}
      </div>

      {uploads.length > 0 && <UploadList uploads={uploads} onClose={() => setUploads([])} />}

      {empty ? (
        <div className="project-empty-state">
          <FileIcon name="folder" size={28} />
          <p>
            {narrowed
              ? filter === "app" && tree.apps.length === 0
                ? "No apps yet. Ask an agent to make one: a mockup, a chart to explore, an interactive explanation."
                : "No files match."
              : canUploadHere
                ? "Nothing here yet. Drop files to upload them. Files attached to documents appear by themselves."
                : "Nothing here yet."}
          </p>
        </div>
      ) : (
        <div className="files-scroll">
          <table>
            <thead>
              <tr>
                {canEdit && (
                  <th className="files-tick">
                    <input
                      type="checkbox"
                      aria-label="Select all"
                      checked={pickedCount > 0 && pickedCount === pickable}
                      disabled={pickable === 0}
                      ref={(el) => {
                        if (el) el.indeterminate = pickedCount > 0 && pickedCount < pickable;
                      }}
                      onChange={toggleAll}
                    />
                  </th>
                )}
                <SortHeader label="Name" sortKey="name" sort={sort} onSort={sortBy} />
                <SortHeader label="Size" sortKey="size" sort={sort} onSort={sortBy} />
                <SortHeader label="Added" sortKey="added" sort={sort} onSort={sortBy} />
                <th className="files-uses">Used in</th>
              </tr>
            </thead>
            <tbody>
              {rows.folders.map((f) => (
                <FolderTableRow
                  key={`d${f.id}`}
                  folder={f}
                  canEdit={canEdit}
                  picked={pickedFolders.has(f.id)}
                  onPick={() => setPickedFolders((s) => toggle(s, f.id))}
                />
              ))}
              {rows.apps.map((a) => (
                <AppTableRow
                  key={`a${a.id}`}
                  app={a}
                  canEdit={canEdit}
                  picked={pickedApps.has(a.id)}
                  onPick={() => setPickedApps((s) => toggle(s, a.id))}
                />
              ))}
              {rows.files.map((f) => (
                <FileTableRow
                  key={f.id}
                  file={f}
                  projectId={projectId}
                  canEdit={canEdit}
                  picked={pickedFiles.has(f.id)}
                  onPick={() => setPickedFiles((s) => toggle(s, f.id))}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {fileId !== null && (
        <FileDialog
          key={fileId}
          fileId={fileId}
          onClose={() => openFile(null)}
          onRename={(file) => setForm({ kind: "rename-file", file })}
          onMove={(file) => setForm({ kind: "move", items: { ...NOTHING, files: [file] } })}
          onDelete={(file) => {
            void remove({ ...NOTHING, files: [file] }).then((ok) => ok && openFile(null));
          }}
        />
      )}
      {fileId === null && appId !== null && (
        <AppDialog
          key={appId}
          appId={appId}
          onClose={() => openFile(null)}
          onRename={(app) => setForm({ kind: "rename-app", app })}
          onMove={(app) => setForm({ kind: "move", items: { ...NOTHING, apps: [app] } })}
          onDelete={(app) => {
            void remove({ ...NOTHING, apps: [app] }).then((ok) => ok && openFile(null));
          }}
        />
      )}
      {form?.kind === "new-folder" && (
        <NameDialog
          title={folder ? `New folder in ${folder.name}` : "New folder"}
          action="Create"
          onSubmit={(name) => tried(addFolder({ projectId, parentId: folderId, name }).unwrap(), "Could not create the folder")}
          onClose={() => setForm(null)}
        />
      )}
      {form?.kind === "rename-file" && (
        <NameDialog
          title="Rename file"
          initial={form.file.name}
          selectTo={fileStem(form.file.name).length}
          action="Rename"
          onSubmit={(name) =>
            tried(updateFile({ id: form.file.id, projectId, patch: { name } }).unwrap(), "Could not rename the file")
          }
          onClose={() => setForm(null)}
        />
      )}
      {form?.kind === "rename-app" && (
        <NameDialog
          title="Rename app"
          initial={form.app.name}
          action="Rename"
          onSubmit={(name) =>
            tried(updateApp({ id: form.app.id, projectId, patch: { name } }).unwrap(), "Could not rename the app")
          }
          onClose={() => setForm(null)}
        />
      )}
      {form?.kind === "rename-folder" && (
        <NameDialog
          title="Rename folder"
          initial={form.folder.name}
          action="Rename"
          onSubmit={(name) =>
            tried(updateFolder({ id: form.folder.id, projectId, patch: { name } }).unwrap(), "Could not rename the folder")
          }
          onClose={() => setForm(null)}
        />
      )}
      {form?.kind === "move" && (
        <FolderPicker
          title={moveTitle(form.items)}
          folders={tree.folders}
          movingFolders={form.items.folders.map((f) => f.id)}
          movingApps={form.items.apps.length > 0}
          currentId={sharedPlace(form.items)}
          onPick={(to) => move(form.items, to)}
          onClose={() => setForm(null)}
        />
      )}
    </div>
  );
}

function sizeOf({ files, folders, apps }: Selection): number {
  return files.length + folders.length + apps.length;
}

/** The form that renames the one thing selected. */
function renameForm({ files, folders, apps }: Selection): Form {
  if (files[0]) return { kind: "rename-file", file: files[0] };
  return apps[0] ? { kind: "rename-app", app: apps[0] } : { kind: "rename-folder", folder: folders[0] };
}

function moveTitle(items: Selection): string {
  const all = [...items.folders, ...items.files, ...items.apps];
  return all.length === 1 ? `Move "${all[0].name}" to` : `Move ${all.length} items to`;
}

/** The folder every item is in, or undefined when they are in different ones. */
function sharedPlace({ files, folders, apps }: Selection): number | null | undefined {
  const places = new Set([...files, ...apps].map((f) => f.folder_id));
  for (const f of folders) places.add(f.parent_id);
  return places.size === 1 ? [...places][0] : undefined;
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  sortKey: FileSortKey;
  sort: FileSort;
  onSort: (key: FileSortKey) => void;
}): JSX.Element {
  const active = sort.key === sortKey;
  return (
    <th className={`files-${sortKey}`} aria-sort={active ? (sort.desc ? "descending" : "ascending") : undefined}>
      <button type="button" onClick={() => onSort(sortKey)}>
        {label}
        <span aria-hidden="true">{active ? (sort.desc ? " ↓" : " ↑") : ""}</span>
      </button>
    </th>
  );
}

interface RowProps {
  canEdit: boolean;
  picked: boolean;
  onPick: () => void;
}

function FolderTableRow({ folder, canEdit, picked, onPick }: RowProps & { folder: FolderRow }): JSX.Element {
  return (
    <tr className={picked ? "picked" : undefined}>
      {canEdit && (
        <td className="files-tick">
          {!folder.locked && <input type="checkbox" aria-label={`Select folder ${folder.name}`} checked={picked} onChange={onPick} />}
        </td>
      )}
      <td className="files-name">
        <button type="button" onClick={() => openFolder(folder.id)}>
          <span className="files-thumb"><FileIcon name={folder.locked ? "locked-folder" : "folder"} size={22} /></span>
          <span className="files-label">{folder.name}</span>
        </button>
      </td>
      <td className="files-size">{folder.count > 0 ? formatBytes(folder.bytes) : "–"}</td>
      <td className="files-added">{folder.count > 0 ? `${folder.count.toLocaleString()} item${folder.count === 1 ? "" : "s"}` : "empty"}</td>
      <td className="files-uses">
        {folder.knowledge_id !== null && (
          <PageLink knowledgeId={folder.knowledge_id}>&amp;{folder.knowledge_id}</PageLink>
        )}
      </td>
    </tr>
  );
}

function AppTableRow({ app, canEdit, picked, onPick }: RowProps & { app: AppRow }): JSX.Element {
  const { documents, tasks, elsewhere } = app.used_by;
  const uses = [
    ...documents.map((id) => <PageLink key={`d${id}`} knowledgeId={id}>&amp;{id}</PageLink>),
    ...tasks.map((id) => <TaskLink key={`t${id}`} projectId={app.project_id} taskId={id}>T{id}</TaskLink>),
  ];
  const hidden = Math.max(0, uses.length - ROW_USES) + elsewhere;
  return (
    <tr className={picked ? "picked" : undefined}>
      {canEdit && (
        <td className="files-tick">
          <input type="checkbox" aria-label={`Select app ${app.name}`} checked={picked} onChange={onPick} />
        </td>
      )}
      <td className="files-name">
        <button type="button" onClick={() => openFile(app.id, "app")}>
          <span className="files-thumb"><FileIcon name="app" size={22} /></span>
          <span className="files-label">
            {app.name}
            {(app.where || app.description) && <small>{app.where || app.description}</small>}
          </span>
        </button>
      </td>
      <td className="files-size">{formatBytes(app.size_bytes)}</td>
      <td
        className="files-added"
        title={`${new Date(app.created_at).toLocaleString()}. Version ${app.version}, ${new Date(app.updated_at).toLocaleString()}`}
      >
        {new Date(app.created_at).toLocaleDateString("sv-SE")}
      </td>
      <td className="files-uses">
        {isUnusedApp(app) ? <span className="file-unused">Unused</span> : uses.slice(0, ROW_USES)}
        {hidden > 0 && <span className="files-more">+{hidden}</span>}
      </td>
    </tr>
  );
}

function FileTableRow({
  file,
  projectId,
  canEdit,
  picked,
  onPick,
}: RowProps & { file: FileRow; projectId: number }): JSX.Element {
  const { documents, tasks, apps } = file.used_by;
  const uses = [
    ...documents.map((id) => <PageLink key={`d${id}`} knowledgeId={id}>&amp;{id}</PageLink>),
    ...tasks.map((id) => <TaskLink key={`t${id}`} projectId={projectId} taskId={id}>T{id}</TaskLink>),
    ...apps.map((id) => <AppLink key={`a${id}`} projectId={projectId} appId={id}>app {id}</AppLink>),
  ];
  return (
    <tr className={picked ? "picked" : undefined}>
      {canEdit && (
        <td className="files-tick">
          <input type="checkbox" aria-label={`Select ${file.name}`} checked={picked} onChange={onPick} />
        </td>
      )}
      <td className="files-name">
        <button type="button" onClick={() => openFile(file.id)}>
          <span className="files-thumb">
            {file.kind === "image" ? (
              <img src={`${file.src}?thumb=1`} alt="" loading="lazy" decoding="async" />
            ) : (
              <FileIcon name={file.type} size={22} />
            )}
          </span>
          <span className="files-label">
            {file.name}
            {file.where && <small>{file.where}</small>}
          </span>
        </button>
      </td>
      <td className="files-size">{formatBytes(file.size_bytes)}</td>
      <td className="files-added" title={new Date(file.created_at).toLocaleString()}>
        {/* The Swedish form is the ISO date, in local time. */}
        {new Date(file.created_at).toLocaleDateString("sv-SE")}
      </td>
      <td className="files-uses">
        {isUnusedFile(file) ? <span className="file-unused">Unused</span> : uses.slice(0, ROW_USES)}
        {uses.length > ROW_USES && <span className="files-more">+{uses.length - ROW_USES}</span>}
      </td>
    </tr>
  );
}

/** Uploads under way. A batch with an error or an "already here" stays until it is
 *  dismissed, since that has to be read. */
function UploadList({ uploads, onClose }: { uploads: Upload[]; onClose: () => void }): JSX.Element {
  const sending = uploads.filter((u) => u.state === "sending").length;
  const failed = uploads.filter((u) => u.state === "failed").length;
  const done = uploads.length - sending - failed;
  return (
    <section className="files-uploads" aria-label="Uploads">
      <header>
        <span role="status">
          {sending > 0
            ? `Uploading ${uploads.length - sending + 1} of ${uploads.length}`
            : `${countLabel(done)} uploaded${failed > 0 ? `, ${failed} failed` : ""}`}
        </span>
        {sending === 0 && (
          <button type="button" className="file-viewer-close" aria-label="Dismiss" onClick={onClose}>×</button>
        )}
      </header>
      <ul>
        {uploads
          .filter((u) => u.state !== "done" || u.note !== null)
          .map((u) => (
            <li key={u.id} className={u.state === "failed" ? "failed" : undefined}>
              <span className="files-upload-name">{u.name}</span>
              {u.note ? <small>{u.note}</small> : <progress max={1} value={u.progress} aria-label={`Uploading ${u.name}`} />}
            </li>
          ))}
      </ul>
    </section>
  );
}
