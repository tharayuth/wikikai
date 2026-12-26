import type { ProjectViewKind } from "../hooks/useHash";

/** A project's tabs in order, on the tab bar and as icons in the sidebar. The Tasks
 *  tab keeps `view=list` in its URL, so links to it still open. */
export const PROJECT_VIEWS: readonly { view: ProjectViewKind; label: string }[] = [
  { view: "calendar", label: "Calendar" },
  { view: "board", label: "Board" },
  { view: "list", label: "Tasks" },
  { view: "gantt", label: "Gantt" },
  { view: "notes", label: "Notes" },
  { view: "files", label: "Files" },
];

/** What a row of `GET /api/projects` counts, leaving out archived items. */
export interface ProjectViewCounts {
  open_tasks: number;
  done_tasks: number;
  milestone_count: number;
  note_count: number;
  file_count: number;
}

/** Whether a tab would open with anything on it. The calendar has no answer here:
 *  its icon shows how urgent the tasks are instead, see `calendarIconState`. */
export function projectViewHasItems(
  view: Exclude<ProjectViewKind, "calendar">,
  project: ProjectViewCounts,
): boolean {
  if (view === "notes") return project.note_count > 0;
  if (view === "files") return project.file_count > 0;
  const hasTasks = project.open_tasks + project.done_tasks > 0;
  return hasTasks || (view === "gantt" && project.milestone_count > 0);
}
