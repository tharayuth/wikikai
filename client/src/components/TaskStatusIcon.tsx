import type { BoardStatus } from "../lib/taskBoard";

/** Shared workflow markers for the board and task list. */
export function TaskStatusIcon({ status }: { status: BoardStatus }): JSX.Element {
  return (
    <svg
      className="task-status-icon"
      width="16" height="16" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >
      {status === "todo" && <circle cx="12" cy="12" r="8" strokeDasharray="3 4" />}
      {status === "doing" && <><circle cx="12" cy="12" r="8" opacity=".3" /><path d="M12 4a8 8 0 0 1 0 16" strokeWidth="3" /></>}
      {status === "review" && <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>}
      {status === "done" && <><circle cx="12" cy="12" r="8" /><path d="m8 12 3 3 5-6" /></>}
    </svg>
  );
}
