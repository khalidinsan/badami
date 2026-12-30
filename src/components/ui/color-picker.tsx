import { useState } from "react";
import { Check } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface NamedColor {
  name: string;
  value: string;
}

export const COLORS: NamedColor[] = [
  { name: "Red", value: "#ef4444" },
  { name: "Orange", value: "#f97316" },
  { name: "Amber", value: "#f59e0b" },
  { name: "Lime", value: "#84cc16" },
  { name: "Green", value: "#10b981" },
  { name: "Teal", value: "#14b8a6" },
  { name: "Sky", value: "#0ea5e9" },
  { name: "Blue", value: "#1f5bff" },
  { name: "Indigo", value: "#6366f1" },
  { name: "Purple", value: "#a855f7" },
  { name: "Pink", value: "#ec4899" },
  { name: "Gray", value: "#64748b" },
];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** One of a few colours, by name. Arrow keys move and choose. */
export function ColorDots({
  value,
  onChange,
  colors = COLORS,
  label = "Color",
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  colors?: NamedColor[];
  label?: string;
  className?: string;
}) {
  const at = colors.findIndex((c) => same(c.value, value));
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("flex flex-wrap gap-2", className)}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        e.stopPropagation();
        const next = (at + step + colors.length) % colors.length;
        onChange(colors[next].value);
        e.currentTarget.querySelectorAll("button")[next].focus();
      }}
    >
      {colors.map((color, i) => (
        <button
          key={color.value}
          type="button"
          role="radio"
          aria-checked={i === at}
          aria-label={color.name}
          title={color.name}
          tabIndex={i === Math.max(at, 0) ? 0 : -1}
          onClick={() => onChange(color.value)}
          style={{ backgroundColor: color.value }}
          className="press grid size-7 place-items-center rounded-full text-white outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
        >
          {i === at && <Check className="motion-mark size-3.5" strokeWidth={3} />}
        </button>
      ))}
    </div>
  );
}

/** 12 colours, or any other as hex. A wrong one turns red and changes nothing. */
export function ColorPanel({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const hex = (text: string) => /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(text.trim())?.[1];
  const wrong = draft !== null && hex(draft) === undefined;
  return (
    <div className="w-[204px] p-1.5">
      <ColorDots
        value={value}
        onChange={(color) => {
          setDraft(null);
          onChange(color);
        }}
        className="grid grid-cols-6 gap-1.5"
      />
      <Field label="Any color" className="pt-3" error={wrong ? "Type it like #A855F7" : undefined}>
        {(control) => (
          <Input
            {...control}
            spellCheck={false}
            autoComplete="off"
            className="font-mono text-[13px]"
            value={draft ?? value.toUpperCase()}
            onChange={(e) => {
              setDraft(e.target.value);
              const digits = hex(e.target.value);
              if (digits) onChange(`#${digits.length === 3 ? digits.replace(/./g, "$&$&") : digits}`.toLowerCase());
            }}
            onBlur={() => {
              if (!wrong) setDraft(null);
            }}
          />
        )}
      </Field>
    </div>
  );
}

/** In place of `<input type="color">`: a dot that opens the colours. */
export function ColorPicker({
  value,
  onChange,
  label = "Color",
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  className?: string;
}) {
  const name = COLORS.find((c) => same(c.value, value))?.name ?? value;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${name}`}
          className={cn(
            "press grid size-9 shrink-0 place-items-center rounded-xl border border-input bg-card outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:border-ring data-[state=open]:ring-1 data-[state=open]:ring-ring",
            className,
          )}
        >
          <span className="size-[18px] rounded-full transition-colors" style={{ backgroundColor: value }} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-1.5">
        <ColorPanel value={value} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}
