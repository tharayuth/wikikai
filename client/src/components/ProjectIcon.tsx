/** Shown until someone chooses an icon, so every name starts at the same place. */
const FOLDER =
  '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>';

/** The icon beside a project's name. `svg` is the server's drawing of the chosen icon
 *  (`icon_svg`), or null for none. */
export function ProjectIcon({ svg, size }: { svg: string | null; size: number }): JSX.Element {
  return (
    <svg
      className={`project-icon${svg ? "" : " none"}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      // The server only ever sends drawings from its icon package, never text a
      // user or an agent wrote.
      dangerouslySetInnerHTML={{ __html: svg ?? FOLDER }}
    />
  );
}
