import { describe, expect, it } from "vitest";
import type { FileFolder, ProjectApp, ProjectFile } from "../client/src/store/api.js";
import {
  appSnippet,
  browseFiles,
  contentsLabel,
  documentSnippet,
  fileStem,
  filterCounts,
  folderPath,
  folderTrail,
  moveTargets,
  type FileSort,
} from "../client/src/lib/projectFiles.js";
import { inBatches } from "../client/src/lib/uploadFile.js";

const folder = (id: number, parent_id: number | null, name: string, extra: Partial<FileFolder> = {}): FileFolder => ({
  id, parent_id, name, locked: false, knowledge_id: null, ...extra,
});
const file = (id: number, folder_id: number | null, name: string, extra: Partial<ProjectFile> = {}): ProjectFile => ({
  id, folder_id, name,
  type: "other", kind: "file", mime: "text/plain", size_bytes: id, width: null, height: null,
  src: `/file/${id}.txt`, added_by: null, created_at: `2026-01-0${id}T00:00:00Z`,
  used_by: { documents: [], pages: [], tasks: [], apps: [] },
  ...extra,
});

const app = (id: number, folder_id: number | null, name: string, extra: Partial<ProjectApp> = {}): ProjectApp => ({
  id, folder_id, name,
  project_id: 1, description: null, version: 1, file_count: 1, size_bytes: id * 100, added_by: null,
  created_at: `2026-02-0${id}T00:00:00Z`, updated_at: `2026-02-0${id}T00:00:00Z`,
  used_by: { documents: [], pages: [], tasks: [], elsewhere: 0 },
  ...extra,
});

const used = { documents: [9], pages: [90], tasks: [], apps: [] };
const folders = [
  folder(1, null, "pay"),
  folder(2, 1, "slips"),
  folder(3, null, "Documents", { locked: true }),
  folder(4, 3, "&12 Later", { locked: true, knowledge_id: 12 }),
  folder(5, 3, "&9 Checkout", { locked: true, knowledge_id: 9 }),
];
const files = [
  file(1, null, "readme.txt"),
  file(2, 2, "June.pdf", { type: "pdf" }),
  file(3, 2, "clip.mp4", { type: "video" }),
  file(4, 1, "list.csv"),
  file(5, 5, "login.png", { type: "image", kind: "image", used_by: used }),
];
const apps = [
  app(1, null, "Fee calculator"),
  app(2, 2, "Slip mockup", { used_by: { documents: [9], pages: [90], tasks: [], elsewhere: 0 } }),
];
const tree = { folders, files, apps };
const NAME: FileSort = { key: "name", desc: false };
const view = (over: Partial<Parameters<typeof browseFiles>[1]> = {}) =>
  browseFiles(tree, { folderId: null, filter: "all", text: "", sort: NAME, ...over });
const names = (rows: { name: string }[]) => rows.map((r) => r.name);

describe("folder paths", () => {
  it("runs from the top level down, and is empty for a folder that is gone", () => {
    expect(folderPath(folders, 2)).toBe("pay/slips");
    expect(folderTrail(folders, null)).toEqual([]);
    expect(folderTrail(folders, 99)).toEqual([]);
  });
});

describe("browseFiles", () => {
  it("shows one folder, with what is below each folder added up", () => {
    const top = view();
    expect(names(top.files)).toEqual(["readme.txt"]);
    expect(top.folders.map((f) => [f.name, f.count, f.bytes])).toEqual([["Documents", 1, 5], ["pay", 4, 209]]);
    expect(names(view({ folderId: 1 }).folders)).toEqual(["slips"]);
    expect(names(view({ folderId: 1 }).files)).toEqual(["list.csv"]);
  });

  it("orders document folders by number", () => {
    expect(names(view({ folderId: 3 }).folders)).toEqual(["&9 Checkout", "&12 Later"]);
  });

  it("lists every match below, with its path, while filtering", () => {
    const pdf = view({ filter: "pdf" });
    expect(pdf.folders).toEqual([]);
    expect(pdf.files).toMatchObject([{ name: "June.pdf", where: "pay/slips" }]);
    expect(names(view({ filter: "unused" }).files)).toEqual(["clip.mp4", "June.pdf", "list.csv", "readme.txt"]);
    expect(names(view({ filter: "unused", folderId: 3 }).files)).toEqual([]);
  });

  it("searches names and folders, ignoring case and spaces around the text", () => {
    expect(names(view({ text: " SLIPS " }).files)).toEqual(["clip.mp4", "June.pdf"]);
    expect(names(view({ text: "june", folderId: 1 }).files)).toEqual(["June.pdf"]);
    expect(names(view({ text: "   " }).folders)).toHaveLength(2);
  });

  it("sorts by size and date, leaving folders by name for a date", () => {
    expect(names(view({ text: "pay", sort: { key: "size", desc: true } }).files)).toEqual(["list.csv", "clip.mp4", "June.pdf"]);
    expect(names(view({ text: "pay", sort: { key: "added", desc: false } }).files)).toEqual(["June.pdf", "clip.mp4", "list.csv"]);
    expect(names(view({ sort: { key: "size", desc: true } }).folders)).toEqual(["pay", "Documents"]);
    expect(names(view({ sort: { key: "added", desc: true } }).folders)).toEqual(["Documents", "pay"]);
  });

  it("lists apps beside the files of the same folder", () => {
    expect(names(view().apps)).toEqual(["Fee calculator"]);
    expect(names(view({ folderId: 1 }).apps)).toEqual([]);
    expect(names(view({ folderId: 2 }).apps)).toEqual(["Slip mockup"]);
  });

  it("filters and searches apps, and keeps them out of the file types", () => {
    const only = view({ filter: "app" });
    expect(only.apps).toMatchObject([{ name: "Fee calculator", where: "" }, { name: "Slip mockup", where: "pay/slips" }]);
    expect(only.files).toEqual([]);
    expect(view({ filter: "other" }).apps).toEqual([]);
    expect(names(view({ filter: "unused" }).apps)).toEqual(["Fee calculator"]);
    expect(names(view({ text: "slips" }).apps)).toEqual(["Slip mockup"]);
    expect(names(view({ filter: "app", sort: { key: "size", desc: true } }).apps)).toEqual(["Slip mockup", "Fee calculator"]);
  });

  it("leaves the tree it was given alone", () => {
    const before = JSON.stringify(tree);
    view({ sort: { key: "size", desc: true } });
    moveTargets(folders, []);
    expect(JSON.stringify(tree)).toBe(before);
  });
});

it("counts files and apps per filter", () => {
  expect(filterCounts(files, apps)).toEqual({ all: 7, app: 2, image: 1, video: 1, pdf: 1, other: 2, unused: 5 });
  // Used only in another project is still used.
  const elsewhere = app(3, null, "Shared", { used_by: { documents: [], pages: [], tasks: [], elsewhere: 1 } });
  expect(filterCounts([], [elsewhere]).unused).toBe(0);
});

describe("moveTargets", () => {
  const open = (moving: number[]) =>
    moveTargets(folders, moving).filter((t) => !t.disabled).map((t) => `${" ".repeat(t.depth)}${t.name}`);

  it("lets a file into a document's folder but not into Documents itself", () => {
    expect(open([])).toEqual(["Top level", "  &9 Checkout", "  &12 Later", " pay", "  slips"]);
  });

  it("keeps a folder out of itself and out of locked folders", () => {
    expect(open([1])).toEqual(["Top level"]);
    expect(open([2])).toEqual(["Top level", " pay"]);
  });
});

it("keeps apps out of the folders of documents", () => {
  const open = moveTargets(folders, [], true).filter((t) => !t.disabled).map((t) => t.name);
  expect(open).toEqual(["Top level", "pay", "slips"]);
});

it("writes the block that shows an app in a page", () => {
  expect(appSnippet({ id: 12 })).toBe('```app\n{"src":"/app/12","height":480}\n```');
});

it("says what a place holds, leaving out what there is none of", () => {
  expect([contentsLabel(0, 0), contentsLabel(1, 0), contentsLabel(0, 1), contentsLabel(2, 3)]).toEqual(
    ["0 files", "1 file", "1 app", "2 files, 3 apps"],
  );
});

describe("documentSnippet", () => {
  it("is an image line for an image, with nothing in the alt text that ends it", () => {
    expect(documentSnippet({ ...files[4], name: "log[in].v2.png" })).toBe("![log in .v2](/file/5.txt)");
  });

  it("is a file card for anything else", () => {
    expect(documentSnippet(files[0])).toBe(
      '```file\n{"src":"/file/1.txt","name":"readme.txt","size_bytes":1,"mime":"text/plain"}\n```',
    );
  });
});

it("takes the extension off a name", () => {
  expect(["a.tar.gz", ".env", "plain"].map(fileStem)).toEqual(["a.tar", ".env", "plain"]);
});

it("runs a few at a time, and all of them", async () => {
  let running = 0;
  let most = 0;
  const done: number[] = [];
  await inBatches([1, 2, 3, 4, 5], 2, async (n) => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 1));
    running--;
    done.push(n);
  });
  expect(most).toBe(2);
  expect(done.sort()).toEqual([1, 2, 3, 4, 5]);
  await inBatches([], 2, async () => { throw new Error("nothing to run"); });
});
