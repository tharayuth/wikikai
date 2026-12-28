import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBackdropClose } from "../hooks/useBackdropClose";
import type { FileFolder } from "../store/api";
import { moveTargets } from "../lib/projectFiles";
import { FileIcon } from "./FileIcon";

/** A small dialog over the Files tab. Escape closes it and not what is below. */
function FileFormDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}): JSX.Element {
  const backdrop = useBackdropClose(onClose);
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      latest.current();
    };
    // Capture, to come before the file dialog's own listener.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <div className="modal-backdrop show" {...backdrop}>
      <div className="modal file-form" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">{title}</div>
        {children}
      </div>
    </div>
  );
}

/** Ask for a name. `selectTo` is how much of it starts selected, so typing over a
 *  file's name leaves its extension alone. */
export function NameDialog({
  title,
  initial = "",
  selectTo,
  action,
  onSubmit,
  onClose,
}: {
  title: string;
  initial?: string;
  selectTo?: number;
  action: string;
  /** Resolves to an error to show, or null when done. */
  onSubmit: (name: string) => Promise<string | null>;
  onClose: () => void;
}): JSX.Element {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.setSelectionRange(0, selectTo ?? initial.length);
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (): Promise<void> => {
    setBusy(true);
    const failed = await onSubmit(name.trim());
    if (failed === null) {
      onClose();
      return;
    }
    setError(failed);
    setBusy(false);
  };

  return (
    <FileFormDialog title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="file-form-body">
          <input
            ref={input}
            type="text"
            value={name}
            maxLength={200}
            aria-label="Name"
            aria-invalid={error !== null}
            onChange={(e) => setName(e.target.value)}
          />
          {error && <p className="file-form-error" role="alert">{error}</p>}
        </div>
        <div className="modal-footer">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !name.trim() || name.trim() === initial}>
            {action}
          </button>
        </div>
      </form>
    </FileFormDialog>
  );
}

/** Pick where a selection goes. */
export function FolderPicker({
  title,
  folders,
  movingFolders,
  movingApps,
  currentId,
  onPick,
  onClose,
}: {
  title: string;
  folders: FileFolder[];
  movingFolders: number[];
  movingApps: boolean;
  /** Where the selection is now, or undefined when it is spread over folders. */
  currentId: number | null | undefined;
  onPick: (folderId: number | null) => void;
  onClose: () => void;
}): JSX.Element {
  return (
    <FileFormDialog title={title} onClose={onClose}>
      <ul className="folder-picker">
        {moveTargets(folders, movingFolders, movingApps).map((target) => {
          const here = target.id === currentId;
          return (
            <li key={target.id ?? 0}>
              <button
                type="button"
                disabled={target.disabled || here}
                style={{ paddingLeft: 12 + target.depth * 18 }}
                onClick={() => onPick(target.id)}
              >
                <FileIcon name="folder" size={16} />
                <span>{target.name}</span>
                {here && <small>here now</small>}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="modal-footer">
        <button type="button" onClick={onClose}>Cancel</button>
      </div>
    </FileFormDialog>
  );
}
