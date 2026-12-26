import { useEffect, useRef } from "react";
import { buildProjectViewSearch, currentQueryString, navigateTo, type ProjectViewKind } from "../hooks/useHash";
import { PROJECT_VIEWS } from "../lib/projectViews";
import { ProjectViewIcon } from "./ProjectViewIcon";

/** Project navigation lives in the header, alongside the portal search. */
export function ProjectViewTabs({ view }: { view: ProjectViewKind }): JSX.Element {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    active.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [view]);

  return (
    <div className="project-tabs" role="tablist" aria-label="Project views">
      {PROJECT_VIEWS.map((tab) => (
        <button
          key={tab.view}
          ref={view === tab.view ? active : undefined}
          type="button"
          role="tab"
          aria-label={tab.label}
          aria-selected={view === tab.view}
          title={tab.label}
          className={view === tab.view ? "active" : undefined}
          onClick={() => navigateTo({ kid: null }, { search: buildProjectViewSearch(currentQueryString(), tab.view) })}
        >
          <ProjectViewIcon view={tab.view} size={15} />
          <span>{tab.label}</span>
        </button>
      ))}
    </div>
  );
}
