import { useCallback, useEffect, useState } from "react";
import { BoardInstructions } from "./BoardInstructions";
import { CalendarView } from "./CalendarView";
import { FilesView } from "./FilesView";
import { GanttView } from "./GanttView";
import { ModuleBar } from "./ModuleBar";
import { NotesView } from "./NotesView";
import { TaskBoard } from "./TaskBoard";
import { TaskFilters } from "./TaskFilters";
import { TaskListView } from "./TaskListView";
import { TaskModal } from "./TaskModal";
import { useListProjectModulesQuery, useListProjectTasksQuery } from "../store/api";
import {
  buildModuleSearch,
  buildNoteSearch,
  buildTaskSearch,
  currentQueryString,
  navigateTo,
  type CalendarLocation,
} from "../hooks/useHash";
import { NO_FILTER, selectedModuleId, type TaskFilter } from "../lib/taskBoard";

/** The active project panel. Navigation is rendered by the surrounding header. */
export function ProjectView({ location }: { location: CalendarLocation }): JSX.Element {
  const { projectId, month, view, taskId, moduleId, noteId, folderId, fileId, appId } = location;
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
      {view !== "notes" && view !== "files" && (modules.length > 0 || filters) && (
        <div className="project-toolbar">
          {modules.length > 0 && (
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
          {filters}
        </div>
      )}
      {(view === "board" || view === "list") && modules.length > 0 && (
        <BoardInstructions
          key={projectId}
          projectId={projectId}
          modules={modules}
          selectedId={selectedId}
          canEdit={modulesQuery.data?.can_edit ?? false}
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
      {view === "files" && <FilesView key={projectId} projectId={projectId} folderId={folderId} fileId={fileId} appId={appId} />}
      {taskId != null && <TaskModal key={taskId} projectId={projectId} taskId={taskId} onClose={closeTask} />}
    </section>
  );
}
