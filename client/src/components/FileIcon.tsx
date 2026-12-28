import type { FileType } from "../store/api";

export type FileIconName = FileType | "app" | "folder" | "locked-folder";

const PAPER = <path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5" />;
const FOLDER = <path d="M3 18V6a1 1 0 0 1 1-1h5l2.5 3H20a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />;

const ICONS: Record<FileIconName, JSX.Element> = {
  folder: FOLDER,
  "locked-folder": (
    <>
      {FOLDER}
      <path d="M8 12.5h8M8 15.5h5" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M4 18l5.5-5.5 4 4 2.5-2.5 4 4" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M10 9l5 3-5 3z" />
    </>
  ),
  pdf: (
    <>
      {PAPER}
      <path d="M8.5 12.5h7M8.5 15.5h7" />
    </>
  ),
  other: PAPER,
  app: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M6.2 6.5h.01M9.2 6.5h.01M10 12.5L8 14.5l2 2M14 12.5l2 2-2 2" />
    </>
  ),
};

/** The icon of a folder or a kind of file, coloured by `.file-icon-<name>`. */
export function FileIcon({ name, size = 18 }: { name: FileIconName; size?: number }): JSX.Element {
  return (
    <svg
      className={`file-icon file-icon-${name}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}
