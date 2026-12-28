# Board instructions

Each board (module) of a project carries a text that tells people and agents how
to work on it, much as a system prompt does. The owner wants every session that
touches a board to start from the same understanding, and to be able to ask an
agent to prepare that text for the sessions after it.

## Rules

1. Every module has one text, plain, any number of lines, at most 20,000
   characters (the limit of a task description). Agents read all of it each time
   they pick up work, so the limit also bounds what that costs.
2. **General's text applies to every board of the project.** General is the
   project's oldest module, which is the one made automatically. It can be renamed
   and moved, and no longer deleted, so there is always exactly one.
3. The Board and Tasks tabs show the text above the list, one line per module:
   - on General, and on `All`: every module that has a text;
   - on another module: General's, then its own.
   An empty one shows as a faint prompt to people who can edit, and only for the
   board they are on.
4. A click opens the line in place. Clicking elsewhere, Escape or Save stores it.
   Viewers get the same line, opened for reading.
5. Agents get the texts from `list_tasks` and `get_task` without asking: General's
   and the board's own, or all of them when no module is named. `edit_task` and
   `add_task` do not repeat them.
6. Agents can write them with `edit_board_instructions`, when the user asks.
7. A write replaces the whole text and names the version it was based on. A stale
   one is refused, for people and agents alike, and what a person typed stays on
   screen. An agent may leave the version out only while the board has no text.
8. Changes are logged under the project as an edit of the module. There is no
   history of earlier texts.

## Approaches

- **A text on the module (chosen).** One place per board, removed with it, and
  delivered with the calls agents already make.
- **A pinned note.** Notes belong to a project, not a board, and an agent would
  have to know to look for one.
- **A linked document.** Room for pages and revisions nobody asked for, at the
  price of a second call before every task.

## Storage and interfaces

- `task_modules.instructions` (text, default empty) and `instructions_version`
  (integer, default 0), added in place. An older build ignores both.
- `GET /api/projects/:id/modules` adds `instructions`, `instructions_version` and
  `is_general`. `PUT /api/modules/:id/instructions` takes `{ text,
  expected_version }` and answers 409 with `current_version` when stale.
- `edit_board_instructions({ project, module?, text, expected_version? })`; with no
  `module` it writes General's.
