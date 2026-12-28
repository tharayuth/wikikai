import { useEffect, useRef, useState } from "react";
import { useAppDispatch } from "../store";
import { showToast } from "../store/uiSlice";
import { useSetBoardInstructionsMutation, type TaskModule } from "../store/api";
import { oneLine, shownInstructions } from "../lib/boardInstructions";
import { apiErrorMessage } from "../lib/taskBoard";

interface Props {
  projectId: number;
  modules: TaskModule[];
  /** Null is the `All` choice. */
  selectedId: number | null;
  canEdit: boolean;
}

/** What is being typed over a board's instructions. */
interface Draft {
  text: string;
  /** The version it was started from, or took over after a conflict. */
  version: number;
  /** Someone else saved in between: their version. */
  conflict: number | null;
}

/**
 * How to work on this board, for people and agents: one line per module above
 * the list, opened in place to read in full and edit. Drafts are kept by module,
 * so one that could not be saved is still there on coming back to its board.
 */
export function BoardInstructions({ projectId, modules, selectedId, canEdit }: Props): JSX.Element | null {
  const dispatch = useAppDispatch();
  const [save] = useSetBoardInstructionsMutation();
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [reading, setReading] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const saving = useRef(new Set<number>());

  const shown = shownInstructions(modules, selectedId, canEdit);

  const drop = (id: number): void =>
    setDrafts((all) => {
      const { [id]: _gone, ...rest } = all;
      return rest;
    });

  /** Store a draft and close it. One that fails stays open, so nothing is lost. */
  const finish = (module: TaskModule, draft: Draft): void => {
    if (saving.current.has(module.id)) return;
    if (draft.text.trim() === module.instructions) {
      drop(module.id);
      return;
    }
    saving.current.add(module.id);
    save({ id: module.id, projectId, text: draft.text, expectedVersion: draft.version })
      .unwrap()
      .then((saved) =>
        // Text typed while the request was in flight stays, based on what it saved.
        setDrafts(({ [module.id]: now, ...rest }) =>
          !now || now.text === draft.text
            ? rest
            : { ...rest, [module.id]: { ...now, version: saved.instructions_version, conflict: null } },
        ),
      )
      .catch((err: unknown) => {
        const current = (err as { data?: { current_version?: number } }).data?.current_version;
        if (current !== undefined) {
          setDrafts((all) => (all[module.id] ? { ...all, [module.id]: { ...all[module.id], conflict: current } } : all));
        }
        const message = current === undefined
          ? apiErrorMessage(err, "Could not save the instructions")
          : `Someone else changed the instructions of ${module.name}. Yours are not saved yet.`;
        dispatch(showToast({ message, kind: "error" }));
      })
      .finally(() => saving.current.delete(module.id));
  };
  /** Clicking away saves, but a conflict waits for an answer. Every module, not
   *  just those shown: choosing another board is one of the ways to click away. */
  const finishAll = (): void => {
    for (const m of modules) if (drafts[m.id]?.conflict === null) finish(m, drafts[m.id]);
  };

  // On the click, not the press: closing moves the board up, and a press that
  // moved it would make the click land on another card. A click that began
  // inside is someone selecting text past the edge of the box.
  const latest = useRef(finishAll);
  latest.current = finishAll;
  const pressedInside = useRef(false);
  useEffect(() => {
    const inside = (e: Event): boolean => root.current !== null && e.composedPath().includes(root.current);
    const onPress = (e: Event): void => {
      pressedInside.current = inside(e);
    };
    const onClick = (e: Event): void => {
      // The path, not the target: opening a line has already replaced its button.
      if (!pressedInside.current && !inside(e)) latest.current();
      pressedInside.current = false;
    };
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("click", onClick);
    };
  }, []);
  // Leaving the project or the tab by the Back button has no click to save on.
  useEffect(() => () => latest.current(), []);
  const anyOpen = Object.keys(drafts).length > 0;
  useEffect(() => {
    if (!anyOpen) return;
    const warn = (e: BeforeUnloadEvent): void => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [anyOpen]);

  if (shown.length === 0) return null;

  const labelled = shown.length > 1 || shown[0].id !== selectedId;
  return (
    <div ref={root} className="board-instructions" role="group" aria-label="Board instructions">
      {shown.map((module) => {
        const draft = drafts[module.id];
        const { first, more } = oneLine(module.instructions);
        const everywhere = module.is_general && modules.length > 1;
        const label = labelled && <span className="board-instructions-name">{module.name}</span>;
        if (draft) {
          const set = (change: Partial<Draft>): void =>
            setDrafts((all) => ({ ...all, [module.id]: { ...draft, ...change } }));
          return (
            <div key={module.id} className="board-instructions-editor">
              {label}
              <textarea
                autoFocus
                aria-label={`Instructions of ${module.name}`}
                rows={Math.min(Math.max(draft.text.split("\n").length, 3), 14)}
                value={draft.text}
                onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
                onChange={(e) => set({ text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && draft.conflict === null) finish(module, draft);
                }}
              />
              {draft.conflict !== null && (
                <div className="board-instructions-conflict" role="alert">
                  <span>Someone else changed this while you were typing.</span>
                  <button type="button" className="file-btn" onClick={() => drop(module.id)}>
                    Use theirs
                  </button>
                  <button
                    type="button"
                    className="file-btn"
                    onClick={() => finish(module, { ...draft, version: draft.conflict as number })}
                  >
                    Replace with mine
                  </button>
                </div>
              )}
              <div className="board-instructions-foot">
                <span>Read by people and AI before they work on {everywhere ? "any board of this project" : "this board"}.</span>
                {draft.conflict === null && (
                  <button type="button" className="file-btn primary" onClick={() => finish(module, draft)}>
                    Save
                  </button>
                )}
              </div>
            </div>
          );
        }
        const isRead = reading === module.id;
        return (
          <div key={module.id} className="board-instructions-row">
            <button
              type="button"
              className={`board-instructions-line${first ? "" : " empty"}`}
              aria-expanded={canEdit ? undefined : isRead}
              title={canEdit ? "Edit the instructions" : undefined}
              onClick={() => {
                if (!canEdit) {
                  setReading(isRead ? null : module.id);
                  return;
                }
                const version = module.instructions_version;
                setDrafts((all) => ({ ...all, [module.id]: { text: module.instructions, version, conflict: null } }));
              }}
            >
              {label}
              <span className="board-instructions-text">{first || `Add instructions for ${everywhere ? "every board" : "this board"}, for people and AI…`}</span>
              {more > 0 && !isRead && <span className="board-instructions-more">+{more} line{more === 1 ? "" : "s"}</span>}
              {canEdit && <PencilIcon />}
            </button>
            {isRead && <div className="board-instructions-full">{module.instructions}</div>}
          </div>
        );
      })}
    </div>
  );
}

function PencilIcon(): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />
    </svg>
  );
}
