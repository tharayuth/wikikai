import type { Db } from "./db.js";
import type { ActivityAction, ActivityLogStore } from "./activityLog.js";
import { getCallContext } from "../lib/callContext.js";
import { emitEvent } from "../lib/events.js";
import { placeTaskFiles } from "./filePlacement.js";
import { BoardItemNotFoundError } from "./taskModules.js";

/**
 * The running comments on a task, by people and by agents acting for them. See
 * docs/superpowers/specs/2026-12-28-task-comments-design.md.
 *
 * A comment never touches the task's row, so posting one cannot make someone
 * else's edit of that task stale. Who may change a comment is the web routes'
 * decision: agents can only add.
 */

const BODY_MAX = 20_000;

export interface TaskComment {
  id: number;
  task_id: number;
  /** Markdown. */
  body: string;
  /** Written by an agent, acting as `author`. */
  ai: boolean;
  /** Null when no account wrote it, or that account is gone. */
  author: { id: number; display_name: string } | null;
  created_at: string;
  edited_at: string | null;
}

interface CommentDbRow {
  id: number;
  task_id: number;
  body: string;
  source: "mcp" | "web";
  author_id: number | null;
  author_name: string | null;
  created_at: string;
  edited_at: string | null;
}

const SELECT_COMMENT = `
  SELECT c.*, u.display_name AS author_name
  FROM task_comments c LEFT JOIN users u ON u.id = c.author_id`;

function toComment(r: CommentDbRow): TaskComment {
  return {
    id: r.id,
    task_id: r.task_id,
    body: r.body,
    ai: r.source === "mcp",
    author: r.author_id !== null && r.author_name !== null ? { id: r.author_id, display_name: r.author_name } : null,
    created_at: r.created_at,
    edited_at: r.edited_at,
  };
}

function cleanBody(value: string): string {
  const body = value.replace(/\r\n?/g, "\n").trim();
  if (!body) throw new Error("a comment needs some text");
  if (body.length > BODY_MAX) throw new Error(`a comment must be ≤ ${BODY_MAX} chars`);
  return body;
}

export class TaskCommentStore {
  constructor(
    private readonly db: Db,
    private readonly activityLog: ActivityLogStore,
  ) {}

  /** Oldest first. With a limit, the latest ones, still oldest first. */
  list(taskId: number, limit?: number): TaskComment[] {
    const rows = this.db
      .prepare(`${SELECT_COMMENT} WHERE c.task_id = ? ORDER BY c.id DESC LIMIT ?`)
      .all(taskId, limit ?? -1) as CommentDbRow[];
    return rows.reverse().map(toComment);
  }

  get(id: number): TaskComment | null {
    const row = this.db.prepare(`${SELECT_COMMENT} WHERE c.id = ?`).get(id) as CommentDbRow | undefined;
    return row ? toComment(row) : null;
  }

  /** All comment text of each task that has any, for search. */
  textByTask(): Map<number, string> {
    const out = new Map<number, string>();
    const rows = this.db.prepare(`SELECT task_id, body FROM task_comments ORDER BY id`).all() as {
      task_id: number;
      body: string;
    }[];
    for (const { task_id, body } of rows) {
      const known = out.get(task_id);
      out.set(task_id, known === undefined ? body : `${known}\n${body}`);
    }
    return out;
  }

  add(taskId: number, text: string): TaskComment {
    const body = cleanBody(text);
    const task = this.taskOf(taskId);
    const { source, user_id } = getCallContext();
    const id = this.db.transaction(() => {
      const info = this.db
        .prepare(
          // An author whose account is gone is stored as no one. The id an MCP call
          // acts as is chosen when the server starts, and can be out of date.
          `INSERT INTO task_comments (task_id, body, source, author_id, created_at)
           VALUES (?, ?, ?, (SELECT id FROM users WHERE id = ?), ?)`,
        )
        .run(taskId, body, source, user_id ?? null, new Date().toISOString());
      placeTaskFiles(this.db, task.project_id, body);
      return Number(info.lastInsertRowid);
    })();
    this.afterChange("add", task);
    return this.require(id);
  }

  edit(id: number, text: string): TaskComment {
    const body = cleanBody(text);
    const cur = this.require(id);
    if (body === cur.body) return cur;
    const task = this.taskOf(cur.task_id);
    this.db.transaction(() => {
      this.db
        .prepare(`UPDATE task_comments SET body = ?, edited_at = ? WHERE id = ?`)
        .run(body, new Date().toISOString(), id);
      placeTaskFiles(this.db, task.project_id, body);
    })();
    this.afterChange("edit", task);
    return this.require(id);
  }

  remove(id: number): void {
    const task = this.taskOf(this.require(id).task_id);
    this.db.prepare(`DELETE FROM task_comments WHERE id = ?`).run(id);
    this.afterChange("delete", task);
  }

  private require(id: number): TaskComment {
    const comment = this.get(id);
    if (!comment) throw new BoardItemNotFoundError("comment", id);
    return comment;
  }

  private taskOf(id: number): { id: number; project_id: number; title: string } {
    const task = this.db.prepare(`SELECT id, project_id, title FROM tasks WHERE id = ?`).get(id) as
      | { id: number; project_id: number; title: string }
      | undefined;
    if (!task) throw new BoardItemNotFoundError("task", id);
    return task;
  }

  private afterChange(action: ActivityAction, task: { id: number; project_id: number; title: string }): void {
    try {
      this.activityLog.record({
        action,
        target: "task_comment",
        project_id: task.project_id,
        task_id: task.id,
        task_title: task.title,
      });
    } catch (e) {
      // Already committed, so it must not throw. See TaskStore.afterChange.
      // eslint-disable-next-line no-console
      console.error(`[wikikai] could not log comment change: ${action} on T${task.id}`, e);
    }
    emitEvent({ type: "task-changed", project_id: task.project_id, task_id: task.id });
  }
}
