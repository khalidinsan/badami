import { useMemo } from "react";
import {
  ClipboardPaste,
  Copy,
  Download,
  Ellipsis,
  Package,
  Scissors,
  ShieldCheck,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { FileEntry } from "@/types/server";
import { MenuButton } from "./FileMenu";
import { entryMenu, type FileCommands, type MenuContext } from "./fileMenus";
import { countKinds, formatSize, plural } from "./format";
import { KEYS } from "./shortcuts";
import { isCounted, type FolderSize } from "./useFolderSizes";

interface FileFooterProps {
  entries: FileEntry[];
  selected: FileEntry[];
  sizes: ReadonlyMap<string, FolderSize>;
  space: { free: number; total: number } | null;
  commands: FileCommands;
  context: MenuContext;
  /** How many items wait to be pasted here */
  pasteCount: number;
  onForgetPaste: () => void;
  onClear: () => void;
  /** The list gets the keys back. */
  onDone: () => void;
}

/** What is in the folder, or what is selected and what can be done with it. */
export function FileFooter({
  entries,
  selected,
  sizes,
  space,
  commands,
  context,
  pasteCount,
  onForgetPaste,
  onClear,
  onDone,
}: FileFooterProps) {
  const { ssh, connected } = context;
  const shown = selected.length > 0 ? selected : entries;
  const { bytes, unknown, counting } = useMemo(() => {
    let bytes = 0;
    let unknown = 0;
    let counting = false;
    for (const entry of shown) {
      if (entry.kind !== "directory") {
        bytes += entry.size;
        continue;
      }
      const size = sizes.get(entry.path);
      if (isCounted(size)) bytes += size.size;
      else if (size) counting = true;
      else unknown++;
    }
    return { bytes, unknown, counting };
  }, [shown, sizes]);
  const kinds = useMemo(() => countKinds(shown), [shown]);
  const onlyFolders = unknown > 0 && bytes === 0;

  const summary = (
    <p role="status" className="min-w-0 truncate tabular-nums">
      {selected.length > 0 ? `${selected.length.toLocaleString("en-US")} selected` : kinds}
      {!onlyFolders && `, ${formatSize(bytes)}`}
      {unknown > 0 && !onlyFolders && <span className="hidden @2xl:inline"> without folders</span>}
    </p>
  );
  const measure = counting ? (
    <span className="flex shrink-0 items-center gap-1.5 text-blue-ink">
      <Spinner className="size-3" />
      Counting
    </span>
  ) : (
    unknown > 0 &&
    ssh && (
      <Button
        variant="link"
        size="xs"
        disabled={!connected}
        onClick={() => {
          commands.measure(shown);
          onDone();
        }}
        title="Count what is in the folders"
      >
        Calculate
      </Button>
    )
  );

  const tool = (label: string, Icon: LucideIcon, run: () => void, keys?: string, destructive?: boolean) => (
    <Button
      variant="ghost"
      size="sm"
      className={destructive ? "px-2 text-danger-ink hover:bg-danger-soft hover:text-danger-ink" : "px-2"}
      disabled={!connected}
      onClick={() => {
        run();
        onDone();
      }}
      aria-label={label}
      title={keys ? `${label} (${keys})` : label}
    >
      <Icon />
      <span className="hidden @5xl:inline">{label}</span>
    </Button>
  );

  return (
    // Room on the right for the floating AI button
    <div className="flex h-12 shrink-0 items-center gap-2 border-t border-border pr-20 pl-4 text-xs text-muted-foreground">
      {selected.length === 0 ? (
        <>
          {summary}
          {measure}
          {pasteCount > 0 && (
            <div className="flex shrink-0 items-center">
              <Button
                variant="secondary"
                size="xs"
                disabled={!connected}
                onClick={() => {
                  commands.paste(context.folder);
                  onDone();
                }}
                title={`Paste here (${KEYS.paste})`}
              >
                <ClipboardPaste />
                Paste {plural(pasteCount, "item")}
              </Button>
              <Button variant="ghost" size="icon-xs" onClick={onForgetPaste} aria-label="Don't paste" title="Don't paste">
                <X />
              </Button>
            </div>
          )}
          {space && (
            <p className="ml-auto shrink-0 tabular-nums" title={`${formatSize(space.total)} in total`}>
              {formatSize(space.free)} free
            </p>
          )}
        </>
      ) : (
        <>
          <Button variant="ghost" size="icon-xs" onClick={onClear} aria-label="Select nothing" title="Select nothing (Esc)">
            <X />
          </Button>
          {summary}
          {measure}
          <div role="toolbar" aria-label="Actions for the selection" className="ml-auto flex shrink-0 items-center">
            {ssh && tool("Copy", Copy, () => commands.copy(selected), KEYS.copy)}
            {ssh && tool("Cut", Scissors, () => commands.cut(selected), KEYS.cut)}
            {ssh && context.canPaste && tool("Paste", ClipboardPaste, () => commands.paste(context.folder), KEYS.paste)}
            {ssh && tool("Compress", Package, () => commands.compress(selected))}
            {(ssh || selected.every((e) => e.kind === "file")) &&
              tool("Download", Download, () => commands.download(selected))}
            {ssh && tool("Permissions", ShieldCheck, () => commands.permissions(selected))}
            {tool("Delete", Trash2, () => commands.remove(selected), KEYS.delete, true)}
            <MenuButton groups={entryMenu(selected, commands, context)} onClosed={onDone}>
              <Button variant="ghost" size="icon-sm" aria-label="More actions" title="More actions">
                <Ellipsis />
              </Button>
            </MenuButton>
          </div>
        </>
      )}
    </div>
  );
}
