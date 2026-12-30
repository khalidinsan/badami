import { useEffect, useRef } from "react";
import { ALargeSmall, ChevronDown, ChevronUp, Regex, Search, X } from "lucide-react";
import { ConsoleButton } from "./ConsoleButton";

export interface FindOptions {
  query: string;
  caseSensitive: boolean;
  regex: boolean;
}

/** `total` stops at `FIND_LIMIT`, and `index` is -1 from there on. */
export type FindResult = { index: number; total: number } | "invalid" | null;
export const FIND_LIMIT = 1000;

function resultText(options: FindOptions, result: FindResult): string {
  if (!options.query || !result) return "";
  if (result === "invalid") return "Not a valid pattern";
  if (result.total === 0) return "No matches";
  if (result.index < 0) return `${FIND_LIMIT}+ matches`;
  return `${result.index + 1} of ${result.total}`;
}

export function TerminalSearch({
  options,
  result,
  focusKey,
  onChange,
  onStep,
  onClose,
}: {
  options: FindOptions;
  result: FindResult;
  /** Selects the text again when it changes */
  focusKey: number;
  onChange: (options: FindOptions) => void;
  onStep: (back: boolean) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.select(), [focusKey]);

  return (
    <div role="search" className="flex h-10 shrink-0 items-center gap-1.5 border-b border-white/8 px-3">
      <Search className="size-3.5 shrink-0 text-[#8fa3d1]" />
      <input
        ref={inputRef}
        value={options.query}
        onChange={(e) => onChange({ ...options, query: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter") onStep(e.shiftKey);
          if (e.key === "Escape") onClose();
        }}
        aria-label="Find in the output"
        aria-invalid={result === "invalid"}
        placeholder="Find in the output"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        className="h-7 min-w-0 flex-1 bg-transparent px-1 text-[13px] text-[#dce6ff] outline-none placeholder:text-[#8fa3d1]"
      />
      <span
        role="status"
        className={`shrink-0 text-xs tabular-nums ${result === "invalid" ? "text-[#ffa3a6]" : "text-[#8fa3d1]"}`}
      >
        {resultText(options, result)}
      </span>
      <ConsoleButton
        label="Match case"
        pressed={options.caseSensitive}
        onClick={() => onChange({ ...options, caseSensitive: !options.caseSensitive })}
      >
        <ALargeSmall />
      </ConsoleButton>
      <ConsoleButton
        label="Use a regular expression"
        pressed={options.regex}
        onClick={() => onChange({ ...options, regex: !options.regex })}
      >
        <Regex />
      </ConsoleButton>
      <ConsoleButton label="Previous match" onClick={() => onStep(true)}>
        <ChevronUp />
      </ConsoleButton>
      <ConsoleButton label="Next match" onClick={() => onStep(false)}>
        <ChevronDown />
      </ConsoleButton>
      <ConsoleButton label="Close search" onClick={onClose}>
        <X />
      </ConsoleButton>
    </div>
  );
}
