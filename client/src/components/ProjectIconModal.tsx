import { useDeferredValue, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useBackdropClose } from "../hooks/useBackdropClose";
import { useAppDispatch } from "../store";
import { useSearchProjectIconsQuery, useSetProjectIconMutation } from "../store/api";
import { showToast } from "../store/uiSlice";
import { ProjectIcon } from "./ProjectIcon";

interface Props {
  project: string;
  /** Name of the icon in use, or null. */
  current: string | null;
  onClose: () => void;
}

/** Choose the icon beside a project's name. Agents do the same with `edit_project`. */
export function ProjectIconModal({ project, current, onClose }: Props): JSX.Element {
  const dispatch = useAppDispatch();
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim());
  const { data, isError } = useSearchProjectIconsQuery(search);
  const [setProjectIcon, { isLoading: saving }] = useSetProjectIconMutation();
  const backdrop = useBackdropClose(onClose);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const choose = async (icon: string | null) => {
    try {
      await setProjectIcon({ project, icon }).unwrap();
      onClose();
    } catch (err) {
      const e = err as { data?: { error?: string }; status?: number | string };
      dispatch(
        showToast({ message: `Could not change the icon: ${e.data?.error ?? e.status ?? "error"}`, kind: "error" }),
      );
    }
  };

  return createPortal(
    <div className="modal-backdrop show" {...backdrop}>
      <div
        className="modal project-filter-modal project-icon-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-icon-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <h3 id="project-icon-modal-title" className="tag-filter-modal-title">
            Icon for {project}
          </h3>
          <div className="tag-filter-modal-actions">
            <button
              type="button"
              className="pf-action"
              onClick={() => void choose(null)}
              disabled={current === null || saving}
            >
              Remove icon
            </button>
            <button type="button" className="pf-close" onClick={onClose} title="Close (Esc)" aria-label="Close icon picker">
              ×
            </button>
          </div>
        </div>
        <div className="tag-filter-search-row">
          <input
            type="search"
            className="pf-add-input"
            placeholder="Search icons in English, e.g. cart, server, book"
            aria-label="Search icons"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoFocus
          />
        </div>
        <div className="project-icon-grid">
          {data?.icons.map((icon) => (
            <button
              key={icon.name}
              type="button"
              className={`project-icon-choice${icon.name === current ? " active" : ""}`}
              title={icon.name}
              aria-label={icon.name}
              aria-pressed={icon.name === current}
              disabled={saving}
              onClick={() => void choose(icon.name)}
            >
              <ProjectIcon svg={icon.svg} size={20} />
            </button>
          ))}
          {isError && <p className="tag-filter-empty">Could not load the icons.</p>}
          {data?.icons.length === 0 && <p className="tag-filter-empty">No icon is named “{search}”.</p>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
