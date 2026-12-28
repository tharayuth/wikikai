import { PAGE_SANDBOX } from "../../../src/lib/fileView.js";
import { formatBytes } from "../../../src/lib/formatBytes.js";
import { appSnippet, isUnusedApp } from "../lib/projectFiles";
import { apiErrorMessage } from "../lib/taskBoard";
import { useAppDispatch } from "../store";
import { useGetProjectAppQuery, useUpdateProjectAppMutation, type ProjectAppInfo } from "../store/api";
import { showToast } from "../store/uiSlice";
import { PreviewDialog, UsedInList, isGone, useCopy } from "./FileDialog";

interface Props {
  appId: number;
  onClose: () => void;
  onRename: (app: ProjectAppInfo) => void;
  onMove: (app: ProjectAppInfo) => void;
  onDelete: (app: ProjectAppInfo) => void;
}

/** One app, running, beside what is known about it and its versions. */
export function AppDialog({ appId, onClose, onRename, onMove, onDelete }: Props): JSX.Element {
  const { data, error } = useGetProjectAppQuery(appId);
  const gone = isGone(error);
  const app = gone ? undefined : data?.app;

  return (
    <PreviewDialog title={app?.name ?? "App"} onClose={onClose}>
      {data && app ? (
        <div className="file-dialog-body">
          <div className="file-viewer-body">
            {/* Never allow-same-origin: an app must not act as the person who opens it. */}
            <iframe className="file-viewer-frame" src={app.view_url} title={app.name} sandbox={PAGE_SANDBOX} allow="fullscreen; clipboard-write" />
          </div>
          <AppDetails
            app={app}
            canEdit={data.can_edit}
            onRename={() => onRename(app)}
            onMove={() => onMove(app)}
            onDelete={() => onDelete(app)}
          />
        </div>
      ) : (
        <p className="task-loading">
          {!error ? "Loading…" : gone ? "This app is no longer in the project." : "Could not load the app."}
        </p>
      )}
    </PreviewDialog>
  );
}

function AppDetails({
  app,
  canEdit,
  onRename,
  onMove,
  onDelete,
}: {
  app: ProjectAppInfo;
  canEdit: boolean;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}): JSX.Element {
  const dispatch = useAppDispatch();
  const copy = useCopy();
  const [update, { isLoading: restoring }] = useUpdateProjectAppMutation();
  const used = !isUnusedApp(app);
  // What shows it in other projects does not hold it here.
  const held = app.used_by.documents.length + app.used_by.tasks.length > 0;

  const restore = async (version: number): Promise<void> => {
    if (!window.confirm(`Go back to version ${version}? It becomes a new version, so nothing is lost.`)) return;
    try {
      const saved = await update({ id: app.id, projectId: app.project_id, patch: { restore: version } }).unwrap();
      dispatch(showToast({ message: `Restored as version ${saved.version}`, kind: "success" }));
    } catch (e) {
      dispatch(showToast({ message: apiErrorMessage(e, "Could not restore it"), kind: "error" }));
    }
  };

  return (
    <div className="file-details">
      <div className="file-details-actions">
        <a className="file-btn primary" href={app.url} target="_blank" rel="noopener">Open in a tab</a>
        <button type="button" className="file-btn" onClick={() => void copy(window.location.origin + app.url, "Link copied")}>
          Copy link
        </button>
        <button type="button" className="file-btn" onClick={() => void copy(appSnippet(app), "Copied. Paste it into a page.")}>
          Copy for a document
        </button>
      </div>
      <dl>
        {app.description && (
          <>
            <dt>About</dt>
            <dd>{app.description}</dd>
          </>
        )}
        <dt>Folder</dt>
        <dd>{app.folder || "Top level"}</dd>
        <dt>Files</dt>
        <dd>
          <details>
            <summary>
              {app.file_count} · {formatBytes(app.size_bytes)}
            </summary>
            <ul className="app-files">
              {app.files.map((f) => (
                <li key={f.path}>
                  {f.path} <small>{formatBytes(f.size_bytes)}</small>
                </li>
              ))}
            </ul>
          </details>
        </dd>
        <dt>Added</dt>
        <dd>
          {new Date(app.created_at).toLocaleString()}
          {app.added_by && ` by ${app.added_by}`}
        </dd>
        <dt>Used in</dt>
        <dd>{used ? <UsedInList projectId={app.project_id} used={app.used_in} /> : <span className="file-unused">Unused</span>}</dd>
        <dt>Versions</dt>
        <dd>
          <ul className="app-versions">
            {app.versions.map((v) => (
              <li key={v.version}>
                <span>
                  <a href={`${app.url}?version=${v.version}`} target="_blank" rel="noopener">v{v.version}</a>{" "}
                  {v.note} <small>{[v.by, new Date(v.created_at).toLocaleString()].filter(Boolean).join(", ")}</small>
                </span>
                {v.version === app.version ? (
                  <small>current</small>
                ) : (
                  canEdit && (
                    <button type="button" disabled={restoring} aria-label={`Restore version ${v.version}`} onClick={() => void restore(v.version)}>
                      Restore
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </dd>
      </dl>
      {canEdit && (
        <div className="file-details-actions">
          <button type="button" className="file-btn" onClick={onRename}>Rename</button>
          <button type="button" className="file-btn" onClick={onMove}>Move</button>
          <button
            type="button"
            className="file-btn danger"
            disabled={held}
            title={held ? "In use, so it cannot be deleted" : undefined}
            onClick={onDelete}
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
}
