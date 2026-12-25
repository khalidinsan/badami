import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** Where to go after the edit: "blur" when the user already clicked elsewhere */
export type AfterEdit = "blur" | "stay" | "next" | "previous";

/**
 * Text editor inside a cell. It is a textarea, because an input would flatten
 * line breaks, and it grows once the text is long.
 */
export function CellEditor({
  initial,
  label,
  onTouched,
  onCommit,
  onCancel,
}: {
  initial: string;
  label: string;
  /** Called on the first change */
  onTouched: () => void;
  /** `text` is null when nothing was typed */
  onCommit: (text: string | null, after: AfterEdit) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const touched = useRef(false);
  const finished = useRef(false);
  const multiline = text.includes("\n");
  const large = multiline || text.length > 60;

  const commit = (after: AfterEdit) => {
    // Removing the focused field can fire blur after Enter
    if (finished.current) return;
    finished.current = true;
    // A textarea turns every line break into \n
    const value = initial.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
    onCommit(touched.current ? value : null, after);
  };

  return (
    <div className="relative h-7 min-w-32">
      <textarea
        autoFocus
        aria-label={label}
        rows={1}
        spellCheck={false}
        className={cn(
          "absolute left-0 top-0 z-20 resize-none bg-background px-3 py-1.5 text-xs outline-none ring-2 ring-inset ring-primary",
          large ? "h-36 w-80 resize rounded-b-md shadow-lg" : "h-full w-full overflow-hidden",
        )}
        value={text}
        onFocus={(e) => e.currentTarget.setSelectionRange(text.length, text.length)}
        onChange={(e) => {
          setText(e.target.value);
          if (!touched.current) {
            touched.current = true;
            onTouched();
          }
        }}
        onBlur={() => commit("blur")}
        onContextMenu={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            finished.current = true;
            onCancel();
          } else if (e.key === "Tab") {
            e.preventDefault();
            commit(e.shiftKey ? "previous" : "next");
          } else if (e.key === "Enter") {
            // In multi-line text Enter adds a line; Shift+Enter always does
            if (e.shiftKey || (multiline && !e.metaKey && !e.ctrlKey)) return;
            e.preventDefault();
            commit("stay");
          }
        }}
      />
      {multiline && (
        <span className="pointer-events-none absolute left-2 top-[8.25rem] z-20 rounded bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground">
          Cmd/Ctrl+Enter to finish
        </span>
      )}
    </div>
  );
}
