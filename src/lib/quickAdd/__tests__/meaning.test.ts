import { describe, expect, it } from "vitest";
import { EMPTY_DRAFT, readDraft } from "../meaning";
import type { Draft } from "../types";

const PROJECTS = [
  { id: "office", name: "E-Office" },
  { id: "kopi", name: "Kopi Shop" },
];
const LINE = "cek server besok jam 9 @eoffice !tinggi";

const read = (draft: Partial<Draft>) =>
  readDraft({ ...EMPTY_DRAFT, ...draft }, PROJECTS, new Date("2026-06-03T10:00:00")).meaning;

describe("readDraft", () => {
  it("takes everything from the line", () => {
    expect(read({ line: LINE })).toEqual({
      title: "cek server",
      date: "2026-06-04",
      time: "09:00",
      repeat: null,
      priority: "high",
      projectId: "office",
      destination: "task",
    });
  });

  it("lets picked values win over the line", () => {
    const date = { date: "2026-07-01", time: null, repeat: "RRULE:FREQ=DAILY" };
    expect(read({ line: LINE, picked: { date, priority: "low", projectId: "kopi" } })).toMatchObject({
      ...date,
      title: "cek server",
      priority: "low",
      projectId: "kopi",
    });
  });

  it("gives the words back to the title when none is picked", () => {
    expect(read({ line: LINE, picked: { date: null } })).toMatchObject({
      title: "cek server besok jam 9",
      date: null,
      time: null,
      projectId: "office",
    });
    // Also the time that stands apart from its day
    expect(read({ line: "besok rapat jam 9", picked: { date: null } }).title).toBe("besok rapat jam 9");
    expect(read({ line: LINE, picked: { date: null, priority: null, projectId: null } })).toEqual({
      title: LINE,
      date: null,
      time: null,
      repeat: null,
      priority: null,
      projectId: null,
      destination: "shelf",
    });
  });

  it.each<[string, Partial<Draft>, string]>([
    ["nothing", { line: "tanya vendor" }, "shelf"],
    ["an unknown project", { line: "tanya @budi" }, "shelf"],
    ["a day", { line: "tanya besok" }, "task"],
    ["a project", { line: "tanya @eoffice" }, "task"],
    ["a priority", { line: "tanya !low" }, "task"],
    ["a picked project", { line: "tanya", picked: { projectId: "kopi" } }, "task"],
    ["the Shelf chosen", { line: LINE, destination: "shelf" }, "shelf"],
    ["a task chosen", { line: "tanya", destination: "task" }, "task"],
    ["a page in a project", { line: "tanya @eoffice", destination: "page" }, "page"],
    ["a page without a project", { line: "tanya", destination: "page" }, "shelf"],
    ["a page with only a day", { line: "tanya besok", destination: "page" }, "task"],
  ])("goes to the right place with %s", (_, draft, destination) => {
    expect(read(draft).destination).toBe(destination);
  });

  it("forgets a picked project that is gone, once the projects are loaded", () => {
    const picked = { projectId: "deleted" };
    expect(read({ line: "tanya @eoffice", picked }).projectId).toBe("office");
    expect(read({ line: "tanya", picked })).toMatchObject({ projectId: null, destination: "shelf" });
    expect(readDraft({ ...EMPTY_DRAFT, line: "tanya", picked }, []).meaning).toMatchObject({
      projectId: "deleted",
      destination: "task",
    });
  });

  it("reads an empty draft", () => {
    expect(read({})).toMatchObject({ title: "", destination: "shelf" });
  });
});
