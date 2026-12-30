import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskRow } from "@/types/db";

const queries = vi.hoisted(() => ({
  getTasksForDate: vi.fn(),
  setDueDate: vi.fn(),
}));
vi.mock("@/db/queries/planning", () => queries);
vi.mock("@/db/queries/tasks", () => ({}));
vi.mock("@/lib/taskActions", () => ({ saveNotes: vi.fn() }));
vi.mock("@/lib/taskChanges", () => ({ tickTask: vi.fn(), countTasks: vi.fn(), undoAction: vi.fn() }));
vi.mock("@/lib/dataEvents", () => ({ emitDataChanged: vi.fn() }));
vi.mock("@/lib/errors", () => ({ toastError: vi.fn() }));

import { sortOrdersFor, usePlanningStore } from "../planningStore";

const DAY = "2030-01-10";
const task = (id: string, due_date: string | null = DAY) =>
  ({ id, due_date, status: "todo", parent_id: null, sort_order: 0 }) as TaskRow;
const ids = () => usePlanningStore.getState().tasks?.map((t) => t.id);

describe("planning store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queries.setDueDate.mockResolvedValue(undefined);
    usePlanningStore.setState({ selectedDate: DAY, tasks: [task("a")], pool: [task("b", null)] });
  });

  it("ignores the answer for a date that is no longer selected", async () => {
    let answerFirst!: (tasks: TaskRow[]) => void;
    queries.getTasksForDate
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce([task("new")]);
    const first = usePlanningStore.getState().selectDate("2030-01-11");
    await usePlanningStore.getState().selectDate("2030-01-12");
    answerFirst([task("old")]);
    await first;
    expect(ids()).toEqual(["new"]);
  });

  it("schedules a task once when it is clicked twice", async () => {
    const { scheduleTask } = usePlanningStore.getState();
    queries.getTasksForDate.mockResolvedValue([task("a"), task("b")]);
    const both = Promise.all([scheduleTask("b", DAY), scheduleTask("b", DAY)]);
    expect(ids()).toEqual(["a", "b"]);
    expect(usePlanningStore.getState().pool).toEqual([]);
    await both;
  });

  it("keeps a task that is moved to the day it is already on", async () => {
    queries.getTasksForDate.mockResolvedValue([task("a")]);
    const moved = usePlanningStore.getState().scheduleTask("a", DAY);
    expect(ids()).toEqual(["a"]);
    expect(await moved).toBe(true);
  });

  it("puts a task back when moving it fails", async () => {
    queries.setDueDate.mockRejectedValue(new Error("disk full"));
    queries.getTasksForDate.mockRejectedValue(new Error("disk full"));
    const moved = usePlanningStore.getState().scheduleTask("a", "2030-02-01");
    expect(ids()).toEqual([]);
    expect(await moved).toBe(false);
    expect(ids()).toEqual(["a"]);
  });
});

describe("sortOrdersFor", () => {
  it("keeps the new order when tasks share a sort order", () => {
    const orders = sortOrdersFor([
      { id: "c", sort_order: 5 },
      { id: "a", sort_order: 0 },
      { id: "b", sort_order: 0 },
    ]);
    expect(orders).toEqual([
      { id: "c", sort_order: 0 },
      { id: "a", sort_order: 1 },
      { id: "b", sort_order: 5 },
    ]);
  });
});
