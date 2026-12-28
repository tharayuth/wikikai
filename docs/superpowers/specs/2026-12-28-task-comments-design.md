# Task comments

A task's description says what the task is. What happens to it afterwards had no
place: agents rewrote the description to report progress, and people had nowhere
to answer. The owner asked for comments as in Planka, added any number of times
by people and by agents.

## Rules

1. Anyone who can edit the project can comment; anyone who can view it can read.
   A comment is markdown, at most 20,000 characters, rendered like a description.
2. **A comment is not a change to the task.** It leaves the task's row, `version`
   and "updated" date alone, so an agent reporting progress cannot make someone's
   open edit stale.
3. Each comment keeps who wrote it, when, whether it was edited since, and whether
   an agent wrote it on that person's behalf. If the account goes, the comment
   stays without a name.
4. Only the author can edit a comment, and that includes what their agents wrote.
   The author and any admin can delete one. With sign-in turned off, everyone can.
5. Agents add comments and read them. They cannot edit or delete one: a correction
   is a new comment, so people can trust what the thread says.
6. `get_task` returns the latest 20, oldest first, and all of them on request.
   Lists carry only `comment_count`.
7. Files linked in a comment belong to the project and count as in use, exactly as
   those in a description do. Search looks in comments and returns their task.
8. Deleting a task deletes its comments.

## The window

Newest first, with the box to add one on top, below the task's own fields. A button
beside the task's number says how many there are and jumps to them, because they
start below the fold. The row with Save stays in view, since comments can make the
window long. Text not yet posted is protected like an unsaved field: closing asks
first, and saving the task keeps the window open.

## Approaches

- **A table of comments (chosen).** Each has an author and a time, and adding one
  cannot collide with anything.
- **Appending to the description.** No new storage, but every progress note would
  take the task's version and could overwrite someone else's text.
- **Using the activity log.** It records that something happened, by design without
  the text.

## Storage and interfaces

- `task_comments (id, task_id, body, source, author_id, created_at, edited_at)`,
  a new table. An older build ignores it.
- `GET` and `POST /api/tasks/:id/comments`, `PATCH` and `DELETE
  /api/task-comments/:id`. Each comment carries `html`, `can_edit`, `can_delete`.
- `add_task_comment({ task_id, body })`, and `comments` on `get_task`.
- Changes are logged as `task_comment` and sent as the existing `task-changed`.
