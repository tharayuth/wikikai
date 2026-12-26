import { describe, expect, it } from "vitest";
import type { FileFolder, ProjectFile } from "../client/src/store/api.js";
import {
  browseFiles,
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
  used_by: { documents: [], pages: [], tasks: [] },
  ...extra,
});

const used = { documents: [9], pages: [90], tasks: [] };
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
const tree = { folders, files };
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
    expect(top.folders.map((f) => [f.name, f.count, f.bytes])).toEqual([["Documents", 1, 5], ["pay", 3, 9]]);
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

  it("leaves the tree it was given alone", () => {
    const before = JSON.stringify(tree);
    view({ sort: { key: "size", desc: true } });
    moveTargets(folders, []);
    expect(JSON.stringify(tree)).toBe(before);
  });
});

it("counts files per filter", () => {
  expect(filterCounts(files)).toEqual({ all: 5, image: 1, video: 1, pdf: 1, other: 2, unused: 4 });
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
