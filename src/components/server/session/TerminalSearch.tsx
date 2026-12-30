import { useEffect, useRef } from "react";
import { CaseSensitive, ChevronDown, ChevronUp, Regex, Search, X } from "lucide-react";
import { motion } from "framer-motion";
import { EASE_LEAVE, EASE_OUT } from "@/components/ui/motion";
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

/** Lies over the first lines of the output, so that the terminal keeps its size. */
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
    <motion.div
      role="search"
      initial={{ y: "-100%" }}
      animate={{ y: 0, transition: { duration: 0.2, ease: EASE_OUT } }}
      exit={{ y: "-100%", transition: { duration: 0.1, ease: EASE_LEAVE } }}
      className="absolute inset-x-0 top-0 z-20 flex h-10 items-center gap-1.5 border-b border-white/10 bg-[#111c3a] px-3"
    >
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
        <CaseSensitive />
      </ConsoleButton>
      <ConsoleButton
        label="Use a regular expression"
        pressed={options.regex}
        onClick={() => onChange({ ...options, regex: !options.regex })}
      >
        <Regex />
      </ConsoleButton>
      <span aria-hidden className="mx-0.5 h-4 w-px bg-white/15" />
      <ConsoleButton label="Previous match" keys="⇧↩" onClick={() => onStep(true)}>
        <ChevronUp />
      </ConsoleButton>
      <ConsoleButton label="Next match" keys="↩" onClick={() => onStep(false)}>
        <ChevronDown />
      </ConsoleButton>
      <ConsoleButton label="Close search" keys="Esc" onClick={onClose}>
        <X />
      </ConsoleButton>
    </motion.div>
  );
}
