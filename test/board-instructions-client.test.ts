import { describe, expect, it } from "vitest";
import { oneLine, shownInstructions } from "../client/src/lib/boardInstructions.js";

const board = (id: number, instructions = "", is_general = false) => ({ id, instructions, is_general });

describe("shownInstructions", () => {
  // General is not always leftmost: modules can be moved.
  const modules = [board(2, "two"), board(1, "all", true), board(3), board(4, "four")];
  const ids = (selected: number | null, canEdit = true, from = modules) =>
    shownInstructions(from, selected, canEdit).map((m) => m.id);

  it("shows every written one on General and on All, General's first", () => {
    expect(ids(1)).toEqual([1, 2, 4]);
    expect(ids(null)).toEqual([1, 2, 4]);
  });

  it("shows General's and the board's own elsewhere", () => {
    expect(ids(2)).toEqual([1, 2]);
  });

  it("offers an empty one only on its own board, and only to an editor", () => {
    expect(ids(3)).toEqual([1, 3]);
    expect(ids(3, false)).toEqual([1]);
    const blank = [board(1, "", true), board(2)];
    expect(ids(1, true, blank)).toEqual([1]);
    expect(ids(null, true, blank)).toEqual([1]);
    expect(ids(2, true, blank)).toEqual([2]);
    expect(ids(1, false, blank)).toEqual([]);
  });
});

describe("oneLine", () => {
  it("gives the first line with text and counts the rest", () => {
    expect(oneLine("one")).toEqual({ first: "one", more: 0 });
    expect(oneLine("\n  one\n\ntwo\n three\n")).toEqual({ first: "one", more: 2 });
    expect(oneLine("")).toEqual({ first: "", more: 0 });
  });
});
