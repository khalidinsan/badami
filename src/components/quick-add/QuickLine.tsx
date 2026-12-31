import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Folder } from "lucide-react";
import { ProjectDot } from "@/components/projects/ProjectDot";
import { popupLabel, popupSurface } from "@/components/ui/menu";
import { Keys } from "@/components/ui/keys";
import { readDraft } from "@/lib/quickAdd/meaning";
import type { Draft, Token, TokenKind } from "@/lib/quickAdd/types";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { LineChips } from "./LineChips";
import { lastUsed, matchProjects, type QuickProject } from "./projects";

export interface QuickLineHandle {
  focus: (at?: "start" | "end") => void;
  /** Whether the caret is in the field */
  hasFocus: () => boolean;
}

export interface QuickLineProps {
  draft: Draft;
  /** Only what changed. Give it to the draft, and set `editedAt` yourself. */
  onDraft: (change: Partial<Draft>) => void;
  /** From `useQuickProjects`, the last used first */
  projects: QuickProject[];
  onEnter: () => void;
  onShiftEnter?: () => void;
  /** Around the field, such as an icon and a button */
  lead?: ReactNode;
  trail?: ReactNode;
  /** Look of the row with the field */
  className?: string;
  /** Look of the row with the chips */
  chipsClassName?: string;
  /** Chips that ask for a value while it isn't set */
  offer?: TokenKind[];
  /** After the other chips */
  moreChips?: ReactNode;
  /** The projects after an @ push the content down, or float above or below the field */
  list?: "inline" | "above" | "below";
  /** The @ list has projects to choose from, so it uses the arrows, Return, and Esc */
  onList?: (open: boolean) => void;
  /**
   * An open picker needs this much of the window's height, null when it closed.
   * It opens when the promise is done.
   */
  onRoom?: (height: number | null) => void | Promise<void>;
  placeholder?: string;
  label?: string;
  autoFocus?: boolean;
  readOnly?: boolean;
  ref?: Ref<QuickLineHandle>;
}

/** The field and the colours below it have to agree on the width of every letter. */
const TEXT =
  "font-sans text-lg leading-8 font-semibold tracking-normal whitespace-pre [word-spacing:2px] [font-kerning:none] [font-variant-ligatures:none]";

const TOKEN: Record<TokenKind, string> = {
  date: "text-almond-ink before:bg-almond-soft",
  project: "text-blue-ink before:bg-blue-soft",
  priority: "text-danger-ink before:bg-danger-soft",
};

/** The @ before the caret that starts a word, and what follows it. */
function findMention(line: string, caret: number): { at: number; query: string } | null {
  const at = line.lastIndexOf("@", caret - 1);
  if (caret === 0 || at === -1 || (at > 0 && !/\s/.test(line[at - 1]))) return null;
  return { at, query: line.slice(at + 1, caret) };
}

function colored(line: string, tokens: Token[]): ReactNode[] {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const token of tokens) {
    parts.push(
      line.slice(end, token.start),
      <span
        key={token.kind}
        // Takes no room, or the text would move away from the caret
        className={cn("relative before:absolute before:-inset-x-1 before:inset-y-0.5 before:-z-1 before:rounded-[7px]", TOKEN[token.kind])}
      >
        {line.slice(token.start, token.end)}
      </span>,
    );
    end = token.end;
  }
  parts.push(line.slice(end));
  return parts;
}

/** One line that is read while it is typed, with what it understood in chips below. */
export function QuickLine({
  draft,
  onDraft,
  projects,
  onEnter,
  onShiftEnter,
  lead,
  trail,
  className,
  chipsClassName,
  offer,
  moreChips,
  list = "inline",
  onList,
  onRoom,
  placeholder,
  label = "Title",
  autoFocus,
  readOnly,
  ref,
}: QuickLineProps) {
  const { line } = draft;
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const beforeCaret = useRef<HTMLSpanElement>(null);
  const [caret, setCaret] = useState(line.length);
  /** Where the caret was after typing. The list shows for what is typed, not for moving through it. */
  const [typedAt, setTypedAt] = useState<number | null>(null);
  /** The line up to a mention that was chosen or refused, so the list stays away */
  const [settled, setSettled] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  /** Where the caret goes once the new line is in the field */
  const nextCaret = useRef<number | null>(null);
  const listId = useId();

  const { parsed, meaning } = useMemo(() => readDraft(draft, projects), [draft, projects]);

  const typed = typedAt === null ? null : findMention(line, typedAt);
  const mention =
    !typed || readOnly || (settled !== null && line.startsWith(settled) && typed.at < settled.length)
      ? null
      : typed;
  const query = mention?.query ?? "";
  // A name that is written out needs no list
  const isWhole =
    query.endsWith(" ") && projects.some((p) => p.name.toLowerCase() === query.trim().toLowerCase());
  const matches = mention && !isWhole ? matchProjects(projects, query).slice(0, 5) : [];
  // After a space it is just the rest of the sentence
  const isUnknown = !!mention && matches.length === 0 && /^\S+$/.test(query);
  const isListOpen = matches.length > 0;

  useImperativeHandle(ref, () => ({
    focus: (at) => {
      input.current?.focus();
      if (!at) return;
      const place = at === "start" ? 0 : (input.current?.value.length ?? 0);
      input.current?.setSelectionRange(place, place);
    },
    hasFocus: () => document.activeElement === input.current,
  }));

  const tellList = useRef(onList);
  tellList.current = onList;
  useEffect(() => tellList.current?.(isListOpen), [isListOpen]);

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    setCaret(nextCaret.current);
    nextCaret.current = null;
  }, [line]);

  // The field is as wide as its text, so the text and its colours scroll as one
  useLayoutEffect(() => {
    const box = scroller.current!;
    const x = beforeCaret.current!.offsetWidth;
    const margin = 24;
    if (x < box.scrollLeft + margin) box.scrollLeft = x - margin;
    else if (x > box.scrollLeft + box.clientWidth - margin) box.scrollLeft = x - box.clientWidth + margin;
  }, [line, caret]);

  const change = (next: string) => {
    onDraft({
      line: next,
      // A refused word that is gone may be read again when it comes back
      ignored: draft.ignored.filter((text) => next.toLowerCase().includes(text.toLowerCase())),
    });
    setActive(0);
  };

  const choose = (project: QuickProject) => {
    const { at } = mention!;
    // Also the rest of the word, when the caret is inside it
    const rest = line.slice(typedAt!).replace(/^\S*\s?/, "");
    const start = `${line.slice(0, at)}@${project.name} `;
    nextCaret.current = start.length;
    setSettled(start);
    setTypedAt(null);
    const { projectId: _, ...picked } = draft.picked;
    onDraft({
      line: start + rest,
      picked,
      ignored: draft.ignored.filter((text) => !text.startsWith("@")),
    });
    input.current?.focus();
  };

  const keepAsText = () => {
    const token = parsed.tokens.find((t) => t.kind === "project" && t.start === mention!.at);
    setSettled(line.slice(0, mention!.at + 1));
    if (token) onDraft({ ignored: [...draft.ignored, token.text] });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Return and the arrows belong to the input method while it composes
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (isListOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((active + step + matches.length) % matches.length);
      return;
    }
    if (e.key === "Escape" && (isListOpen || isUnknown)) {
      e.preventDefault();
      e.stopPropagation();
      keepAsText();
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    // A held key must not add it twice
    if (e.repeat) return;
    if (e.shiftKey && onShiftEnter) onShiftEnter();
    else if (isListOpen) choose(matches[active]);
    else onEnter();
  };

  const isFloating = list !== "inline";
  return (
    <div className="relative min-w-0">
      <div className={cn("flex items-center gap-3", className)}>
        {lead}
        {/* The margin gives the colour of a first word its room */}
        <div
          ref={scroller}
          className="relative -mx-1.5 min-w-0 flex-1 overflow-x-auto overflow-y-hidden px-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <div className="relative isolate h-8 w-max min-w-full">
            <div aria-hidden className={cn(TEXT, "pointer-events-none h-8 pr-1")}>
              {colored(line, parsed.tokens)}
            </div>
            <span ref={beforeCaret} aria-hidden className={cn(TEXT, "invisible absolute top-0 left-0")}>
              {line.slice(0, caret)}
            </span>
            <input
              ref={input}
              autoFocus={autoFocus}
              readOnly={readOnly}
              value={line}
              onChange={(e) => {
                const at = e.target.selectionEnd ?? e.target.value.length;
                setCaret(at);
                setTypedAt(at);
                change(e.target.value);
              }}
              onSelect={(e) => {
                const { selectionStart, selectionEnd, selectionDirection } = e.currentTarget;
                const at = (selectionDirection === "backward" ? selectionStart : selectionEnd) ?? 0;
                setCaret(at);
                if (at !== typedAt) setTypedAt(null);
              }}
              onBlur={() => setTypedAt(null)}
              onKeyDown={onKeyDown}
              placeholder={placeholder}
              aria-label={label}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={isListOpen}
              aria-controls={isListOpen ? listId : undefined}
              aria-activedescendant={isListOpen ? `${listId}-${active}` : undefined}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              className={cn(
                TEXT,
                "absolute inset-0 h-8 w-full bg-transparent p-0 text-transparent caret-primary outline-none selection:bg-primary/25 selection:text-transparent placeholder:font-medium placeholder:text-muted-foreground",
              )}
            />
          </div>
        </div>
        {trail}
      </div>

      <LineChips
        draft={draft}
        onDraft={onDraft}
        meaning={meaning}
        tokens={parsed.tokens}
        projects={projects}
        offer={offer}
        more={moreChips}
        onRoom={onRoom}
        readOnly={readOnly}
        onDone={() => input.current?.focus()}
        className={chipsClassName}
      />

      {(isListOpen || isUnknown) && (
        <div
          // Keeps the focus in the field
          onMouseDown={(e) => e.preventDefault()}
          className={cn(
            "p-2.5",
            !isFloating && "border-t border-border pt-1.5",
            isFloating && cn(popupSurface(), "absolute inset-x-0 p-1.5"),
            list === "above" && "bottom-full mb-1.5",
            list === "below" && "top-full mt-1.5",
          )}
        >
          {isUnknown ? (
            <p role="status" className="flex h-9 items-center gap-2.5 px-2.5 text-[13px] text-muted-foreground">
              <Folder className="size-4 shrink-0" />
              <span className="min-w-0 truncate">No project called “{query}”</span>
            </p>
          ) : (
            <>
              <p aria-hidden className={popupLabel}>Projects</p>
              <div id={listId} role="listbox" aria-label="Projects">
                {matches.map((project, i) => (
                  <div
                    key={project.id}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    onPointerMove={() => setActive(i)}
                    onClick={() => choose(project)}
                    className={cn(
                      "flex min-h-11 cursor-default items-center gap-2.5 rounded-xl px-2.5 py-1 select-none",
                      i === active && "bg-blue-soft",
                    )}
                  >
                    <ProjectDot color={project.color} className="size-2.5 rounded-full" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] leading-[18px] font-medium">{project.name}</span>
                      <span className="block truncate text-xs leading-4 text-ink-2">{lastUsed(project)}</span>
                    </span>
                    {i === active && <Keys keys={[isMacOS() ? "Return" : "Enter"]} />}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
