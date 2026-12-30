import { RRule } from "rrule";
import dayjs from "dayjs";
import { today } from "@/lib/dateUtils";

const PLAIN_MONTHLY = "RRULE:FREQ=MONTHLY";

// "The 31st, or the last day of a shorter month" written as a standard rule:
// the last existing day out of 28..31.
const MONTH_END = /^RRULE:FREQ=MONTHLY;BYMONTHDAY=28(?:,29)?(?:,30)?(?:,31)?;BYSETPOS=-1$/;

function monthEndDay(rule: string): number | null {
  if (!MONTH_END.test(rule)) return null;
  return Number(/BYMONTHDAY=[\d,]*?(\d+);/.exec(rule)![1]);
}

/** The day a rule repeats on, without the detail that `getNextInstance` adds. */
export function toPreset(rule: string): string {
  return monthEndDay(rule) === null ? rule : PLAIN_MONTHLY;
}

export function describeRRule(rruleStr: string): string {
  try {
    return RRule.fromString(rruleStr).toText();
  } catch {
    return "Custom repeat";
  }
}

function nextMonthly(rule: string, dueDate: string, after: string) {
  const due = dayjs(dueDate);
  const kept = monthEndDay(rule);
  // The kept day counts only while the task still sits on it. After the user
  // moves the task to another day, that day is the new rhythm.
  const day = kept !== null && due.date() === Math.min(kept, due.daysInMonth()) ? kept : due.date();

  for (let months = 1; ; months++) {
    const month = due.startOf("month").add(months, "month");
    const next = month.date(Math.min(day, month.daysInMonth())).format("YYYY-MM-DD");
    if (next <= after) continue;
    const days = [28, 29, 30, 31].filter((d) => d <= day);
    return {
      dueDate: next,
      rule: day > 28 ? `${PLAIN_MONTHLY};BYMONTHDAY=${days.join()};BYSETPOS=-1` : PLAIN_MONTHLY,
    };
  }
}

/**
 * The next time a repeating task is due, after both its due date and today.
 * All dates are local calendar days (YYYY-MM-DD). The returned rule can differ
 * from the given one: it remembers "the 31st" across shorter months.
 */
export function getNextInstance(
  rule: string,
  dueDate: string,
  todayDate = today(),
): { dueDate: string; rule: string } | null {
  const after = dueDate > todayDate ? dueDate : todayDate;
  if (rule === PLAIN_MONTHLY || MONTH_END.test(rule)) return nextMonthly(rule, dueDate, after);

  // rrule works on UTC days, so a calendar day is its UTC midnight.
  const utcDay = (date: string) => new Date(`${date}T00:00:00Z`);
  // The search starts at the end of the day, so a rule with a time can't give the same day again.
  const next = new RRule({ ...RRule.parseString(rule), dtstart: utcDay(dueDate) }).after(
    new Date(`${after}T23:59:59Z`),
  );
  return next && { dueDate: next.toISOString().slice(0, 10), rule };
}
