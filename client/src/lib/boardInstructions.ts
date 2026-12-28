/** The parts of a module this needs, so tests can build one by hand. */
export interface InstructedModule {
  id: number;
  instructions: string;
  is_general: boolean;
}

/**
 * Which modules' instructions a board shows, in order. General's apply
 * everywhere, so they come first on every board, and General itself (like `All`,
 * a null `selectedId`) shows every module that has some. The board being looked
 * at is listed even when it has none, for someone who could write them.
 */
export function shownInstructions<T extends InstructedModule>(modules: T[], selectedId: number | null, canEdit: boolean): T[] {
  const general = modules.filter((m) => m.is_general);
  const others = modules.filter((m) => !m.is_general);
  const all = selectedId === null || general.some((m) => m.id === selectedId);
  const here = (m: T): boolean => (all ? m.is_general : m.id === selectedId);
  return [...general, ...(all ? others : others.filter(here))].filter((m) => m.instructions !== "" || (canEdit && here(m)));
}

/** A text on one line: its first line, and how many more hold something. */
export function oneLine(text: string): { first: string; more: number } {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return { first: lines[0]?.trim() ?? "", more: Math.max(lines.length - 1, 0) };
}
