import { useEffect, useState, type Ref } from "react";
import { useAppDispatch } from "../store";
import { showToast } from "../store/uiSlice";
import {
  useAddTaskCommentMutation,
  useDeleteTaskCommentMutation,
  useEditTaskCommentMutation,
  useListTaskCommentsQuery,
  type TaskComment,
} from "../store/api";
import { apiErrorMessage } from "../lib/taskBoard";
import { timeAgo } from "../lib/timeAgo";
import { TaskMarkdown } from "./TaskMarkdown";

interface Props {
  taskId: number;
  projectId: number;
  canEdit: boolean;
  sectionRef: Ref<HTMLElement>;
  /** Whether closing the task now would lose text typed here. */
  onUnsaved: (unsaved: boolean) => void;
}

const rowsFor = (text: string, least: number): number => Math.min(Math.max(text.split("\n").length, least), 14);

/** Post with the keyboard. Plain Enter is a new line: comments are markdown. */
const onSubmitKey = (submit: () => void) => (e: React.KeyboardEvent) => {
  if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  submit();
};

/** A task's running comments, newest first under the box to add one. They are
 *  stored apart from the task, so none of this touches the form around it. */
export function TaskComments({ taskId, projectId, canEdit, sectionRef, onUnsaved }: Props): JSX.Element {
  const dispatch = useAppDispatch();
  const { data, error } = useListTaskCommentsQuery(taskId);
  const [add, { isLoading: adding }] = useAddTaskCommentMutation();
  const [edit, { isLoading: saving }] = useEditTaskCommentMutation();
  const [remove] = useDeleteTaskCommentMutation();
  const [text, setText] = useState("");
  const [edits, setEdits] = useState<Record<number, string>>({});

  const comments = data?.comments ?? [];
  const unsaved =
    text.trim() !== "" || comments.some((c) => edits[c.id] !== undefined && edits[c.id].trim() !== c.body);
  useEffect(() => onUnsaved(unsaved), [onUnsaved, unsaved]);

  const failed = (fallback: string) => (err: unknown) => {
    dispatch(showToast({ message: apiErrorMessage(err, fallback), kind: "error" }));
  };
  const setEdit = (id: number, value: string | null): void =>
    setEdits(({ [id]: _old, ...rest }) => (value === null ? rest : { ...rest, [id]: value }));

  const post = (): void => {
    if (adding || !text.trim()) return;
    add({ taskId, projectId, body: text }).unwrap().then(() => setText("")).catch(failed("Could not add the comment"));
  };
  const saveEdit = (c: TaskComment): void => {
    const body = edits[c.id];
    if (saving || !body?.trim()) return;
    edit({ id: c.id, taskId, body }).unwrap().then(() => setEdit(c.id, null)).catch(failed("Could not save the comment"));
  };
  const discard = (c: TaskComment): void => {
    if (!window.confirm("Delete this comment? This cannot be undone.")) return;
    remove({ id: c.id, taskId, projectId }).unwrap().catch(failed("Could not delete the comment"));
  };

  return (
    <section ref={sectionRef} className="task-field task-field-wide task-comments" aria-label="Comments">
      <span>Comments{comments.length > 0 ? ` (${comments.length})` : ""}</span>
      {canEdit && (
        <div className="task-comment-form">
          <textarea
            aria-label="Add a comment"
            placeholder="Add a comment…"
            rows={rowsFor(text, text ? 3 : 1)}
            value={text}
            readOnly={adding}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onSubmitKey(post)}
          />
          {text.trim() && (
            <div className="task-comment-foot">
              <span>Markdown · Ctrl+Enter to post</span>
              <button type="button" className="file-btn primary" disabled={adding} onClick={post}>
                {adding ? "Posting…" : "Comment"}
              </button>
            </div>
          )}
        </div>
      )}
      {error && !data ? (
        <p className="task-comment-none">Could not load the comments.</p>
      ) : (
        data && comments.length === 0 && !canEdit && <p className="task-comment-none">No comments.</p>
      )}
      {comments.length > 0 && (
        <ul className="task-comment-list">
          {[...comments].reverse().map((c) => {
            const name = c.author?.display_name ?? (c.ai ? "Agent" : "Someone");
            const draft = edits[c.id];
            return (
              <li key={c.id}>
                <span className="task-card-avatar" aria-hidden="true">
                  {Array.from(name.trim())[0]?.toLocaleUpperCase()}
                </span>
                <div className="task-comment-main">
                  <div className="task-comment-head">
                    <strong>{name}</strong>
                    {c.ai && <span className="task-comment-ai" title="Written by an AI agent">AI</span>}
                    <time dateTime={c.created_at} title={new Date(c.created_at).toLocaleString()}>
                      {timeAgo(c.created_at)}
                    </time>
                    {c.edited_at && <span title={new Date(c.edited_at).toLocaleString()}>edited</span>}
                    {draft === undefined && (c.can_edit || c.can_delete) && (
                      <span className="task-comment-actions">
                        {c.can_edit && (
                          <button type="button" onClick={() => setEdit(c.id, c.body)}>
                            Edit
                          </button>
                        )}
                        {c.can_delete && (
                          <button type="button" onClick={() => discard(c)}>
                            Delete
                          </button>
                        )}
                      </span>
                    )}
                  </div>
                  {draft === undefined ? (
                    <TaskMarkdown html={c.html} className="task-comment-body" />
                  ) : (
                    <>
                      <textarea
                        autoFocus
                        aria-label="Edit comment"
                        rows={rowsFor(draft, 3)}
                        value={draft}
                        readOnly={saving}
                        onChange={(e) => setEdit(c.id, e.target.value)}
                        onKeyDown={onSubmitKey(() => saveEdit(c))}
                      />
                      <div className="task-comment-foot">
                        <button type="button" className="file-btn" onClick={() => setEdit(c.id, null)}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="file-btn primary"
                          disabled={saving || !draft.trim()}
                          onClick={() => saveEdit(c)}
                        >
                          Save comment
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
