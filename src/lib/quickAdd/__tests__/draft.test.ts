// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { DRAFT_KEY, draftAge, isEmptyDraft, joinNotes, loadDraft, newDraft, splitPasted, storeDraft } from "../draft";
import { noteText } from "../note";

const NOW = Date.parse("2027-01-05T10:00:00Z");
const written = (minutesAgo: number) => ({
  ...newDraft(),
  line: "rapat",
  editedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
});
const EMPTY_LINES = JSON.stringify([{ type: "paragraph", content: [] }, { type: "paragraph", content: [] }]);

beforeEach(() => localStorage.clear());

describe("keeping a draft", () => {
  it("comes back with everything after a restart", () => {
    const draft = {
      ...written(3),
      ignored: ["besok"],
      picked: { priority: "high" as const },
      note: splitPasted("a\nb").note,
      files: [{ id: "1", name: "a.png", size: 5, type: "image/png" }],
      destination: "page" as const,
      source: "pasted" as const,
    };
    storeDraft(draft);
    expect(loadDraft()).toEqual(draft);
  });

  it("leaves nothing behind once it is empty again", () => {
    storeDraft(written(0));
    storeDraft({ ...newDraft(), line: "  ", note: EMPTY_LINES });
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it.each(["{broken", "null", "[]", '"text"', '{"line":5}'])("starts new when it can't be read: %s", (saved) => {
    localStorage.setItem(DRAFT_KEY, saved);
    expect(loadDraft()).toEqual(newDraft());
  });

  it("counts files and picked values as something to keep", () => {
    expect(isEmptyDraft({ ...newDraft(), picked: { projectId: "p" } })).toBe(false);
    expect(isEmptyDraft({ ...newDraft(), files: [{ id: "1", name: "a", size: 1, type: "" }] })).toBe(false);
    expect(isEmptyDraft({ ...newDraft(), destination: "task" })).toBe(true);
  });
});

it("says how old a draft is, but not in the first minute", () => {
  expect(draftAge(written(0.9), NOW)).toBeNull();
  expect(draftAge(written(1.5), NOW)).toBe("From 1 minute ago");
  expect(draftAge(written(12), NOW)).toBe("From 12 minutes ago");
  expect(draftAge(written(125), NOW)).toBe("From 2 hours ago");
  expect(draftAge(written(60 * 24 * 3), NOW)).toBe("From 3 days ago");
  expect(draftAge({ ...written(12), line: "" }, NOW)).toBeNull();
});

describe("pasting text", () => {
  it("keeps one line as it is, also with a line break after it", () => {
    expect(splitPasted("https://laravel.com/docs \n")).toEqual({ title: "https://laravel.com/docs", note: null });
  });

  it("makes a title and a note of more lines", () => {
    const { title, note } = splitPasted("rapat eoffice\r\n\r\npak dedi\r\n\r\ncek biaya");
    expect(title).toBe("rapat eoffice");
    expect(noteText(note)).toBe("pak dedi\ncek biaya");
    expect(JSON.parse(note!)).toHaveLength(3);
  });

  it("loses no word of a very long first line", () => {
    const long = "kata ".repeat(60).trim();
    const { title, note } = splitPasted(`${long}\nakhir`);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.endsWith("kata")).toBe(true);
    expect(noteText(note)).toBe(`${long}\nakhir`);
  });

  it("goes below a note that is there already", () => {
    const note = splitPasted("t\nold").note;
    const added = splitPasted("t\nnew").note!;
    expect(noteText(joinNotes(note, added))).toBe("old\nnew");
    expect(joinNotes(EMPTY_LINES, added)).toBe(added);
  });
});
