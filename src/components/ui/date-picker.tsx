import { useEffect, useRef, useState, type ReactNode } from "react";
import dayjs, { type Dayjs } from "dayjs";
import {
  Calendar,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  CalendarX,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Sofa,
  Sun,
  Sunrise,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverRow,
  PopoverRows,
  PopoverSeparator,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** 0 is Sunday. Planning, statistics, and the pickers have to agree. */
const WEEK_START = 0;
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const FORMAT = "YYYY-MM-DD";

const startOfWeek = (date: Dayjs) => date.subtract((date.day() - WEEK_START + 7) % 7, "day");

interface QuickDay {
  label: string;
  icon: LucideIcon;
  date: Dayjs;
  value: string;
}

/** Also for the due date menu of a task */
export function quickDays(today = dayjs()): QuickDay[] {
  const day = (label: string, icon: LucideIcon, add: number, format: string): QuickDay => {
    const date = today.add(add, "day");
    return { label, icon, date, value: date.format(format) };
  };
  return [
    day("Today", Sun, 0, "ddd"),
    day("Tomorrow", Sunrise, 1, "ddd"),
    // The coming Saturday, or today when it is one
    day("Weekend", Sofa, (6 - today.day() + 7) % 7, "ddd"),
    day("Next Monday", CalendarDays, (8 - today.day()) % 7 || 7, "MMM D"),
    day("Next week", CalendarPlus, 7, "MMM D"),
    day("In 2 weeks", CalendarClock, 14, "MMM D"),
  ];
}

/** Arrow keys move the day, Home and End go to the ends of the week, Page Up and Down change the month. */
function Month({ value, onSelect }: { value: string | null; onSelect: (date: string) => void }) {
  const [active, setActive] = useState(() => (value ? dayjs(value) : dayjs()));
  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [active]);

  const first = startOfWeek(active.startOf("month"));
  // Always six weeks, so the buttons above stay where they are
  const days = Array.from({ length: 42 }, (_, i) => first.add(i, "day"));
  const today = dayjs();

  const onKeyDown = (e: React.KeyboardEvent) => {
    const next = {
      ArrowLeft: () => active.subtract(1, "day"),
      ArrowRight: () => active.add(1, "day"),
      ArrowUp: () => active.subtract(7, "day"),
      ArrowDown: () => active.add(7, "day"),
      Home: () => startOfWeek(active),
      End: () => startOfWeek(active).add(6, "day"),
      PageUp: () => active.subtract(1, "month"),
      PageDown: () => active.add(1, "month"),
    }[e.key];
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    moved.current = true;
    setActive(next());
  };

  const step = (by: number, label: string, icon: ReactNode) => (
    <button
      type="button"
      aria-label={label}
      onClick={() => setActive(active.add(by, "month"))}
      className="grid size-7 place-items-center rounded-full bg-track text-ink-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4"
    >
      {icon}
    </button>
  );

  return (
    <div className="w-[252px] shrink-0">
      <div className="mb-1 flex h-9 items-center gap-1.5 pl-2">
        <button
          type="button"
          onClick={() => setActive(dayjs())}
          aria-label={`${active.format("MMMM YYYY")}, go to this month`}
          className="mr-auto rounded-md font-display text-[17px] font-semibold outline-none hover:text-blue-ink focus-visible:ring-2 focus-visible:ring-ring"
        >
          {active.format("MMMM YYYY")}
        </button>
        {step(-1, "Previous month", <ChevronLeft />)}
        {step(1, "Next month", <ChevronRight />)}
      </div>
      <div ref={grid} role="grid" aria-label={active.format("MMMM YYYY")} onKeyDown={onKeyDown}>
        <div role="row" className="grid grid-cols-7">
          {WEEKDAYS.map((d) => (
            <span key={d} role="columnheader" className="grid h-6 place-items-center text-[11px] font-semibold text-muted-foreground">
              {d}
            </span>
          ))}
        </div>
        {[0, 1, 2, 3, 4, 5].map((week) => (
          <div key={week} role="row" className="grid grid-cols-7">
            {days.slice(week * 7, week * 7 + 7).map((date) => {
              const key = date.format(FORMAT);
              const isSelected = key === value;
              const isToday = date.isSame(today, "day");
              return (
                <span key={key} role="gridcell" aria-selected={isSelected}>
                  <button
                    type="button"
                    tabIndex={date.isSame(active, "day") ? 0 : -1}
                    aria-label={date.format("dddd, MMMM D, YYYY")}
                    aria-current={isToday ? "date" : undefined}
                    onClick={() => onSelect(key)}
                    className={cn(
                      "press grid size-9 place-items-center rounded-[11px] text-[13px] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card",
                      isSelected
                        ? "bg-lead elev-blue font-semibold text-white"
                        : isToday
                          ? "bg-blue-soft font-semibold text-blue-ink"
                          : cn("hover:bg-track", date.isSame(active, "month") ? "text-foreground" : "text-muted-foreground/70"),
                    )}
                  >
                    {date.date()}
                  </button>
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Quick days and the month. Put it in a popover, or as the `panel` of a menu item. */
export function DatePanel({
  value,
  onSelect,
  clearable = true,
}: {
  value: string | null;
  /** Null for "No date" */
  onSelect: (date: string | null) => void;
  clearable?: boolean;
}) {
  // No room beside the month: the quick days are chips above it
  const [narrow] = useState(() => window.innerWidth < 500);
  const days = quickDays();
  if (narrow) {
    const chip =
      "press h-7 rounded-full bg-well px-2.5 text-xs font-medium text-ink-2 outline-none hover:bg-track focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-blue-soft aria-pressed:text-blue-ink";
    return (
      <div data-slot="date-panel" className="p-1">
        <div className="mb-2 flex max-w-[252px] flex-wrap gap-1.5">
          {days.map((d) => {
            const key = d.date.format(FORMAT);
            return (
              <button key={d.label} type="button" aria-pressed={key === value} className={chip} onClick={() => onSelect(key)}>
                {d.label}
              </button>
            );
          })}
          {clearable && (
            <button data-no-date="" type="button" className={chip} onClick={() => onSelect(null)}>No date</button>
          )}
        </div>
        <Month value={value} onSelect={onSelect} />
      </div>
    );
  }
  return (
    <div data-slot="date-panel" className="flex">
      <PopoverRows className="w-[188px]">
        {days.map((d) => {
          const key = d.date.format(FORMAT);
          return (
            <PopoverRow
              key={d.label}
              icon={d.icon}
              value={d.value}
              checked={value === null ? undefined : key === value}
              onClick={() => onSelect(key)}
            >
              {d.label}
            </PopoverRow>
          );
        })}
        {clearable && (
          <div data-no-date="">
            <PopoverSeparator />
            <PopoverRow icon={CalendarX} onClick={() => onSelect(null)}>No date</PopoverRow>
          </div>
        )}
      </PopoverRows>
      <span aria-hidden className="mx-1.5 w-px bg-border" />
      <div className="px-1 pb-1">
        <Month value={value} onSelect={onSelect} />
      </div>
    </div>
  );
}

const SIZES = {
  xs: "h-6 rounded-lg px-1.5 text-[11px] gap-1 [&_svg]:size-3",
  sm: "h-7 rounded-lg px-2 text-xs gap-1.5 [&_svg]:size-3.5",
  default: "h-8 rounded-xl px-2.5 text-[13px] gap-1.5 [&_svg]:size-3.5",
};

/**
 * A picker with its field: icon, what is set, a real x that clears, and an arrow. In a low
 * window, with no room above or below the field, the picker goes to the middle.
 */
export function PickerPopover({
  icon,
  text,
  placeholder,
  onClear,
  clearLabel,
  size = "default",
  className,
  height,
  autoFocus,
  children,
  ...control
}: {
  icon: ReactNode;
  /** What is set, or null */
  text: string | null;
  placeholder: string;
  onClear?: () => void;
  clearLabel?: string;
  size?: keyof typeof SIZES;
  className?: string;
  /** How much the picker needs */
  height: number;
  /** Selector of what gets the focus, when it isn't the first */
  autoFocus?: string;
  children: (close: () => void) => ReactNode;
  id?: string;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [centered, setCentered] = useState(false);
  const field = useRef<HTMLSpanElement>(null);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          const { top, bottom } = field.current!.getBoundingClientRect();
          setCentered(Math.max(top, window.innerHeight - bottom) < height + 14);
        }
        setOpen(next);
      }}
    >
      <PopoverAnchor asChild>
        <span
          ref={field}
          className={cn(
            "relative inline-flex min-w-0 items-center border border-input bg-card transition-[border-color,box-shadow,background-color] has-[[data-open]:focus-visible]:border-ring has-[[data-open]:focus-visible]:ring-1 has-[[data-open]:focus-visible]:ring-ring",
            open && "border-ring ring-1 ring-ring",
            control["aria-invalid"] && "border-destructive ring-1 ring-destructive",
            control.disabled && "opacity-50",
            SIZES[size],
            className,
          )}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              data-open=""
              {...control}
              className={cn(
                // Its whole field can be clicked
                "flex min-w-0 flex-1 items-center gap-[inherit] text-left outline-none after:absolute after:inset-0 active:scale-100",
                !text && "text-muted-foreground",
              )}
            >
              <span className="shrink-0 text-ink-2">{icon}</span>
              <span className="min-w-0 truncate">{text ?? placeholder}</span>
            </button>
          </PopoverTrigger>
          {onClear && text !== null && (
            <button
              type="button"
              aria-label={clearLabel ?? "Clear"}
              onClick={onClear}
              className="relative z-[1] grid size-4 shrink-0 place-items-center rounded-full text-ink-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X />
            </button>
          )}
          {size === "default" && (
            <ChevronDown
              aria-hidden
              className={cn("ml-auto shrink-0 text-ink-2 transition-transform duration-200 ease-out-quint", open && "rotate-180")}
            />
          )}
        </span>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className={cn("w-auto p-1.5", centered && "popup-centered")}
        onOpenAutoFocus={(e) => {
          if (!autoFocus) return;
          e.preventDefault();
          (e.currentTarget as HTMLElement).querySelector<HTMLElement>(autoFocus)?.focus();
        }}
      >
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

export function formatDay(date: string): string {
  const day = dayjs(date);
  const today = dayjs();
  if (day.isSame(today, "day")) return "Today";
  if (day.isSame(today.add(1, "day"), "day")) return "Tomorrow";
  return day.format(day.isSame(today, "year") ? "ddd, MMM D" : "MMM D, YYYY");
}

interface DatePickerProps {
  value: string | null | undefined;
  onChange: (date: string | null) => void;
  placeholder?: string;
  className?: string;
  size?: keyof typeof SIZES;
  clearable?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}

export function DatePicker({
  value,
  onChange,
  placeholder = "Pick a date",
  clearable = true,
  ...field
}: DatePickerProps) {
  const date = value || null;
  return (
    <PickerPopover
      {...field}
      icon={<Calendar />}
      text={date && formatDay(date)}
      placeholder={placeholder}
      onClear={clearable ? () => onChange(null) : undefined}
      clearLabel="Clear the date"
      height={window.innerWidth < 500 ? 420 : 300}
      autoFocus='[role="gridcell"] [tabindex="0"]'
    >
      {(close) => (
        <DatePanel
          value={date}
          clearable={clearable}
          onSelect={(next) => {
            onChange(next);
            close();
          }}
        />
      )}
    </PickerPopover>
  );
}
