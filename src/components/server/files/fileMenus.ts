import {
  Calculator,
  ClipboardPaste,
  Code,
  Copy,
  Download,
  Eye,
  FileCode2,
  FilePlus,
  FolderOpen,
  FolderPlus,
  Info,
  Link,
  Link2,
  Package,
  PackageOpen,
  Pencil,
  RefreshCw,
  Scissors,
  ShieldCheck,
  SquareArrowOutUpRight,
  Terminal,
  Trash2,
  Upload,
  FolderUp,
  type LucideIcon,
} from "lucide-react";
import type { FileEntry } from "@/types/server";
import { isArchive } from "./format";
import { KEYS } from "./shortcuts";

export interface MenuAction {
  label: string;
  icon: LucideIcon;
  run: () => void;
  shortcut?: string;
  destructive?: boolean;
  disabled?: boolean;
}

/** Everything that can be done with files. The menus, the bar, and the keys all use it. */
export interface FileCommands {
  open: (entry: FileEntry) => void;
  edit: (entry: FileEntry) => void;
  preview: (entry: FileEntry) => void;
  openInCodeEditor: (entry: FileEntry) => void;
  openInTab: (path: string) => void;
  openInTerminal?: (path: string) => void;
  download: (entries: FileEntry[]) => void;
  copy: (entries: FileEntry[]) => void;
  cut: (entries: FileEntry[]) => void;
  paste: (folder: string) => void;
  compress: (entries: FileEntry[]) => void;
  extract: (entry: FileEntry) => void;
  measure: (entries: FileEntry[]) => void;
  rename: (entry: FileEntry) => void;
  permissions: (entries: FileEntry[]) => void;
  copyPaths: (entries: { path: string }[]) => void;
  /** Of the folder on screen when there are no entries */
  properties: (entries: FileEntry[]) => void;
  remove: (entries: FileEntry[]) => void;
  newFile: () => void;
  newFolder: () => void;
  newLink: () => void;
  uploadFiles: () => void;
  uploadFolder: () => void;
  downloadUrl: () => void;
  refresh: () => void;
}

export interface MenuContext {
  ssh: boolean;
  connected: boolean;
  /** Something of this server waits to be pasted */
  canPaste: boolean;
  folder: string;
}

type Item = MenuAction | false;

/** Leave out what doesn't apply, and disable what needs the server while it's away. */
const finish = (groups: Item[][], { connected }: MenuContext): MenuAction[][] =>
  groups
    .map((group) => group.filter((item) => item !== false))
    .filter((group) => group.length > 0)
    .map((group) => group.map((item) => ({ ...item, disabled: item.disabled || !connected })));

export function entryMenu(entries: FileEntry[], c: FileCommands, ctx: MenuContext): MenuAction[][] {
  const { ssh } = ctx;
  const one = entries.length === 1 ? entries[0] : null;
  const isDir = one?.kind === "directory";
  const isFile = one?.kind === "file";
  // FTP has no way to download a folder or to tell where a link leads.
  const canDownload = ssh || entries.every((e) => e.kind === "file");
  const { openInTerminal } = c;

  return finish(
    [
      [
        !!one && !isFile && { label: "Open", icon: FolderOpen, run: () => c.open(one), shortcut: KEYS.open },
        !!one && isFile && ssh && { label: "Edit", icon: FileCode2, run: () => c.edit(one) },
        !!one && isFile && ssh && { label: "Preview", icon: Eye, run: () => c.preview(one) },
        !!one && isFile && { label: "Open in code editor", icon: Code, run: () => c.openInCodeEditor(one) },
        !!one && isDir && { label: "Open in new tab", icon: SquareArrowOutUpRight, run: () => c.openInTab(one.path) },
        !!one &&
          isDir &&
          !!openInTerminal && { label: "Open in terminal", icon: Terminal, run: () => openInTerminal(one.path) },
        canDownload && { label: "Download", icon: Download, run: () => c.download(entries) },
      ],
      [
        ssh && { label: "Copy", icon: Copy, run: () => c.copy(entries), shortcut: KEYS.copy },
        ssh && { label: "Cut", icon: Scissors, run: () => c.cut(entries), shortcut: KEYS.cut },
        ssh &&
          !!one &&
          isDir &&
          ctx.canPaste && { label: "Paste into folder", icon: ClipboardPaste, run: () => c.paste(one.path) },
        ssh && { label: "Compress", icon: Package, run: () => c.compress(entries) },
        ssh &&
          !!one &&
          isFile &&
          isArchive(one.name) && { label: "Extract", icon: PackageOpen, run: () => c.extract(one) },
      ],
      [
        !!one && { label: "Rename", icon: Pencil, run: () => c.rename(one), shortcut: KEYS.rename },
        ssh && { label: "Permissions", icon: ShieldCheck, run: () => c.permissions(entries) },
        ssh &&
          entries.some((e) => e.kind === "directory") && {
            label: "Calculate size",
            icon: Calculator,
            run: () => c.measure(entries),
          },
        { label: one ? "Copy path" : "Copy paths", icon: Link, run: () => c.copyPaths(entries) },
        { label: "Properties", icon: Info, run: () => c.properties(entries) },
      ],
      [{ label: "Delete", icon: Trash2, run: () => c.remove(entries), shortcut: KEYS.delete, destructive: true }],
    ],
    ctx,
  );
}

export function newMenu(c: FileCommands, ctx: MenuContext): MenuAction[][] {
  return finish(
    [
      [
        ctx.ssh && { label: "New file", icon: FilePlus, run: c.newFile },
        { label: "New folder", icon: FolderPlus, run: c.newFolder, shortcut: KEYS.newFolder },
        ctx.ssh && { label: "New symbolic link", icon: Link2, run: c.newLink },
      ],
    ],
    ctx,
  );
}

export function uploadMenu(c: FileCommands, ctx: MenuContext): MenuAction[][] {
  return finish(
    [
      [
        { label: "Upload files", icon: Upload, run: c.uploadFiles },
        ctx.ssh && { label: "Upload folder", icon: FolderUp, run: c.uploadFolder },
      ],
      [ctx.ssh && { label: "Download from a link", icon: Link, run: c.downloadUrl }],
    ],
    ctx,
  );
}

export function folderMenu(c: FileCommands, ctx: MenuContext): MenuAction[][] {
  const { folder } = ctx;
  const { openInTerminal } = c;
  return [
    ...newMenu(c, ctx),
    ...finish(
      [
        [
          ctx.ssh && {
            label: "Paste",
            icon: ClipboardPaste,
            run: () => c.paste(folder),
            shortcut: KEYS.paste,
            disabled: !ctx.canPaste,
          },
        ],
      ],
      ctx,
    ),
    ...uploadMenu(c, ctx),
    ...finish(
      [
        [
          { label: "Refresh", icon: RefreshCw, run: c.refresh },
          { label: "Open in new tab", icon: SquareArrowOutUpRight, run: () => c.openInTab(folder) },
          !!openInTerminal && { label: "Open in terminal", icon: Terminal, run: () => openInTerminal(folder) },
          { label: "Copy path", icon: Link, run: () => c.copyPaths([{ path: folder }]) },
          ctx.ssh && { label: "Properties", icon: Info, run: () => c.properties([]) },
        ],
      ],
      ctx,
    ),
  ];
}
