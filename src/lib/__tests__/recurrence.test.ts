import { describe, expect, it } from "vitest";
import { getNextInstance } from "../recurrence";

const DAILY = "RRULE:FREQ=DAILY";
const WEEKLY = "RRULE:FREQ=WEEKLY";
const WEEKDAYS = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
const MONTHLY = "RRULE:FREQ=MONTHLY";

const next = (rule: string, due: string, today: string) => getNextInstance(rule, due, today)?.dueDate;

// 2026-06-01 is a Monday.
describe("getNextInstance", () => {
  it("moves a daily task completed today to tomorrow", () => {
    expect(next(DAILY, "2026-06-01", "2026-06-01")).toBe("2026-06-02");
  });

  it("never plans an overdue daily task for today or the past", () => {
    expect(next(DAILY, "2026-05-20", "2026-06-01")).toBe("2026-06-02");
  });

  it("keeps the weekday of a weekly task completed late", () => {
    expect(next(WEEKLY, "2026-06-01", "2026-06-03")).toBe("2026-06-08");
    expect(next(WEEKLY, "2026-06-01", "2026-06-08")).toBe("2026-06-15");
  });

  it("skips the weekend for weekdays", () => {
    expect(next(WEEKDAYS, "2026-06-05", "2026-06-05")).toBe("2026-06-08");
    expect(next(WEEKDAYS, "2026-06-04", "2026-06-06")).toBe("2026-06-08");
    expect(next(WEEKDAYS, "2026-06-02", "2026-06-02")).toBe("2026-06-03");
  });

  it("continues from the due date when completed early", () => {
    expect(next(DAILY, "2026-06-05", "2026-06-01")).toBe("2026-06-06");
    expect(next(WEEKLY, "2026-06-05", "2026-06-01")).toBe("2026-06-12");
    expect(next(MONTHLY, "2026-06-15", "2026-06-01")).toBe("2026-07-15");
  });

  it("uses the last day in short months and returns to the 31st", () => {
    const dates: string[] = [];
    let task = { dueDate: "2027-12-31", rule: MONTHLY };
    for (let i = 0; i < 4; i++) {
      task = getNextInstance(task.rule, task.dueDate, task.dueDate)!;
      dates.push(task.dueDate);
    }
    expect(dates).toEqual(["2028-01-31", "2028-02-29", "2028-03-31", "2028-04-30"]);
  });

  it("follows a monthly task that was moved to another day", () => {
    const { rule } = getNextInstance(MONTHLY, "2026-01-31", "2026-01-31")!;
    expect(getNextInstance(rule, "2026-02-10", "2026-02-10")).toEqual({
      dueDate: "2026-03-10",
      rule: MONTHLY,
    });
  });
});
