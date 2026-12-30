import { describe, expect, it } from "vitest";
import { parseTime } from "../time";

describe("parseTime", () => {
  it.each([
    ["9", "09:00"],
    ["930", "09:30"],
    ["9:30", "09:30"],
    ["14.15", "14:15"],
    ["1415", "14:15"],
    [" 23:59 ", "23:59"],
    ["0", "00:00"],
  ])("reads %j", (text, time) => expect(parseTime(text)).toBe(time));

  it.each(["", "24", "2460", "9:3", "9:60", "noon", "12345"])("refuses %j", (text) =>
    expect(parseTime(text)).toBeNull(),
  );
});
