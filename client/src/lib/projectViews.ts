import type { ProjectViewKind } from "../hooks/useHash";
import type { CalendarIconState } from "./calendarGrid";

/** A project's tabs in order, on the tab bar and under its name in the sidebar. The
 *  Tasks tab keeps `view=list` in its URL, so links to it still open. */
export const PROJECT_VIEWS: readonly { view: ProjectViewKind; label: string }[] = [
  { view: "calendar", label: "Calendar" },
  { view: "board", label: "Board" },
  { view: "list", label: "Tasks" },
  { view: "gantt", label: "Gantt" },
  { view: "notes", label: "Notes" },
];

/** What a row of `GET /api/projects` counts, leaving out archived items. */
export interface ProjectViewCounts {
  open_tasks: number;
  done_tasks: number;
  milestone_count: number;
  note_count: number;
}

/** Whether a tab would open with anything on it. The calendar has no answer here:
 *  its icon shows how urgent the tasks are instead, see `calendarIconState`. */
export function projectViewHasItems(
  view: Exclude<ProjectViewKind, "calendar">,
  project: ProjectViewCounts,
): boolean {
  if (view === "notes") return project.note_count > 0;
  const hasTasks = project.open_tasks + project.done_tasks > 0;
  return hasTasks || (view === "gantt" && project.milestone_count > 0);
}

/** Whether the calendar icon shows at the end of a project's name. A collapsed
 *  project has no other icon. An expanded one has them all under its name, so only
 *  overdue tasks, which should never be out of sight, keep it here as well. */
export function calendarBesideName(expanded: boolean, state: CalendarIconState | null): boolean {
  return !expanded || state === "overdue";
}
