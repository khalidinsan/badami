import dayjs from "dayjs";
import { Ban, BriefcaseBusiness, Calendar, CalendarDays, Repeat } from "lucide-react";
import { Collapse } from "@/components/ui/motion";
import { PopoverRow, PopoverRows, PopoverSeparator } from "@/components/ui/popover";
import { describeRRule, toPreset } from "@/lib/recurrence";
import { cn } from "@/lib/utils";
import type { TaskRow } from "@/types/db";
import { PropertyRow, ValuePopover } from "./PropertyRow";

const DAILY = "RRULE:FREQ=DAILY";
const WEEKLY = "RRULE:FREQ=WEEKLY";
const WEEKDAYS = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
const MONTHLY = "RRULE:FREQ=MONTHLY";
/** Sunday first, as everywhere in the app */
const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

const dayName = (index: number, format: string) => dayjs().day(index).format(format);
const ordinal = (n: number) => {
  const end =
    n % 10 === 1 && n !== 11
      ? "st"
      : n % 10 === 2 && n !== 12
        ? "nd"
        : n % 10 === 3 && n !== 13
          ? "rd"
          : "th";
  return `${n}${end}`;
};

/** The days of a weekly rule, or null for any other rule. Without days it is the day it is due. */
function weeklyDays(rule: string | null, dueDay: number): number[] | null {
  if (rule === WEEKLY) return [dueDay];
  if (rule === WEEKDAYS) return null;
  const days = /^RRULE:FREQ=WEEKLY;BYDAY=([A-Z]{2}(?:,[A-Z]{2})*)$/
    .exec(rule ?? "")?.[1]
    .split(",")
    .map((d) => DAYS.indexOf(d));
  return days && !days.includes(-1) ? days.sort((a, b) => a - b) : null;
}

function read(rule: string | null, dueDate: string | null) {
  const due = dayjs(dueDate ?? undefined);
  const preset = rule && toPreset(rule);
  const days = weeklyDays(rule, due.day());
  const onDays = `on ${(days ?? [due.day()]).map((d) => dayName(d, "ddd")).join(", ")}`;
  const onDate = `on the ${ordinal(due.date())}`;
  const text = !rule
    ? "Doesn't repeat"
    : preset === DAILY
      ? "Every day"
      : preset === WEEKDAYS
        ? "Weekdays"
        : days
          ? `Every week ${onDays}`
          : preset === MONTHLY
            ? `Every month ${onDate}`
            : describeRRule(rule).replace(/^./, (c) => c.toUpperCase());
  const isCustom = !!rule && !days && ![DAILY, WEEKDAYS, MONTHLY].includes(preset!);
  return { due, preset, days, onDays, onDate, text, isCustom };
}

const upper = (text: string) => text.replace(/^./, (c) => c.toUpperCase());

function RepeatPanel({
  value,
  dueDate,
  onChange,
  onClose,
}: RecurrencePickerProps & { onClose: () => void }) {
  const { due, preset, days, onDays, onDate, text, isCustom } = read(value, dueDate);
  const choose = (rule: string | null) => {
    onChange(rule);
    onClose();
  };
  const toggleDay = (day: number) => {
    const next = days!.includes(day) ? days!.filter((d) => d !== day) : [...days!, day];
    // It has to repeat on some day
    if (next.length === 0) return;
    const names = DAYS.filter((_, i) => next.includes(i));
    // In the order of the preset, so all five are the same as "Weekdays"
    if (names[0] === "SU") names.push(names.shift()!);
    onChange(
      next.length === 1 && next[0] === due.day() ? WEEKLY : `${WEEKLY};BYDAY=${names.join()}`,
    );
  };
  return (
    <PopoverRows className="w-64">
      {isCustom && (
        <>
          <PopoverRow icon={Repeat} sub="Custom rule" checked onClick={onClose}>
            {text}
          </PopoverRow>
          <PopoverSeparator />
        </>
      )}
      <PopoverRow icon={Ban} checked={!value} onClick={() => choose(null)}>
        Doesn't repeat
      </PopoverRow>
      <PopoverSeparator />
      <PopoverRow icon={Repeat} checked={preset === DAILY} onClick={() => choose(DAILY)}>
        Every day
      </PopoverRow>
      <PopoverRow
        icon={BriefcaseBusiness}
        value="Mon to Fri"
        checked={preset === WEEKDAYS}
        onClick={() => choose(WEEKDAYS)}
      >
        Weekdays
      </PopoverRow>
      {/* Stays open, to choose the days */}
      <PopoverRow
        icon={Calendar}
        value={upper(onDays)}
        checked={!!days}
        onClick={() => !days && onChange(WEEKLY)}
      >
        Every week
      </PopoverRow>
      <Collapse open={!!days}>
        <div role="group" aria-label="Days" className="flex justify-between px-2.5 pt-1 pb-2">
          {DAYS.map((name, day) => {
            const on = !!days?.includes(day);
            return (
              <button
                key={name}
                type="button"
                aria-pressed={on}
                aria-label={dayName(day, "dddd")}
                onClick={() => toggleDay(day)}
                className={cn(
                  "press grid size-7 place-items-center rounded-full text-xs font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                  on ? "bg-primary text-white" : "bg-track text-ink-2 hover:text-foreground",
                )}
              >
                {name[0]}
              </button>
            );
          })}
        </div>
      </Collapse>
      <PopoverRow
        icon={CalendarDays}
        value={upper(onDate)}
        checked={preset === MONTHLY}
        onClick={() => choose(MONTHLY)}
      >
        Every month
      </PopoverRow>
    </PopoverRows>
  );
}

interface RecurrencePickerProps {
  value: string | null;
  dueDate: TaskRow["due_date"];
  onChange: (rule: string | null) => void;
}

export function RecurrencePicker(props: RecurrencePickerProps) {
  const { text } = read(props.value, props.dueDate);
  return (
    <PropertyRow icon={Repeat} label="Repeats">
      <ValuePopover
        label={`Repeats: ${text}`}
        isEmpty={!props.value}
        height={300}
        picker={(close) => <RepeatPanel {...props} onClose={close} />}
      >
        <span className="truncate">{text}</span>
      </ValuePopover>
    </PropertyRow>
  );
}
