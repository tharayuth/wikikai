import { describe, expect, it } from "vitest";
import { projectViewHasItems, type ProjectViewCounts } from "../client/src/lib/projectViews.js";

const counts = (fields: Partial<ProjectViewCounts>): ProjectViewCounts => ({
  open_tasks: 0,
  done_tasks: 0,
  milestone_count: 0,
  note_count: 0,
  file_count: 0,
  ...fields,
});

const filled = (project: ProjectViewCounts) =>
  (["board", "list", "gantt", "notes", "files"] as const).filter((view) => projectViewHasItems(view, project));

describe("projectViewHasItems", () => {
  it("is false everywhere for an empty project", () => {
    expect(filled(counts({}))).toEqual([]);
  });

  it("counts open and finished tasks alike, since every task tab lists both", () => {
    expect(filled(counts({ open_tasks: 1 }))).toEqual(["board", "list", "gantt"]);
    expect(filled(counts({ done_tasks: 1 }))).toEqual(["board", "list", "gantt"]);
  });

  it("counts a milestone for the Gantt only", () => {
    expect(filled(counts({ milestone_count: 1 }))).toEqual(["gantt"]);
  });

  it("counts notes for the Notes tab only", () => {
    expect(filled(counts({ note_count: 2 }))).toEqual(["notes"]);
  });

  it("counts files for the Files tab only", () => {
    expect(filled(counts({ file_count: 1 }))).toEqual(["files"]);
  });
});
