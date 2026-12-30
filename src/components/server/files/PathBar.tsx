import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Keys } from "@/components/ui/keys";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const SHOWN_PARTS = 4;

interface PathBarProps {
  path: string;
  disabled: boolean;
  /** Folder that files are dragged over */
  dropTarget: string | null;
  onNavigate: (path: string) => void;
}

/** Where the user is. Click a part to go there, or beside them to type a path. */
export function PathBar({ path, disabled, dropTarget, onNavigate }: PathBarProps) {
  const [typed, setTyped] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const editing = typed !== null;
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  if (editing) {
    const submit = () => {
      setTyped(null);
      const target = typed.trim();
      if (target && target !== path) onNavigate(target);
    };
    return (
      <div className="relative min-w-32 flex-1">
        <Input
          ref={inputRef}
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
            if (e.key === "Escape") {
              e.preventDefault();
              setTyped(null);
            }
          }}
          // Another window or a click elsewhere is no reason to go anywhere
          onBlur={(e) => document.activeElement !== e.target && setTyped(null)}
          aria-label="Folder path"
          className="h-8 rounded-full pr-10 font-mono text-xs"
        />
        <Keys keys="↩" className="pointer-events-none absolute inset-y-0 right-2" />
      </div>
    );
  }

  const parts = path.split("/").filter(Boolean);
  const hidden = Math.max(0, parts.length - SHOWN_PARTS);
  const crumb = (target: string, label: string, isLast: boolean, className?: string) => (
    <Tip label={target} side="bottom">
      <button
        data-drop-folder={target}
        disabled={disabled}
        aria-label={label === "..." ? target : undefined}
        className={cn(
          "truncate rounded-md px-1 py-0.5 outline-none enabled:hover:text-blue-ink focus-visible:ring-2 focus-visible:ring-ring",
          isLast && "font-semibold text-foreground",
          dropTarget === target && "bg-blue-soft text-blue-ink ring-2 ring-primary",
          className,
        )}
        aria-current={isLast ? "location" : undefined}
        onClick={(e) => {
          e.stopPropagation();
          onNavigate(target);
        }}
      >
        {label}
      </button>
    </Tip>
  );

  return (
    <div
      className="flex h-8 min-w-32 flex-1 cursor-text items-center overflow-hidden rounded-full px-2 font-mono text-xs text-ink-2 transition-colors hover:bg-well"
      onClick={() => !disabled && setTyped(path)}
    >
      {crumb("/", "/", parts.length === 0, "shrink-0")}
      {hidden > 0 && (
        <>
          {crumb(`/${parts.slice(0, hidden).join("/")}`, "...", false, "shrink-0")}
          <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
        </>
      )}
      {parts.slice(hidden).map((part, i) => {
        const target = `/${parts.slice(0, hidden + i + 1).join("/")}`;
        const isLast = hidden + i === parts.length - 1;
        return (
          <span key={target} className={cn("flex min-w-0 items-center", isLast && "shrink-[0.2]")}>
            {i > 0 && <ChevronRight className="size-3 shrink-0 text-muted-foreground" />}
            {crumb(target, part, isLast)}
          </span>
        );
      })}
      {/* For the keyboard, where there is nothing to click beside */}
      <button
        className="sr-only focus-visible:not-sr-only focus-visible:rounded-md focus-visible:px-1.5 focus-visible:text-blue-ink"
        disabled={disabled}
      >
        Type a path
      </button>
    </div>
  );
}
