import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A whole number with minus and plus. Hold a button to go on, or type.
 * `onChange` gets only numbers in the range. A wrong one stays in the field, in red.
 */
export function NumberField({
  value,
  onChange,
  min,
  max,
  step = 1,
  unit,
  onInvalid,
  disabled,
  className,
  ...control
}: {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  /** Inside the field, after the number: "min" */
  unit?: string;
  /** The field holds something it can't use, or not any more */
  onInvalid?: (invalid: boolean) => void;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const valid = (text: string) => /^-?\d+$/.test(text) && Number(text) >= min && Number(text) <= max;
  const wrong = draft !== null && !valid(draft);

  const move = (by: number) => {
    const next = Math.min(max, Math.max(min, latest.current.value + by));
    setDraft(null);
    onInvalid?.(false);
    if (next === latest.current.value) return false;
    latest.current.value = next;
    latest.current.onChange(next);
    return true;
  };
  const hold = (by: number, wait = 400) => {
    if (move(by)) timer.current = setTimeout(() => hold(by, 70), wait);
  };
  const release = () => clearTimeout(timer.current);

  const button = (by: number, label: string, atEnd: boolean) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      disabled={disabled || atEnd}
      onPointerDown={(e) => {
        if (e.button === 0) hold(by);
      }}
      onPointerUp={release}
      onPointerLeave={release}
      onPointerCancel={release}
      // Screen readers press without a pointer
      onClick={(e) => {
        if (e.detail === 0) move(by);
      }}
      className="grid h-full w-8 shrink-0 place-items-center text-ink-2 hover:text-foreground disabled:text-muted-foreground/40 [&_svg]:size-3.5"
    >
      {by < 0 ? <Minus /> : <Plus />}
    </button>
  );

  return (
    <div
      className={cn(
        "flex h-9 w-[136px] shrink-0 items-center rounded-xl border border-input bg-card transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-1 focus-within:ring-ring",
        (wrong || control["aria-invalid"]) && "border-destructive ring-1 ring-destructive focus-within:border-destructive focus-within:ring-destructive",
        disabled && "opacity-50",
        className,
      )}
    >
      {button(-step, "Less", value <= min)}
      <span className="flex min-w-0 flex-1 items-center justify-center gap-1 text-[13px] font-medium tabular-nums">
        <input
          {...control}
          type="text"
          inputMode="numeric"
          role="spinbutton"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={unit ? `${value} ${unit}` : undefined}
          aria-invalid={wrong || control["aria-invalid"]}
          disabled={disabled}
          value={draft ?? value}
          style={{ width: `${Math.max(1, String(draft ?? value).length)}ch` }}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const text = e.target.value.trim();
            setDraft(text);
            onInvalid?.(!valid(text));
            if (valid(text) && Number(text) !== value) onChange(Number(text));
          }}
          onBlur={() => {
            if (draft !== null && valid(draft)) setDraft(null);
          }}
          onKeyDown={(e) => {
            const by = { ArrowUp: step, ArrowDown: -step, PageUp: step * 10, PageDown: -step * 10 }[e.key];
            if (by) {
              e.preventDefault();
              move(by);
            }
          }}
          className="min-w-[1ch] bg-transparent text-center outline-none [box-sizing:content-box]"
        />
        {unit && <span>{unit}</span>}
      </span>
      {button(step, "More", value >= max)}
    </div>
  );
}
