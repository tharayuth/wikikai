import { useEffect, useRef } from "react";
import { useAppDispatch } from "../store";
import { portalApi } from "../store/api";
import { noteToolCall, setSseStatus } from "../store/uiSlice";

/**
 * Subscribe to the server's `/api/events` SSE stream.
 *
 * Two roles:
 *   1. Forward each event to the matching RTK Query tag invalidation
 *      so every open tab sees fresh data within a roundtrip of a
 *      mutation made anywhere (web UI, AI / MCP, another session).
 *   2. Track the connection's liveness in Redux (`ui.sseStatus`) so a
 *      status dot can surface it. After a reconnect, invalidate every
 *      cached tag — EventSource auto-reconnects but doesn't replay
 *      events missed during the gap, so we cannot trust the cache.
 *
 * Browser `EventSource` handles backoff + reconnect itself; we just
 * watch `open` / `error` to drive the status field.
 */
type ServerEvent =
  | { type: "page-changed"; page_id: number; knowledge_id: number }
  | { type: "page-deleted"; page_id: number; knowledge_id: number }
  | { type: "knowledge-changed"; knowledge_id?: number }
  | { type: "activity-logged"; knowledge_id: number | null }
  | { type: "task-changed"; project_id: number; task_id: number }
  | { type: "board-changed"; project_id: number }
  | { type: "note-changed"; project_id: number; note_id: number }
  | { type: "file-changed"; project_id: number }
  | { type: "tool-called"; tool_name: string; age_ms: number };

const REFRESH_TAGS = [
  { type: "KnowledgeList", id: "LIST" },
  { type: "Page", id: "TITLES" },
  { type: "Projects", id: "LIST" },
  { type: "ActivityLog", id: "LIST" },
  "Knowledge",
  "Page",
  "PageRendered",
  "Revisions",
  "Tasks",
  "Task",
  "Modules",
  "Milestones",
  "Notes",
  "Note",
  "ProjectFiles",
  "ProjectFile",
] as const;

/** Where files are used follows page and task text. These events do not name the
 *  project, and only an open Files tab has anything to refetch. */
const FILE_USE_TAGS = ["ProjectFiles", "ProjectFile"] as const;

export function useServerEvents(): void {
  const dispatch = useAppDispatch();
  const hadOpenRef = useRef(false);
  const lostRef = useRef(false);

  useEffect(() => {
    const es = new EventSource("/api/events");

    es.onopen = () => {
      if (lostRef.current) {
        // Recovered after a drop — replay-equivalent: invalidate every
        // tag the SSE stream is supposed to keep fresh.
        dispatch(portalApi.util.invalidateTags([...REFRESH_TAGS]));
        lostRef.current = false;
      }
      hadOpenRef.current = true;
      dispatch(setSseStatus("connected"));
    };

    es.onerror = () => {
      // EventSource will keep retrying. Flip status based on whether we
      // ever connected at all.
      lostRef.current = true;
      dispatch(setSseStatus(hadOpenRef.current ? "reconnecting" : "offline"));
    };

    es.onmessage = (msg) => {
      let e: ServerEvent | null = null;
      try {
        e = JSON.parse(msg.data) as ServerEvent;
      } catch {
        return;
      }
      if (!e) return;
      switch (e.type) {
        case "page-changed": {
          dispatch(
            portalApi.util.invalidateTags([
              { type: "Page", id: e.page_id },
              { type: "PageRendered", id: e.page_id },
              { type: "Revisions", id: e.page_id },
              { type: "Knowledge", id: e.knowledge_id },
              ...FILE_USE_TAGS,
              { type: "Page", id: "TITLES" },
              { type: "ActivityLog", id: "LIST" },
            ]),
          );
          break;
        }
        case "page-deleted": {
          dispatch(
            portalApi.util.invalidateTags([
              { type: "Page", id: e.page_id },
              { type: "PageRendered", id: e.page_id },
              { type: "Revisions", id: e.page_id },
              { type: "Knowledge", id: e.knowledge_id },
              ...FILE_USE_TAGS,
              { type: "KnowledgeList", id: "LIST" },
              { type: "Page", id: "TITLES" },
              { type: "ActivityLog", id: "LIST" },
            ]),
          );
          break;
        }
        case "knowledge-changed": {
          const tags: Parameters<typeof portalApi.util.invalidateTags>[0] = [
            { type: "KnowledgeList", id: "LIST" },
            { type: "Page", id: "TITLES" },
            { type: "Projects", id: "LIST" },
            { type: "ActivityLog", id: "LIST" },
            ...FILE_USE_TAGS,
          ];
          if (e.knowledge_id != null) {
            tags.push({ type: "Knowledge", id: e.knowledge_id });
          }
          dispatch(portalApi.util.invalidateTags(tags));
          break;
        }
        case "activity-logged": {
          // Audit-log only — narrowly refresh the ActivityLogModal list.
          // Every mutation path goes through ActivityLogStore.record(),
          // so this guarantees the dialog stays current even for paths
          // that don't emit knowledge-changed (image upload, block
          // toggle, caption, resize).
          dispatch(
            portalApi.util.invalidateTags([
              { type: "ActivityLog", id: "LIST" },
            ]),
          );
          break;
        }
        case "note-changed": {
          dispatch(
            portalApi.util.invalidateTags([
              { type: "Notes", id: e.project_id },
              { type: "Note", id: e.note_id },
              // The sidebar colours a project's Notes icon by its note count.
              { type: "Projects", id: "LIST" },
              { type: "ActivityLog", id: "LIST" },
            ]),
          );
          break;
        }
        case "file-changed": {
          dispatch(
            portalApi.util.invalidateTags([
              { type: "ProjectFiles", id: e.project_id },
              "ProjectFile",
              // The sidebar colours a project's Files icon by its file count.
              { type: "Projects", id: "LIST" },
            ]),
          );
          break;
        }
        case "board-changed": {
          // Deleting a column moves its cards, and tasks show a milestone's name,
          // so tasks refetch as well.
          dispatch(
            portalApi.util.invalidateTags([
              { type: "Modules", id: e.project_id },
              { type: "Milestones", id: e.project_id },
              { type: "Tasks", id: e.project_id },
              // The sidebar colours a project's Gantt icon by its milestones too.
              { type: "Projects", id: "LIST" },
              { type: "ActivityLog", id: "LIST" },
            ]),
          );
          break;
        }
        case "task-changed": {
          dispatch(
            portalApi.util.invalidateTags([
              { type: "Tasks", id: e.project_id },
              { type: "Task", id: e.task_id },
              ...FILE_USE_TAGS,
              // A module's task count drives its delete guard, and a milestone
              // shows how many of its tasks are done.
              { type: "Modules", id: e.project_id },
              { type: "Milestones", id: e.project_id },
              // A task tool can register a project known only through its
              // documents, so the sidebar must refetch the registry to give
              // that group an id without a reload.
              { type: "Projects", id: "LIST" },
              { type: "ActivityLog", id: "LIST" },
            ]),
          );
          break;
        }
        case "tool-called": {
          // Presence signal only — no cache invalidation. Mutating tools
          // already emit their own page/knowledge events; this fires for
          // read-only tools too so the badge tracks all AI activity.
          // Rebase the server-reported age onto the local clock so a
          // replayed event expires at the right moment without needing
          // the two clocks to agree.
          dispatch(
            noteToolCall({
              name: e.tool_name,
              at: Date.now() - e.age_ms,
            }),
          );
          break;
        }
      }
    };

    return () => {
      es.close();
    };
  }, [dispatch]);
}
