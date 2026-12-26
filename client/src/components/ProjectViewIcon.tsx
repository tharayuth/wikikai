import type { ProjectViewKind } from "../hooks/useHash";

const ICONS: Record<ProjectViewKind, JSX.Element> = {
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M8 3v4M16 3v4M3 10h18" />
    </>
  ),
  board: (
    <>
      <rect x="3" y="4" width="5" height="16" rx="1" />
      <rect x="9.5" y="4" width="5" height="10" rx="1" />
      <rect x="16" y="4" width="5" height="13" rx="1" />
    </>
  ),
  list: <path d="M4 6l1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17M12 6h8M12 12h8M12 18h8" />,
  gantt: (
    <>
      <rect x="3" y="4" width="10" height="4" rx="1" />
      <rect x="7" y="10" width="11" height="4" rx="1" />
      <rect x="12" y="16" width="9" height="4" rx="1" />
    </>
  ),
  notes: (
    <>
      <path d="M5 4h14a1 1 0 0 1 1 1v10l-5 5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
      <path d="M15 20v-5h5" />
    </>
  ),
  files: <path d="M3 18V6a1 1 0 0 1 1-1h5l2.5 3H20a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />,
};

/** The icon of a project's tab, the same on the tab bar and in the sidebar. */
export function ProjectViewIcon({ view, size }: { view: ProjectViewKind; size: number }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[view]}
    </svg>
  );
}
