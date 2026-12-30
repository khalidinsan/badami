import { useState } from "react";
import dayjs from "dayjs";
import { Clock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DatePicker, PickerPopover } from "@/components/ui/date-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PopoverLabel, PopoverRow, PopoverRows, PopoverSeparator } from "@/components/ui/popover";
import { parseTime } from "@/components/ui/time";
import { cn } from "@/lib/utils";

const two = (n: number) => String(n).padStart(2, "0");
const HOURS = Array.from({ length: 24 }, (_, i) => two(i));
const MINUTES = Array.from({ length: 12 }, (_, i) => two(i * 5));

function Numbers({
  label,
  numbers,
  value,
  onSelect,
}: {
  label: string;
  numbers: string[];
  value: string | undefined;
  onSelect: (number: string) => void;
}) {
  const at = Math.max(0, numbers.indexOf(value ?? ""));
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="grid grid-cols-6 gap-1"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 6, ArrowUp: -6 }[e.key];
        if (!step) return;
        e.preventDefault();
        e.stopPropagation();
        const buttons = e.currentTarget.querySelectorAll("button");
        const from = [...buttons].indexOf(e.target as HTMLButtonElement);
        buttons[(from + step + numbers.length) % numbers.length].focus();
      }}
    >
      {numbers.map((number, i) => (
        <button
          key={number}
          type="button"
          role="radio"
          aria-checked={number === value}
          aria-label={`${label} ${number}`}
          tabIndex={i === at ? 0 : -1}
          onClick={() => onSelect(number)}
          className="press h-[30px] rounded-[10px] bg-well text-[13px] tabular-nums outline-none hover:bg-blue-soft focus-visible:ring-2 focus-visible:ring-ring aria-checked:bg-lead aria-checked:elev-blue aria-checked:font-semibold aria-checked:text-white"
        >
          {number}
        </button>
      ))}
    </div>
  );
}

/** Type a time, or press an hour and a minute. Every change applies at once. */
export function TimePanel({
  value,
  onChange,
  onDone,
  clearable = true,
}: {
  /** "14:00" */
  value: string | null;
  onChange: (time: string | null) => void;
  /** After Enter, a minute, or "No time" */
  onDone?: () => void;
  clearable?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [hour, minute] = value ? value.split(":") : [];
  const wrong = draft !== null && draft !== "" && parseTime(draft) === null;
  const set = (time: string) => {
    setDraft(null);
    onChange(time);
  };
  return (
    <div data-slot="time-panel" className="w-[252px] p-1.5">
      <Field label="Time" hint="Type 9, 930, or 14:15" error={wrong ? "Type 9, 930, or 14:15" : undefined}>
        {(control) => (
          <Input
            {...control}
            autoFocus
            autoComplete="off"
            value={draft ?? value?.slice(0, 5) ?? ""}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setDraft(e.target.value);
              // "1" can still become "14:00", so short ones wait for Enter or leaving
              const time = parseTime(e.target.value);
              if (time && e.target.value.trim().length > 3) onChange(time);
            }}
            onBlur={() => {
              const time = draft === null ? null : parseTime(draft);
              if (time) set(time);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") return;
              e.stopPropagation();
              if (e.key !== "Enter") return;
              e.preventDefault();
              const time = draft === null ? value : parseTime(draft);
              if (!time) return;
              if (draft !== null) set(time);
              onDone?.();
            }}
          />
        )}
      </Field>
      <PopoverLabel className="px-0.5 pt-3 pb-1.5">Hour</PopoverLabel>
      <Numbers label="Hour" numbers={HOURS} value={hour} onSelect={(h) => set(`${h}:${minute ?? "00"}`)} />
      <PopoverLabel className="px-0.5 pt-3 pb-1.5">Minute</PopoverLabel>
      <Numbers
        label="Minute"
        numbers={MINUTES}
        value={minute}
        onSelect={(m) => {
          set(`${hour ?? "09"}:${m}`);
          onDone?.();
        }}
      />
      {clearable && (
        <>
          <PopoverSeparator className="mx-0 mt-3" />
          <PopoverRows>
            <PopoverRow
              icon={X}
              onClick={() => {
                setDraft(null);
                onChange(null);
                onDone?.();
              }}
            >
              No time
            </PopoverRow>
          </PopoverRows>
        </>
      )}
    </div>
  );
}

/** In place of `<input type="time">`. Always 24 hours. */
export function TimePicker({
  value,
  onChange,
  placeholder = "No time",
  clearable = true,
  ...field
}: {
  value: string | null | undefined;
  onChange: (time: string | null) => void;
  placeholder?: string;
  clearable?: boolean;
} & Pick<React.ComponentProps<typeof DatePicker>, "className" | "size" | "id" | "aria-label" | "aria-invalid" | "aria-describedby">) {
  const time = value || null;
  return (
    <PickerPopover
      {...field}
      icon={<Clock />}
      text={time && time.slice(0, 5)}
      placeholder={placeholder}
      onClear={clearable ? () => onChange(null) : undefined}
      clearLabel="Clear the time"
      height={430}
    >
      {(close) => <TimePanel value={time} onChange={onChange} onDone={close} clearable={clearable} />}
    </PickerPopover>
  );
}

/** One moment: date and time side by side, with its own button. Refuses the past unless `past`. */
export function DateTimeForm({
  submitLabel,
  onSubmit,
  onCancel,
  initialDate = dayjs().add(1, "day").format("YYYY-MM-DD"),
  initialTime = "09:00",
  past = false,
  className,
}: {
  submitLabel: string;
  onSubmit: (date: string, time: string) => void;
  onCancel: () => void;
  initialDate?: string;
  initialTime?: string;
  past?: boolean;
  className?: string;
}) {
  const [date, setDate] = useState(initialDate);
  const [time, setTime] = useState(initialTime);
  const isPast = !past && dayjs(`${date}T${time}`).isBefore(dayjs());
  return (
    <div className={cn("w-[276px] p-1.5", className)}>
      <div className="flex gap-2">
        <Field label="Date" className="flex-[3]">
          {(control) => (
            <DatePicker {...control} value={date} onChange={(d) => d && setDate(d)} clearable={false} className="h-9 w-full [&>svg]:hidden" />
          )}
        </Field>
        <Field label="Time" className="flex-[2]">
          {(control) => (
            <TimePicker
              {...control}
              aria-invalid={isPast || undefined}
              value={time}
              onChange={(t) => t && setTime(t)}
              clearable={false}
              className="h-9 w-full [&>svg]:hidden"
            />
          )}
        </Field>
      </div>
      {isPast && <p role="alert" className="pb-1 text-xs text-danger-ink">Choose a time in the future.</p>}
      <div className="mt-2 flex gap-2 *:flex-1">
        <Button type="button" variant="neutral" onClick={onCancel}>Cancel</Button>
        <Button type="button" disabled={isPast} onClick={() => onSubmit(date, time)}>{submitLabel}</Button>
      </div>
    </div>
  );
}
