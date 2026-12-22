import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildUrl, isNotesAppPath, loginDestination } from "../client/src/hooks/useHash.js";
import { defaultNotesProject, pickerProjects, pushRecentProject } from "../client/src/lib/notesApp.js";

describe("the /notes address", () => {
  it("is /notes, with or without a trailing slash", () => {
    expect(isNotesAppPath("/notes")).toBe(true);
    expect(isNotesAppPath("/notes/")).toBe(true);
  });

  it("is nothing else", () => {
    for (const path of ["/", "/notes/7", "/notesx", "/api/notes", "/&3", "/notes.webmanifest"]) {
      expect(isNotesAppPath(path)).toBe(false);
    }
  });

  it("stays on /notes while moving between its tabs", () => {
    expect(buildUrl({ kid: null, query: "?calendar=7&view=notes", base: "/notes" })).toBe(
      "/notes?calendar=7&view=notes",
    );
    expect(buildUrl({ kid: null, base: "/notes" })).toBe("/notes");
  });

  it("leaves /notes when a document opens", () => {
    expect(buildUrl({ kid: 3, base: "/notes" })).toBe("/&3");
  });

  it("does not change the portal's own urls", () => {
    expect(buildUrl({ kid: null, query: "?calendar=7" })).toBe("/?calendar=7");
    expect(buildUrl({ kid: null })).toBe("/");
  });
});

describe("where login sends you", () => {
  it("goes back to the page that asked for the login", () => {
    expect(loginDestination("?next=%2Fnotes", "")).toBe("/notes");
    expect(loginDestination("?next=%2Fnotes%3Fcalendar%3D7%26view%3Dnotes", "")).toBe(
      "/notes?calendar=7&view=notes",
    );
  });

  it("keeps the fragment the browser carried across the redirect", () => {
    expect(loginDestination("?next=%2F%263%2F", "#12:42")).toBe("/&3/#12:42");
  });

  it("stays put when no page asked", () => {
    expect(loginDestination("", "")).toBeNull();
    expect(loginDestination("?next=", "")).toBeNull();
  });

  it("refuses to leave this site", () => {
    for (const next of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "javascript:alert(1)",
    ]) {
      expect(loginDestination(`?next=${encodeURIComponent(next)}`, "")).toBeNull();
    }
  });

  it("does not send you back to the login page", () => {
    expect(loginDestination("?next=%2Flogin", "")).toBeNull();
  });
});

describe("which project /notes opens", () => {
  it("is the one used last", () => {
    expect(defaultNotesProject([1, 2, 3], [2, 1])).toBe(2);
  });

  it("skips a remembered project that is gone or no longer visible", () => {
    expect(defaultNotesProject([1, 3], [2, 3])).toBe(3);
  });

  it("is the only one, when there is one", () => {
    expect(defaultNotesProject([5], [])).toBe(5);
  });

  it("is left to the person when there are several and none remembered", () => {
    expect(defaultNotesProject([1, 2], [])).toBeNull();
    expect(defaultNotesProject([], [])).toBeNull();
  });
});

describe("recent projects", () => {
  it("puts the latest first without repeating it", () => {
    expect(pushRecentProject([1, 2, 3], 3)).toEqual([3, 1, 2]);
    expect(pushRecentProject([1, 2], 9)).toEqual([9, 1, 2]);
  });

  it("keeps a short list", () => {
    expect(pushRecentProject([1, 2, 3, 4, 5], 9)).toEqual([9, 1, 2, 3, 4]);
  });
});

describe("the project picker's list", () => {
  const projects = [
    { id: 1, name: "Alpha" },
    { id: 2, name: "beta" },
    { id: 3, name: "งานบ้าน" },
    { id: 4, name: "Gamma" },
  ];
  const names = (list: { name: string }[]): string[] => list.map((p) => p.name);

  it("shows recent projects first, then the rest in their usual order", () => {
    expect(names(pickerProjects(projects, [4, 2], ""))).toEqual(["Gamma", "beta", "Alpha", "งานบ้าน"]);
  });

  it("ignores a recent project that is not on the list", () => {
    expect(names(pickerProjects(projects, [99], ""))).toEqual(["Alpha", "beta", "งานบ้าน", "Gamma"]);
  });

  it("narrows by name, ignoring case and surrounding spaces", () => {
    expect(names(pickerProjects(projects, [], "  BET "))).toEqual(["beta"]);
    expect(names(pickerProjects(projects, [], "บ้าน"))).toEqual(["งานบ้าน"]);
  });
});

describe("the home-screen manifest", () => {
  const publicDir = path.resolve(__dirname, "..", "client", "public");
  const manifest = JSON.parse(fs.readFileSync(path.join(publicDir, "notes.webmanifest"), "utf8")) as {
    start_url: string;
    scope: string;
    display: string;
    icons: { src: string }[];
  };

  it("opens the notes as an app", () => {
    expect(manifest.start_url).toBe("/notes");
    expect(manifest.display).toBe("standalone");
  });

  it("keeps the login page and opened documents inside the app", () => {
    expect(manifest.scope).toBe("/");
  });

  it("names icons that exist", () => {
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      expect(fs.existsSync(path.join(publicDir, icon.src))).toBe(true);
    }
  });
});
