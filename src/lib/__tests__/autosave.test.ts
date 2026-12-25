import { beforeEach, expect, it, vi } from "vitest";
import {
  cancelAutosave,
  flushAllAutosaves,
  flushAutosave,
  hasPendingAutosave,
  scheduleAutosave,
} from "../autosave";

let n = 0;
let key = "";
beforeEach(() => {
  vi.useFakeTimers();
  key = `test:${n++}`;
});

it("saves only the newest value, once, after the delay", async () => {
  const save = vi.fn(async () => {});
  scheduleAutosave(key, () => "a", save, 100);
  scheduleAutosave(key, () => "ab", save, 100);
  await vi.advanceTimersByTimeAsync(99);
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(save.mock.calls).toEqual([["ab"]]);
  expect(hasPendingAutosave(key)).toBe(false);
});

it("saves an edit made during a save, after it and never at the same time", async () => {
  const order: string[] = [];
  const save = async (value: string) => {
    order.push(`start ${value}`);
    await new Promise((r) => setTimeout(r, 50));
    order.push(`end ${value}`);
  };
  scheduleAutosave(key, () => "a", save, 0);
  await vi.advanceTimersByTimeAsync(10);
  scheduleAutosave(key, () => "b", save, 0);
  await vi.advanceTimersByTimeAsync(200);
  expect(order).toEqual(["start a", "end a", "start b", "end b"]);
});

it("keeps the value after a failure so it can be retried", async () => {
  const save = vi.fn<(v: string) => Promise<void>>().mockRejectedValueOnce("offline").mockResolvedValue();
  scheduleAutosave(key, () => "a", save, 0);
  await vi.advanceTimersByTimeAsync(0);
  expect(hasPendingAutosave(key)).toBe(true);
  expect(await flushAllAutosaves()).toBe(true);
  expect(save.mock.calls).toEqual([["a"], ["a"]]);
});

it("prefers a newer edit over the value that failed", async () => {
  const save = vi.fn(async (value: string) => {
    await new Promise((r) => setTimeout(r, 10));
    if (value === "a") throw new Error("offline");
  });
  scheduleAutosave(key, () => "a", save, 0);
  await vi.advanceTimersByTimeAsync(5);
  scheduleAutosave(key, () => "b", save, 1000);
  await vi.advanceTimersByTimeAsync(10);
  const done = flushAutosave(key);
  await vi.advanceTimersByTimeAsync(20);
  await done;
  expect(save.mock.calls).toEqual([["a"], ["b"]]);
});

it("does not bring back a value that was cancelled while its save failed", async () => {
  const save = async () => {
    await new Promise((r) => setTimeout(r, 10));
    throw new Error("row was deleted");
  };
  scheduleAutosave(key, () => "a", save, 0);
  await vi.advanceTimersByTimeAsync(5);
  cancelAutosave(key);
  await vi.advanceTimersByTimeAsync(20);
  expect(hasPendingAutosave(key)).toBe(false);
});

it("does not save after a cancel", async () => {
  const save = vi.fn(async () => {});
  scheduleAutosave(key, () => "a", save, 10);
  cancelAutosave(key);
  await vi.advanceTimersByTimeAsync(50);
  expect(save).not.toHaveBeenCalled();
});
