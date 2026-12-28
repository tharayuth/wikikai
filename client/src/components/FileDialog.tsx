import { useEffect, useRef } from "react";
import { useAppDispatch } from "../store";
import { showToast } from "../store/uiSlice";
import { useGetProjectFileQuery, type ProjectFileInfo } from "../store/api";
import { useBackdropClose } from "../hooks/useBackdropClose";
import { buildTaskLink, buildUrl, currentQueryString, navigateTo, withoutCalendar } from "../hooks/useHash";
import { copyText } from "../lib/clipboard";
import { showFilePreview } from "../lib/fileViewer";
import { documentSnippet } from "../lib/projectFiles";
import { fileViewHref, isHtmlFile } from "../../../src/lib/fileView.js";
import { formatBytes } from "../../../src/lib/formatBytes.js";

const TYPE_LABELS: Record<ProjectFileInfo["type"], string> = { image: "Image", video: "Video", pdf: "PDF", other: "File" };

interface Props {
  fileId: number;
  onClose: () => void;
  onRename: (file: ProjectFileInfo) => void;
  onMove: (file: ProjectFileInfo) => void;
  onDelete: (file: ProjectFileInfo) => void;
}

/** One file: what it looks like, and everything known about it. */
export function FileDialog({ fileId, onClose, onRename, onMove, onDelete }: Props): JSX.Element {
  const { data, error } = useGetProjectFileQuery(fileId);
  const backdrop = useBackdropClose(onClose);
  const close = useRef<HTMLButtonElement>(null);
  const gone = (error as { status?: number } | undefined)?.status === 404;
  // The last good copy outlives a failed refetch, so a deleted file needs asking for.
  const file = gone ? undefined : data?.file;

  useEffect(() => close.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop show" {...backdrop}>
      <div className="modal file-dialog" role="dialog" aria-modal="true" aria-label={file?.name ?? "File"}>
        <div className="file-viewer-head">
          <span className="file-viewer-name">{file?.name ?? "File"}</span>
          <button ref={close} type="button" className="file-viewer-close" aria-label="Close" onClick={onClose}>×</button>
        </div>
        {data && file ? (
          <div className="file-dialog-body">
            <FilePreview src={file.src} name={file.name} />
            <FileDetails
              file={file}
              canEdit={data.can_edit}
              onRename={() => onRename(file)}
              onMove={() => onMove(file)}
              onDelete={() => onDelete(file)}
            />
          </div>
        ) : (
          <p className="task-loading">
            {!error ? "Loading…" : gone ? "This file is no longer in the project." : "Could not load the file."}
          </p>
        )}
      </div>
    </div>
  );
}

/** Drawn outside React by the viewer that file cards in documents use as well.
 *  Keyed on the content only, so a rename does not restart a playing video. */
function FilePreview({ src, name }: { src: string; name: string }): JSX.Element {
  const body = useRef<HTMLDivElement>(null);
  const label = useRef(name);
  label.current = name;
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const stop = showFilePreview(el, { src, name: label.current });
    return () => {
      stop();
      el.replaceChildren();
    };
  }, [src]);
  return <div ref={body} className="file-viewer-body" />;
}

function FileDetails({
  file,
  canEdit,
  onRename,
  onMove,
  onDelete,
}: {
  file: ProjectFileInfo;
  canEdit: boolean;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}): JSX.Element {
  const dispatch = useAppDispatch();
  const copy = async (text: string, done: string): Promise<void> => {
    const ok = await copyText(text);
    dispatch(showToast(ok ? { message: done, kind: "success" } : { message: "Could not copy", kind: "error" }));
  };
  const { pages, tasks } = file.used_in;
  const used = pages.length + tasks.length > 0;
  const folder = file.path.slice(0, -file.name.length - 1);

  return (
    <div className="file-details">
      <div className="file-details-actions">
        <a className="file-btn primary" href={`/api/files/${file.id}/download`}>Download</a>
        <a className="file-btn" href={fileViewHref(file.src)} target="_blank" rel="noopener">Open in a tab</a>
        {isHtmlFile(file.src) && (
          <a className="file-btn" href={`${file.src}?view=1`} target="_blank" rel="noopener">View source</a>
        )}
        <button type="button" className="file-btn" onClick={() => void copy(window.location.origin + file.src, "Link copied")}>
          Copy link
        </button>
        <button type="button" className="file-btn" onClick={() => void copy(documentSnippet(file), "Copied. Paste it into a page.")}>
          Copy for a document
        </button>
      </div>
      <dl>
        <dt>Folder</dt>
        <dd>{folder || "Top level"}</dd>
        <dt>Type</dt>
        <dd>
          {TYPE_LABELS[file.type]} <small>{file.mime}</small>
        </dd>
        <dt>Size</dt>
        <dd>
          {formatBytes(file.size_bytes)}
          {file.width !== null && file.height !== null && ` · ${file.width} × ${file.height} px`}
        </dd>
        <dt>Added</dt>
        <dd>
          {new Date(file.created_at).toLocaleString()}
          {file.added_by && ` by ${file.added_by}`}
        </dd>
        <dt>Used in</dt>
        <dd>
          {!used && <span className="file-unused">Unused</span>}
          {used && (
            <ul>
              {pages.map((p) => (
                <li key={`p${p.page_id}`}>
                  <PageLink knowledgeId={p.knowledge_id} pageId={p.page_id}>
                    &amp;{p.knowledge_id} {p.knowledge_title} › {p.page_title}
                  </PageLink>
                  {p.archived && <small> archived</small>}
                </li>
              ))}
              {tasks.map((t) => (
                <li key={`t${t.id}`}>
                  <TaskLink projectId={file.project_id} taskId={t.id}>
                    T{t.id} {t.title}
                  </TaskLink>
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Stored at</dt>
        <dd className="file-stored-at">{file.storage_path}</dd>
      </dl>
      {canEdit && (
        <div className="file-details-actions">
          <button type="button" className="file-btn" onClick={onRename}>Rename</button>
          <button type="button" className="file-btn" onClick={onMove}>Move</button>
          <button
            type="button"
            className="file-btn danger"
            disabled={used}
            title={used ? "In use, so it cannot be deleted" : undefined}
            onClick={onDelete}
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

/** A real link, so it opens in a new tab too, that moves within the portal on a plain click. */
function InnerLink({ href, go, children }: { href: string; go: () => void; children: React.ReactNode }): JSX.Element {
  return (
    <a
      href={href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        go();
      }}
    >
      {children}
    </a>
  );
}

export function PageLink({
  knowledgeId,
  pageId,
  children,
}: {
  knowledgeId: number;
  pageId?: number;
  children: React.ReactNode;
}): JSX.Element {
  const href = buildUrl({ kid: knowledgeId, pid: pageId, query: withoutCalendar(currentQueryString()) });
  return (
    <InnerLink href={href} go={() => navigateTo({ kid: knowledgeId, pid: pageId ?? null })}>
      {children}
    </InnerLink>
  );
}

export function TaskLink({
  projectId,
  taskId,
  children,
}: {
  projectId: number;
  taskId: number;
  children: React.ReactNode;
}): JSX.Element {
  const search = buildTaskLink(currentQueryString(), projectId, taskId);
  return (
    <InnerLink href={`/${search}`} go={() => navigateTo({ kid: null }, { search })}>
      {children}
    </InnerLink>
  );
}
