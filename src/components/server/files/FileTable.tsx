import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { ProgressBar } from "@/components/ui/progress";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import type { FileEntry } from "@/types/server";
import { COLUMNS, FileEntryRow, ROW_HEIGHT } from "../FileEntryRow";
import { findByTyping, NOTHING, pick, selectAll, selectOnly, step } from "./selection";
import type { Sort, SortKey } from "./sorting";
import type { FileBrowser } from "./useFileBrowser";
import type { FolderSize } from "./useFolderSizes";
import type { useRowDrag } from "./useRowDrag";

const TYPING_MS = 800;
const DOUBLE_CLICK_MS = 1000;
const GLOW_MS = 1200;

export interface TableCommands {
  open: (entry: FileEntry) => void;
  rename: (entry: FileEntry) => void;
  remove: () => void;
  copy: () => void;
  cut: () => void;
  paste: () => void;
  up: () => void;
  measure: (entry: FileEntry) => void;
  stopMeasure: (entry: FileEntry) => void;
  /** Actions of the selection, or of the folder when nothing is selected */
  menu: (at: { x: number; y: number }) => void;
}

interface FileTableProps {
  /** Sorted, without what is hidden */
  entries: FileEntry[];
  browser: FileBrowser;
  sort: Sort;
  onSort: (key: SortKey) => void;
  sizes: ReadonlyMap<string, FolderSize>;
  busy: Record<string, string>;
  /** Paths that wait to be moved */
  cut: ReadonlySet<string>;
  /** Only looking: the connection is lost */
  offline: boolean;
  ssh: boolean;
  commands: TableCommands;
  drag: ReturnType<typeof useRowDrag>;
  listRef: RefObject<HTMLDivElement | null>;
  scrollerRef: RefObject<HTMLDivElement | null>;
}

function HeaderCell({
  column,
  label,
  sort,
  onSort,
  className,
}: {
  column: SortKey;
  label: string;
  sort: Sort;
  onSort: (key: SortKey) => void;
  className: string;
}) {
  const active = sort.key === column;
  const Arrow = sort.descending ? ArrowDown : ArrowUp;
  return (
    <div
      role="columnheader"
      aria-sort={active ? (sort.descending ? "descending" : "ascending") : "none"}
      className={className}
    >
      <button
        className={cn(
          "flex min-w-0 items-center gap-1 rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          active && "text-foreground",
        )}
        onClick={() => onSort(column)}
      >
        <span className="truncate">{label}</span>
        {active && <Arrow className="motion-mark size-3 shrink-0" />}
      </button>
    </div>
  );
}

/** The list of a folder. Only the rows on screen exist, so that large folders stay fast. */
export function FileTable({
  entries,
  browser,
  sort,
  onSort,
  sizes,
  busy,
  cut,
  offline,
  ssh,
  commands,
  drag,
  listRef,
  scrollerRef,
}: FileTableProps) {
  const { selection, setSelection, arrival } = browser;
  const id = useId();
  const typed = useRef({ text: "", at: 0 });
  /** The last single click, so that a double click counts only when both were on one entry */
  const firstClick = useRef({ path: "", at: 0 });
  /** Where the cursor was, for when its entry is gone */
  const lastIndex = useRef(-1);
  const paths = useMemo(() => entries.map((e) => e.path), [entries]);
  const cursorIndex = useMemo(
    () => (selection.cursor === null ? -1 : paths.indexOf(selection.cursor)),
    [paths, selection.cursor],
  );
  if (cursorIndex !== -1) lastIndex.current = cursorIndex;

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  // Another folder starts where it was left, or at the top.
  useLayoutEffect(() => {
    if (arrival.scroll === undefined || !scrollerRef.current) return;
    scrollerRef.current.scrollTop = arrival.scroll;
    scrollerRef.current.animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    lastIndex.current = -1;
  }, [arrival, scrollerRef]);

  // A new entry is only in the next listing.
  const revealed = useRef<object | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => setFresh(null), GLOW_MS);
    return () => clearTimeout(timer);
  }, [fresh]);
  useEffect(() => {
    if (!arrival.reveal || revealed.current === arrival) return;
    const index = paths.indexOf(arrival.reveal);
    if (index === -1) return;
    revealed.current = arrival;
    setFresh(arrival.reveal);
    virtualizer.scrollToIndex(index, { align: "center" });
  }, [arrival, paths, virtualizer]);

  const some = selection.paths.size > 0;
  const all = some && entries.length > 0 && paths.every((path) => selection.paths.has(path));

  const move = (by: number | "first" | "last", options: { extend?: boolean; keep?: boolean }) => {
    // After a delete, go on from there.
    const lost = cursorIndex === -1 && lastIndex.current >= 0 && typeof by === "number";
    const at = Math.min(lastIndex.current, paths.length - 1);
    const next = lost && at >= 0 ? selectOnly(paths[at]) : step(selection, paths, by, options);
    setSelection(next);
    if (next.cursor) virtualizer.scrollToIndex(paths.indexOf(next.cursor));
  };

  /** Where the menu of the keyboard opens */
  const menuPoint = () => {
    const row = cursorIndex === -1 ? null : document.getElementById(`${id}-${cursorIndex}`);
    const { left, top } = (row ?? listRef.current!).getBoundingClientRect();
    return { x: left + 48, y: top + ROW_HEIGHT };
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && e.target !== scrollerRef.current) return;
    const mod = isMacOS() ? e.metaKey : e.ctrlKey;
    const entry = selection.cursor !== null ? entries[cursorIndex] : undefined;
    const extend = e.shiftKey;
    const page = Math.max(1, Math.floor((scrollerRef.current?.clientHeight ?? 0) / ROW_HEIGHT) - 1);

    const run = (): boolean => {
      if (mod && !e.altKey && !e.shiftKey) {
        switch (e.key) {
          case "a":
            setSelection(selectAll(selection, paths));
            return true;
          case "c":
            commands.copy();
            return true;
          case "x":
            commands.cut();
            return true;
          case "v":
            commands.paste();
            return true;
          case "ArrowDown":
          case "o":
            if (entry) commands.open(entry);
            return true;
          case "ArrowUp":
            commands.up();
            return true;
          case "Backspace":
          case "Delete":
            commands.remove();
            return true;
          case " ":
            if (entry) setSelection(pick(selection, paths, entry.path, { toggle: true }));
            return true;
        }
      }
      if (e.altKey && e.key === "ArrowUp") {
        commands.up();
        return true;
      }
      if (e.shiftKey && e.key === "F10") {
        commands.menu(menuPoint());
        return true;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      switch (e.key) {
        case "ArrowDown":
          move(1, { extend });
          return true;
        case "ArrowUp":
          move(-1, { extend });
          return true;
        case "PageDown":
          move(page, { extend });
          return true;
        case "PageUp":
          move(-page, { extend });
          return true;
        case "Home":
          move("first", { extend });
          return true;
        case "End":
          move("last", { extend });
          return true;
        case "Escape":
          if (!some) return false;
          setSelection({ ...NOTHING, cursor: selection.cursor });
          return true;
        case "Enter":
          if (entry) commands.open(entry);
          return true;
        case "F2":
          if (entry) commands.rename(entry);
          return true;
        case "Delete":
          commands.remove();
          return true;
        case "ContextMenu":
          commands.menu(menuPoint());
          return true;
      }
      if (e.key.length !== 1) return false;
      const { text, at } = typed.current;
      const going = Date.now() - at < TYPING_MS ? text : "";
      if (e.key === " " && !going) {
        if (entry) setSelection(pick(selection, paths, entry.path, { toggle: true }));
        return true;
      }
      typed.current = { text: going + e.key, at: Date.now() };
      const index = findByTyping(entries.map((it) => it.name), going + e.key, cursorIndex);
      if (index !== -1) {
        setSelection(selectOnly(paths[index]));
        virtualizer.scrollToIndex(index);
      }
      return true;
    };
    if (run()) e.preventDefault();
  };

  const rowAt = (e: MouseEvent | PointerEvent) => {
    const target = e.target as HTMLElement;
    const row = target.closest<HTMLElement>("[data-index]");
    return {
      entry: row ? entries[Number(row.dataset.index)] : undefined,
      action: target.closest<HTMLElement>("[data-do]")?.dataset.do,
    };
  };

  const onClick = (e: MouseEvent) => {
    // Not a button in it, so that the arrow keys go on from here.
    listRef.current?.focus({ preventScroll: true });
    if (drag.justDragged.current) {
      drag.justDragged.current = false;
      return;
    }
    const { entry, action } = rowAt(e);
    if (e.detail === 1) firstClick.current = { path: entry?.path ?? "", at: e.timeStamp };
    if (!entry) {
      setSelection(NOTHING);
      return;
    }
    if (action === "measure") return commands.measure(entry);
    if (action === "stopMeasure") return commands.stopMeasure(entry);
    if (action === "menu") {
      if (!selection.paths.has(entry.path)) setSelection(selectOnly(entry.path));
      commands.menu({ x: e.clientX, y: e.clientY });
      return;
    }
    const mod = isMacOS() ? e.metaKey : e.ctrlKey;
    const toggle = action === "toggle" || mod;
    setSelection(pick(selection, paths, entry.path, { toggle, range: e.shiftKey }));
  };

  const onDoubleClick = (e: MouseEvent) => {
    const { entry, action } = rowAt(e);
    // The first click may have closed a dialog above it.
    const { path, at } = firstClick.current;
    if (entry?.path !== path || e.timeStamp - at > DOUBLE_CLICK_MS) return;
    if (entry && !action && !e.shiftKey && !e.metaKey && !e.ctrlKey) commands.open(entry);
  };

  const onContextMenu = (e: MouseEvent) => {
    const { entry } = rowAt(e);
    if (!entry) setSelection(NOTHING);
    else if (!selection.paths.has(entry.path)) setSelection(selectOnly(entry.path));
    listRef.current?.focus({ preventScroll: true });
    commands.menu({ x: e.clientX, y: e.clientY });
  };

  const onPointerDown = (e: PointerEvent) => {
    const { entry, action } = rowAt(e);
    if (e.button !== 0 || !entry || action || offline || !ssh) return;
    drag.start(e, () => {
      if (selection.paths.has(entry.path)) return paths.filter((path) => selection.paths.has(path));
      setSelection(selectOnly(entry.path));
      return [entry.path];
    });
  };

  const header = { sort, onSort };
  return (
    <div
      ref={listRef}
      role="grid"
      tabIndex={0}
      aria-label={`Files in ${browser.path}`}
      aria-multiselectable
      aria-rowcount={entries.length + 1}
      aria-activedescendant={cursorIndex === -1 ? undefined : `${id}-${cursorIndex}`}
      aria-busy={browser.opening !== null}
      onKeyDown={onKeyDown}
      className="group/list relative flex h-full flex-col outline-none"
    >
      <div
        role="row"
        aria-rowindex={1}
        className="mx-1.5 flex h-8 shrink-0 items-center border-b border-border text-[11px] font-semibold text-muted-foreground"
      >
        <div role="columnheader" className={cn(COLUMNS.check, "grid place-items-center")}>
          <Checkbox
            checked={all ? true : some ? "indeterminate" : false}
            onCheckedChange={() => setSelection(all ? NOTHING : selectAll(selection, paths))}
            aria-label={all ? "Select nothing" : "Select all"}
            className={cn(some && !all && "border-primary bg-primary/30 [&_svg]:hidden")}
          />
        </div>
        <HeaderCell {...header} column="name" label="Name" className="flex min-w-0 flex-1 pr-3" />
        <HeaderCell
          {...header}
          column="permissions"
          label="Permission / owner"
          className={cn(COLUMNS.permissions, "pr-3")}
        />
        <HeaderCell {...header} column="size" label="Size" className={cn(COLUMNS.size, "pr-3")} />
        <HeaderCell {...header} column="modified" label="Modified" className={cn(COLUMNS.modified, "pr-3")} />
        <div role="columnheader" aria-label="Actions" className={COLUMNS.menu} />
      </div>
      {browser.opening !== null && (
        <ProgressBar
          label={`Opening ${browser.opening}`}
          className="view-state-delayed absolute inset-x-3 top-8 z-10 h-0.5"
        />
      )}

      <div
        ref={scrollerRef}
        role="rowgroup"
        className={cn(
          "min-h-0 flex-1 overflow-y-auto outline-none transition-opacity",
          browser.opening !== null && "opacity-60 delay-[120ms]",
        )}
        onScroll={(e) => {
          browser.scroll.current = e.currentTarget.scrollTop;
        }}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onPointerDown={onPointerDown}
      >
        <div className="relative my-1.5" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(({ index }) => {
            const entry = entries[index];
            return (
              <FileEntryRow
                key={entry.path}
                id={`${id}-${index}`}
                entry={entry}
                index={index}
                selected={selection.paths.has(entry.path)}
                current={index === cursorIndex}
                cut={cut.has(entry.path)}
                fresh={fresh === entry.path}
                dropTarget={drag.target === entry.path}
                busyLabel={busy[entry.path] ?? (browser.opening === entry.path ? "Opening" : undefined)}
                size={sizes.get(entry.path)}
                canMeasure={ssh && !offline}
              />
            );
          })}
        </div>
      </div>
      {drag.ghost}
    </div>
  );
}
