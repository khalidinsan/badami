import { useState, type ClipboardEvent, type CSSProperties } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface SensitiveFieldProps {
  id?: string;
  /** What the value is, such as "Password". Used for accessible names. */
  name: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Always show a text area. Values with line breaks get one anyway. */
  multiline?: boolean;
  className?: string;
}

/** A field for a secret. Hides what is typed until it is revealed. */
export function SensitiveField({
  id,
  name,
  value,
  onChange,
  placeholder,
  multiline,
  className,
}: SensitiveFieldProps) {
  const [visible, setVisible] = useState(false);
  // Stays a text area once it was one, so editing doesn't swap the element
  const [tall, setTall] = useState(false);
  if (!tall && (multiline || value.includes("\n"))) setTall(true);
  const Icon = visible ? EyeOff : Eye;

  const shared = {
    id,
    value,
    placeholder,
    "aria-label": id ? undefined : name,
    autoComplete: "off",
    autoCorrect: "off",
    autoCapitalize: "off",
    spellCheck: false,
  };

  // An input would drop the line breaks of a pasted key without a word
  const keepLineBreaks = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text").replace(/\r\n?/g, "\n");
    if (!text.trim().includes("\n")) return;
    e.preventDefault();
    const { selectionStart, selectionEnd } = e.currentTarget;
    onChange(value.slice(0, selectionStart ?? 0) + text + value.slice(selectionEnd ?? 0));
  };

  return (
    <div className={cn("relative", className)}>
      {tall ? (
        <textarea
          {...shared}
          onChange={(e) => onChange(e.target.value)}
          rows={5}
          style={visible ? undefined : ({ WebkitTextSecurity: "disc" } as CSSProperties)}
          className="block w-full resize-y rounded-xl border border-input bg-card px-3 py-2 pr-10 font-mono text-[13px] transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
      ) : (
        <Input
          {...shared}
          type={visible ? "text" : "password"}
          onChange={(e) => onChange(e.target.value)}
          onPaste={keepLineBreaks}
          className="pr-10 font-mono text-[13px] md:text-[13px]"
        />
      )}
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={`${visible ? "Hide" : "Show"} ${name}`}
        title={visible ? "Hide" : "Show"}
        className="absolute top-1 right-1 grid size-7 place-items-center rounded-full text-ink-2 outline-none transition-colors hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon className="size-4" />
      </button>
    </div>
  );
}
