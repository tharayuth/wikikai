import { useCallback, useEffect, useState } from "react";
import { CalendarView } from "./CalendarView";
import { GanttView } from "./GanttView";
import { ModuleBar } from "./ModuleBar";
import { NotesView } from "./NotesView";
import { ProjectViewIcon } from "./ProjectViewIcon";
import { TaskBoard } from "./TaskBoard";
import { TaskFilters } from "./TaskFilters";
import { TaskListView } from "./TaskListView";
import { TaskModal } from "./TaskModal";
import { useListProjectModulesQuery, useListProjectTasksQuery } from "../store/api";
import {
  buildModuleSearch,
  buildNoteSearch,
  buildProjectViewSearch,
  buildTaskSearch,
  currentQueryString,
  navigateTo,
  type CalendarLocation,
  type ProjectViewKind,
} from "../hooks/useHash";
import { PROJECT_VIEWS } from "../lib/projectViews";
import { NO_FILTER, selectedModuleId, type TaskFilter } from "../lib/taskBoard";

/** On `/notes`, the tab it came for leads, then what the person asked to reach from there. */
const NOTES_APP_TAB_ORDER: ProjectViewKind[] = ["notes", "calendar", "list", "board", "gantt"];
const NOTES_APP_TABS = [...PROJECT_VIEWS].sort(
  (a, b) => NOTES_APP_TAB_ORDER.indexOf(a.view) - NOTES_APP_TAB_ORDER.indexOf(b.view),
);

/**
 * Everything behind a project's icons in the sidebar: one tab bar over the Calendar,
 * Board, Tasks, Gantt and Notes. Rendered in place of the viewer for `/?calendar=<id>`,
 * and as the whole page on `/notes` (`notesApp`), where the tab bar sits under the
 * content on a phone and so cannot hold the task filters.
 */
export function ProjectView({
  location,
  notesApp = false,
}: {
  location: CalendarLocation;
  notesApp?: boolean;
}): JSX.Element {
  const { projectId, month, view, taskId, moduleId, noteId } = location;
  const [filter, setFilter] = useState<TaskFilter>(NO_FILTER);
  const modulesQuery = useListProjectModulesQuery(projectId);
  const tasksQuery = useListProjectTasksQuery({ projectId });
  const modules = modulesQuery.data?.modules ?? [];
  const openTaskModuleId = tasksQuery.data?.tasks.find((t) => t.id === taskId)?.module_id ?? null;
  const selectedId = selectedModuleId(modules, moduleId, view, openTaskModuleId);
  const selectedModule = modules.find((m) => m.id === selectedId) ?? null;

  useEffect(() => setFilter(NO_FILTER), [projectId]);

  const openTask = useCallback((id: number) => {
    navigateTo({ kid: null }, { search: buildTaskSearch(currentQueryString(), id) });
  }, []);

  // A task link names no module, so the Board opened on the task's. Write that
  // module into the URL on closing, or the Board would jump to the first one.
  const closeTask = useCallback(() => {
    const closed = buildTaskSearch(currentQueryString(), null);
    const search = view === "board" && moduleId === null ? buildModuleSearch(closed, selectedId) : closed;
    navigateTo({ kid: null }, { search });
  }, [view, moduleId, selectedId]);

  const openNote = useCallback((id: number | null) => {
    navigateTo({ kid: null }, { search: buildNoteSearch(currentQueryString(), id) });
  }, []);

  const selectModule = useCallback((id: number | null) => {
    navigateTo({ kid: null }, { search: buildModuleSearch(currentQueryString(), id) });
  }, []);

  const filters = (view === "board" || view === "list" || view === "gantt") && (
    <TaskFilters projectId={projectId} filter={filter} onChange={setFilter} />
  );

  return (
    <section className={`viewer project-view${view === "board" ? " project-view-board" : ""}`}>
      <div className="project-tabs" role="tablist" aria-label="Project views">
        {(notesApp ? NOTES_APP_TABS : PROJECT_VIEWS).map((tab) => (
          <button
            key={tab.view}
            type="button"
            role="tab"
            aria-selected={view === tab.view}
            className={view === tab.view ? "active" : undefined}
            onClick={() =>
              navigateTo({ kid: null }, { search: buildProjectViewSearch(currentQueryString(), tab.view) })
            }
          >
            <ProjectViewIcon view={tab.view} size={15} />
            {tab.label}
          </button>
        ))}
        {!notesApp && filters}
      </div>
      {notesApp && filters && <div className="project-filters">{filters}</div>}
      {modules.length > 0 && view !== "notes" && (
        <ModuleBar
          projectId={projectId}
          modules={modules}
          tasks={tasksQuery.data?.tasks ?? []}
          canEdit={modulesQuery.data?.can_edit ?? false}
          selectedId={selectedId}
          allowAll={view !== "board"}
          onSelect={selectModule}
        />
      )}
      {view === "calendar" && (
        <CalendarView projectId={projectId} month={month} moduleId={selectedId} onOpenTask={openTask} />
      )}
      {view === "board" && (
        <TaskBoard
          projectId={projectId}
          module={selectedModule}
          modulesFailed={modulesQuery.isError}
          filter={filter}
          onOpenTask={openTask}
        />
      )}
      {view === "list" && (
        <TaskListView projectId={projectId} moduleId={selectedId} filter={filter} onOpenTask={openTask} />
      )}
      {view === "gantt" && (
        <GanttView projectId={projectId} moduleId={selectedId} filter={filter} onOpenTask={openTask} />
      )}
      {view === "notes" && <NotesView projectId={projectId} noteId={noteId} onOpenNote={openNote} />}
      {taskId != null && <TaskModal key={taskId} projectId={projectId} taskId={taskId} onClose={closeTask} />}
    </section>
  );
}
