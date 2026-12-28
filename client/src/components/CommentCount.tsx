export function CommentIcon({ size }: { size: number }): JSX.Element {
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
      <path d="M20 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3v4l5-4h8a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1z" />
    </svg>
  );
}

/** How many comments a task has, on its card and its row. Nothing when none. */
export function CommentCount({ count }: { count: number }): JSX.Element | null {
  if (count === 0) return null;
  const label = `${count} comment${count === 1 ? "" : "s"}`;
  return (
    <span className="task-card-comments" title={label} role="img" aria-label={label}>
      <CommentIcon size={13} />
      {count}
    </span>
  );
}
