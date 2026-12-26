import { useEffect, useMemo, useState } from "react";
import { ProjectViewTabs } from "./ProjectViewTabs";
import { ProjectView } from "./ProjectView";
import { NoteIcon } from "./NoteEditor";
import { useBackdropClose } from "../hooks/useBackdropClose";
import { useListProjectsQuery } from "../store/api";
import {
  buildCalendarSearch,
  buildProjectViewSearch,
  navigateTo,
  type CalendarLocation,
  type ProjectViewKind,
} from "../hooks/useHash";
import { CALENDAR_STATE_HINTS, calendarIconState, todayLocal, type CalendarIconSummary } from "../lib/calendarGrid";
import {
  defaultNotesProject,
  pickerProjects,
  pushRecentProject,
  readRecentProjects,
  writeRecentProjects,
} from "../lib/notesApp";

/** Below this many projects, finding one by eye is quicker than typing. */
const PICKER_SEARCH_FROM = 8;

interface PickableProject extends CalendarIconSummary {
  id: number;
  name: string;
  note_count: number;
}

function projectSearch(projectId: number, view: ProjectViewKind): string {
  return buildProjectViewSearch(buildCalendarSearch("", projectId, null), view);
}

/** Saving `/notes` to a phone's home screen makes it an app that opens there. Only
 *  this page says so: saved from a document, the icon should open that document. */
function useHomeScreenTags(): void {
  useEffect(() => {
    const manifest = document.createElement("link");
    manifest.rel = "manifest";
    manifest.href = "/notes.webmanifest";
    const metas = [
      ["apple-mobile-web-app-capable", "yes"],
      ["mobile-web-app-capable", "yes"],
      ["apple-mobile-web-app-title", "WikiKai Notes"],
    ].map(([name, content]) => {
      const meta = document.createElement("meta");
      meta.name = name;
      meta.content = content;
      return meta;
    });
    const tags = [manifest, ...metas];
    document.head.append(...tags);
    return () => tags.forEach((tag) => tag.remove());
  }, []);
}

/**
 * The `/notes` address: a project's notes with nothing else around them, for a
 * phone. Its calendar and tasks stay one tap away, and so does any other project.
 */
export function NotesApp({ location }: { location: CalendarLocation | null }): JSX.Element {
  const { data, isError } = useListProjectsQuery();
  const [recent, setRecent] = useState<number[]>(readRecentProjects);
  const [picking, setPicking] = useState(false);
  useHomeScreenTags();

  const projects = useMemo<PickableProject[]>(
    () => (data?.projects ?? []).flatMap((p) => (p.id === null ? [] : [{ ...p, id: p.id }])),
    [data],
  );
  const projectId = location?.projectId ?? null;
  const current = projects.find((p) => p.id === projectId) ?? null;
  const currentId = current?.id ?? null;
  const landing = defaultNotesProject(
    projects.map((p) => p.id),
    recent,
  );

  useEffect(() => {
    if (data && projectId === null && landing !== null) {
      navigateTo({ kid: null }, { replace: true, search: projectSearch(landing, "notes") });
    }
  }, [data, projectId, landing]);

  useEffect(() => {
    if (currentId === null || recent[0] === currentId) return;
    const next = pushRecentProject(recent, currentId);
    writeRecentProjects(next);
    setRecent(next);
  }, [currentId, recent]);

  const choose = (id: number): void => {
    setPicking(false);
    // Changing project keeps the tab, but a note or task belongs to the old one.
    navigateTo({ kid: null }, { search: projectSearch(id, location?.view ?? "notes") });
  };

  const pickerProps = { projects, recent, currentId, onChoose: choose };

  return (
    <div className="notes-app">
      <header className="notes-app-bar">
        <a className="notes-app-home" href="/" title="Open the full WikiKai" aria-label="Open the full WikiKai">
          <img src="/assets/wikikai-mark.png?v=spark-ai-1" alt="" width="280" height="230" />
        </a>
        <button
          type="button"
          className="notes-app-project"
          aria-haspopup="dialog"
          aria-label={current ? `Project: ${current.name}. Change project` : "Choose a project"}
          onClick={() => setPicking(true)}
        >
          <span>{current?.name ?? "Choose a project"}</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
        {location && <ProjectViewTabs view={location.view} />}
      </header>

      {location ? (
        <ProjectView location={location} />
      ) : isError ? (
        <div className="viewer-empty">
          <h2>Could not load the projects</h2>
        </div>
      ) : !data || landing !== null ? (
        <p className="task-loading">Loading projects…</p>
      ) : projects.length === 0 ? (
        <div className="viewer-empty">
          <h2>No projects yet</h2>
        </div>
      ) : (
        <main className="notes-app-choose">
          <h1>Choose a project</h1>
          <ProjectPicker {...pickerProps} />
        </main>
      )}

      {picking && <ProjectSheet {...pickerProps} onClose={() => setPicking(false)} />}
    </div>
  );
}

interface PickerProps {
  projects: PickableProject[];
  recent: number[];
  currentId: number | null;
  onChoose: (id: number) => void;
}

function ProjectPicker({ projects, recent, currentId, onChoose }: PickerProps): JSX.Element {
  const [query, setQuery] = useState("");
  const shown = pickerProjects(projects, recent, query);
  const today = todayLocal();

  return (
    <>
      {projects.length >= PICKER_SEARCH_FROM && (
        <input
          type="search"
          className="project-picker-search"
          placeholder="Find a project"
          aria-label="Find a project"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <ul className="project-picker">
        {shown.map((project) => {
          const state = calendarIconState(project, today);
          return (
            <li key={project.id}>
              <button
                type="button"
                className={`project-pick${project.id === currentId ? " active" : ""}`}
                aria-current={project.id === currentId ? "true" : undefined}
                onClick={() => onChoose(project.id)}
              >
                {/* The same colours as the project's calendar icon in the sidebar. */}
                <span
                  className={`module-tab project-pick-state${state ? ` state-${state}` : ""}`}
                  title={state ? CALENDAR_STATE_HINTS[state] : undefined}
                />
                <span className="project-pick-name">{project.name}</span>
                {project.note_count > 0 && (
                  <span className="project-pick-notes" aria-label={`${project.note_count} notes`}>
                    <NoteIcon name="note" />
                    {project.note_count}
                  </span>
                )}
              </button>
            </li>
          );
        })}
        {shown.length === 0 && <li className="notes-empty">No project matches.</li>}
      </ul>
    </>
  );
}

function ProjectSheet({ onClose, ...picker }: PickerProps & { onClose: () => void }): JSX.Element {
  const backdrop = useBackdropClose(onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop show project-sheet-backdrop" {...backdrop}>
      <div className="modal project-sheet" role="dialog" aria-modal="true" aria-label="Choose a project">
        <div className="modal-header project-sheet-header">
          <span>Projects</span>
          <button type="button" className="note-tool" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <ProjectPicker {...picker} />
      </div>
    </div>
  );
}
