import { useState, type ClipboardEvent, type CSSProperties } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface SensitiveFieldProps {
  id?: string;
  /** What the value is, such as "Password". Used for accessible names. */
  name: string;
  value: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  /** Always show a text area. Values with line breaks get one anyway. */
  multiline?: boolean;
  className?: string;
}

/** A secret that is hidden until revealed. Read-only without `onChange`. */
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
    readOnly: !onChange,
    "aria-label": id ? undefined : name,
    autoComplete: "off",
    autoCorrect: "off",
    autoCapitalize: "off",
    spellCheck: false,
  };

  // An input would drop the line breaks of a pasted key without a word
  const keepLineBreaks = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text").replace(/\r\n?/g, "\n");
    if (!onChange || !text.trim().includes("\n")) return;
    e.preventDefault();
    const { selectionStart, selectionEnd } = e.currentTarget;
    onChange(value.slice(0, selectionStart ?? 0) + text + value.slice(selectionEnd ?? 0));
  };

  return (
    <div className={cn("relative", className)}>
      {tall ? (
        <textarea
          {...shared}
          onChange={(e) => onChange?.(e.target.value)}
          rows={5}
          style={visible ? undefined : ({ WebkitTextSecurity: "disc" } as CSSProperties)}
          className="block w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 pr-9 font-mono text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
        />
      ) : (
        <Input
          {...shared}
          type={visible ? "text" : "password"}
          onChange={(e) => onChange?.(e.target.value)}
          onPaste={keepLineBreaks}
          className="h-8 pr-9 font-mono text-xs md:text-xs"
        />
      )}
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={`${visible ? "Hide" : "Show"} ${name}`}
        title={visible ? "Hide" : "Show"}
        className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground"
      >
        <Icon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
