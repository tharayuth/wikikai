/**
 * Choices behind the `/notes` address, kept free of React so the server's test
 * run can exercise them.
 */

const RECENT_KEY = "wikikai-notes-recent";
const RECENT_LIMIT = 5;

/** The project `/notes` opens on its own: the last one used that is still
 *  visible, or the only one. Otherwise the person chooses. */
export function defaultNotesProject(projectIds: number[], recent: number[]): number | null {
  const remembered = recent.find((id) => projectIds.includes(id));
  if (remembered !== undefined) return remembered;
  return projectIds.length === 1 ? projectIds[0] : null;
}

export function pushRecentProject(recent: number[], id: number): number[] {
  return [id, ...recent.filter((other) => other !== id)].slice(0, RECENT_LIMIT);
}

/** What the picker lists: names matching `query`, recent projects first. */
export function pickerProjects<P extends { id: number; name: string }>(
  projects: P[],
  recent: number[],
  query: string,
): P[] {
  const q = query.trim().toLowerCase();
  const rank = (p: P): number => {
    const i = recent.indexOf(p.id);
    return i === -1 ? recent.length : i;
  };
  return projects.filter((p) => p.name.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b));
}

export function readRecentProjects(): number[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

export function writeRecentProjects(recent: number[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
  } catch {
    /* private mode: the next visit asks again */
  }
}
