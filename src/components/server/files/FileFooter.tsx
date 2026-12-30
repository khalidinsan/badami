import { useMemo } from "react";
import {
  ClipboardPaste,
  Copy,
  Download,
  Ellipsis,
  Scissors,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { EASE_OUT } from "@/components/ui/motion";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import type { FileEntry } from "@/types/server";
import { MenuButton } from "./FileMenu";
import { selectionMenu, type FileCommands, type MenuContext } from "./fileMenus";
import { countKinds, formatSize, plural } from "./format";
import { KEYS } from "./shortcuts";
import { isCounted, isCounting, type FolderSize } from "./useFolderSizes";

interface FileFooterProps {
  entries: FileEntry[];
  selected: FileEntry[];
  sizes: ReadonlyMap<string, FolderSize>;
  space: { free: number; total: number } | null;
  commands: FileCommands;
  context: MenuContext;
  onStopMeasure: (entry: FileEntry) => void;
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
  onStopMeasure,
  onForgetPaste,
  onClear,
  onDone,
}: FileFooterProps) {
  const { ssh, connected, pasteCount } = context;
  const shown = selected.length > 0 ? selected : entries;
  const { bytes, unknown, counting } = useMemo(() => {
    let bytes = 0;
    let unknown = 0;
    const counting: FileEntry[] = [];
    for (const entry of shown) {
      if (entry.kind !== "directory") {
        bytes += entry.size;
        continue;
      }
      const size = sizes.get(entry.path);
      if (isCounted(size)) bytes += size.size;
      else if (isCounting(size)) counting.push(entry);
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
  const measure = counting.length > 0 ? (
    <span className="flex shrink-0 items-center gap-1.5 font-medium text-blue-ink">
      <Spinner className="size-3" />
      Counting {plural(counting.length, "folder")}
      <Tip label="Stop counting">
        <Button variant="ghost" size="icon-xs" aria-label="Stop counting" onClick={() => counting.forEach(onStopMeasure)}>
          <X />
        </Button>
      </Tip>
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
      >
        Calculate
      </Button>
    )
  );

  const tool = (label: string, Icon: LucideIcon, run: () => void, keys?: string, destructive?: boolean) => (
    <Tip label={label} keys={keys}>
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
      >
        <Icon />
        <span className="hidden @2xl:inline">{label}</span>
      </Button>
    </Tip>
  );

  return (
    // Room on the right for the floating AI button
    <motion.div
      // The bar of the selection slides up over the foot
      key={selected.length > 0 ? "selection" : "folder"}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: EASE_OUT }}
      className="flex h-12 shrink-0 items-center gap-2 border-t border-border pr-20 pl-4 text-xs text-muted-foreground"
    >
      {selected.length === 0 ? (
        <>
          {summary}
          {measure}
          {pasteCount > 0 && (
            <div className="flex shrink-0 items-center">
              <Tip label="Paste here" keys={KEYS.paste}>
                <Button
                  variant="secondary"
                  size="sm"
                  className="motion-mark"
                  disabled={!connected}
                  onClick={() => {
                    commands.paste(context.folder);
                    onDone();
                  }}
                >
                  <ClipboardPaste />
                  Paste {plural(pasteCount, "item")}
                </Button>
              </Tip>
              <Tip label="Don't paste">
                <Button variant="ghost" size="icon-xs" onClick={onForgetPaste} aria-label="Don't paste">
                  <X />
                </Button>
              </Tip>
            </div>
          )}
          {space && (
            <Tip label={`${formatSize(space.total)} in total`}>
              <p className="ml-auto shrink-0 tabular-nums">{formatSize(space.free)} free</p>
            </Tip>
          )}
        </>
      ) : (
        <>
          <Tip label="Select nothing" keys="Esc">
            <Button variant="ghost" size="icon-xs" onClick={onClear} aria-label="Select nothing">
              <X />
            </Button>
          </Tip>
          {summary}
          {measure}
          <div role="toolbar" aria-label="Actions for the selection" className="ml-auto flex shrink-0 items-center">
            {ssh && tool("Copy", Copy, () => commands.copy(selected), KEYS.copy)}
            {ssh && tool("Cut", Scissors, () => commands.cut(selected), KEYS.cut)}
            {(ssh || selected.every((e) => e.kind === "file")) &&
              tool("Download", Download, () => commands.download(selected))}
            {tool("Delete", Trash2, () => commands.remove(selected), KEYS.delete, true)}
            <MenuButton tip="More actions" menu={() => selectionMenu(selected, commands, context)} onClosed={onDone}>
              <Button variant="ghost" size="icon-sm" aria-label="More actions">
                <Ellipsis />
              </Button>
            </MenuButton>
          </div>
        </>
      )}
    </motion.div>
  );
}
