import { useEffect, useState } from "react";
import { useMermaidCharts } from "../hooks/useMermaidCharts";
import { useAppSelector } from "../store";

/** Server-rendered markdown on a task: its description, or a comment. Read-only. */
export function TaskMarkdown({ html, className }: { html: string; className: string }): JSX.Element {
  const theme = useAppSelector((s) => s.ui.theme);
  const [el, setEl] = useState<HTMLElement | null>(null);

  // Toggling a task list box is keyed by page, so a box here could never save.
  useEffect(() => {
    if (!el) return;
    el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach((box) => {
      box.disabled = true;
    });
  }, [el, html]);

  useMermaidCharts(el, [html, theme], theme, undefined, { readOnly: true });

  return <article ref={setEl} className={`markdown-body ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}
