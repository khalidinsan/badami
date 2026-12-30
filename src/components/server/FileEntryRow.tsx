import { memo } from "react";
import { Check, Folder, MoreHorizontal, X } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { clsx } from "clsx";
import type { FileEntry } from "@/types/server";
import { fileIcon } from "./files/fileIcon";
import { formatSize, fullTime, shortTime } from "./files/format";
import { isCounted, isCounting, type FolderSize } from "./files/useFolderSizes";
import { toOctal } from "./files/permissions";

export const ROW_HEIGHT = 36;

/** Widths of the columns after the name. Columns drop out when the list gets narrow. */
export const COLUMNS = {
  check: "w-9 shrink-0",
  permissions: "hidden w-44 shrink-0 @3xl:flex",
  size: "flex w-24 shrink-0 justify-end",
  modified: "hidden w-36 shrink-0 justify-end @lg:flex",
  menu: "w-9 shrink-0",
};

const KIND_NAMES = { directory: "folder", symlink: "link", file: "file" };

interface FileEntryRowProps {
  entry: FileEntry;
  index: number;
  id: string;
  selected: boolean;
  /** The keyboard is here */
  current: boolean;
  /** Waits to be moved */
  cut: boolean;
  /** Files are dragged over this folder */
  dropTarget: boolean;
  /** Just made, renamed, or moved here: lights up once */
  fresh: boolean;
  /** What is running on this entry, such as "Opening" */
  busyLabel?: string;
  /** Of a folder that was counted */
  size?: FolderSize;
  canMeasure: boolean;
}

/**
 * One line of the list. It has no handlers: the list finds the row by
 * `data-index`, and what a button in it does by `data-do`. Plain elements, because
 * scrolling fast makes a screen full of them for each frame.
 */
export const FileEntryRow = memo(function FileEntryRow({
  entry,
  index,
  id,
  selected,
  current,
  cut,
  dropTarget,
  fresh,
  busyLabel,
  size,
  canMeasure,
}: FileEntryRowProps) {
  const isDir = entry.kind === "directory";
  const Icon = fileIcon(entry);
  const owner = [entry.owner, entry.group].filter(Boolean).join(":");

  return (
    <div
      id={id}
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      aria-label={`${entry.name}, ${KIND_NAMES[entry.kind]}`}
      aria-busy={busyLabel ? true : undefined}
      data-index={index}
      data-drop-folder={isDir ? entry.path : undefined}
      style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
      className={clsx(
        "group absolute inset-x-1.5 flex cursor-default items-center rounded-xl text-[13px] select-none",
        selected ? "bg-blue-soft" : "hover:bg-well",
        current && "group-focus-visible/list:ring-2 group-focus-visible/list:ring-ring group-focus-visible/list:ring-inset",
        fresh && "motion-glow",
        dropTarget && "bg-blue-soft ring-2 ring-primary ring-inset",
      )}
    >
      <div role="gridcell" className={clsx(COLUMNS.check, "grid h-full place-items-center")} data-do="toggle">
        <span
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select ${entry.name}`}
          className={clsx(
            "grid size-[18px] place-items-center rounded-[6px] border-[1.5px]",
            selected
              ? "border-primary bg-primary text-primary-foreground"
              : "border-muted-foreground/60 opacity-40 group-hover:opacity-100",
          )}
        >
          {selected && <Check className="size-3.5" />}
        </span>
      </div>

      <div
        role="gridcell"
        className={clsx("flex min-w-0 flex-1 items-center gap-2.5 pr-3", cut && "opacity-50")}
        title={entry.name}
      >
        {busyLabel ? (
          <Spinner className="shrink-0 text-primary" />
        ) : isDir ? (
          <Folder className="size-4 shrink-0 fill-primary text-primary" />
        ) : (
          <Icon className={clsx("size-4 shrink-0", entry.kind === "symlink" ? "text-blue-ink" : "text-ink-2")} />
        )}
        <span className={clsx("truncate font-medium", entry.is_hidden && !selected && "text-ink-2")}>
          {entry.name}
        </span>
        {busyLabel && (
          <span role="status" className="shrink-0 text-xs text-blue-ink">
            {busyLabel}
          </span>
        )}
      </div>

      <div
        role="gridcell"
        className={clsx(COLUMNS.permissions, "gap-2 pr-3 text-xs text-muted-foreground")}
        title={[entry.permissions, owner].filter(Boolean).join("  ")}
      >
        {entry.mode !== null && <span className="font-mono tabular-nums">{toOctal(entry.mode)}</span>}
        <span className="truncate">{owner}</span>
      </div>

      <div
        role="gridcell"
        className={clsx(COLUMNS.size, "items-center pr-3 text-xs whitespace-nowrap text-muted-foreground tabular-nums")}
      >
        {!isDir ? (
          formatSize(entry.size)
        ) : isCounting(size) ? (
          <button
            tabIndex={-1}
            data-do="stopMeasure"
            className="flex items-center gap-1 rounded-md text-blue-ink"
            aria-label={`Counting ${entry.name}. Stop`}
          >
            <Spinner className="size-3" />
            Counting
            <X className="size-3" />
          </button>
        ) : size && "failed" in size ? (
          <button
            tabIndex={-1}
            data-do="measure"
            className="truncate rounded-md font-medium text-danger-ink hover:underline"
            title={size.failed}
            aria-label={`Couldn't count ${entry.name}. Try again`}
          >
            Try again
          </button>
        ) : isCounted(size) ? (
          size.skipped > 0 ? (
            <span title={`${size.skipped} in it couldn't be read, so this is the least it can be.`}>
              {formatSize(size.size)}+
            </span>
          ) : (
            formatSize(size.size)
          )
        ) : (
          canMeasure && (
            <button
              tabIndex={-1}
              data-do="measure"
              aria-label={`Calculate the size of ${entry.name}`}
              className={clsx(
                "rounded-md text-blue-ink group-hover:opacity-100 hover:underline",
                !selected && "opacity-0",
              )}
            >
              Calculate
            </button>
          )
        )}
      </div>

      <div
        role="gridcell"
        className={clsx(COLUMNS.modified, "pr-3 text-xs whitespace-nowrap text-muted-foreground tabular-nums")}
        title={entry.modified ? fullTime(entry.modified) : undefined}
      >
        {shortTime(entry)}
      </div>

      <div role="gridcell" className={COLUMNS.menu}>
        <button
          tabIndex={-1}
          data-do="menu"
          className={clsx(
            "mt-1.5 grid size-6 place-items-center rounded-full text-ink-2 group-hover:opacity-100 hover:bg-track hover:text-foreground",
            !selected && "opacity-0",
          )}
          aria-label={`Actions for ${entry.name}`}
        >
          <MoreHorizontal className="size-3" />
        </button>
      </div>
    </div>
  );
});
