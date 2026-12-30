import {
  Calculator,
  ClipboardPaste,
  CloudDownload,
  Code,
  Copy,
  Download,
  Eye,
  FilePlus,
  Files,
  FolderOpen,
  FolderPlus,
  FolderUp,
  HardDrive,
  History,
  Home,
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
  TextCursorInput,
  Trash2,
  Upload,
} from "lucide-react";
import type { MenuAction, MenuDef, MenuGroup } from "@/components/ui/menu";
import { baseName } from "@/lib/remoteFiles";
import type { FileEntry } from "@/types/server";
import { fileIcon } from "./fileIcon";
import { formatSize, isArchive, isImage, plural, shortTime } from "./format";
import { KEYS } from "./shortcuts";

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
  serverName: string;
  /** How many items of this server wait to be pasted */
  pasteCount: number;
  folder: string;
}

type Item = MenuAction | false;

/** What works without the server */
const OFFLINE = /^(Copy paths?|Hidden files|Transfer history)$/;

/** While the server is away, everything that needs it rests, and the menu says why. */
function resting(menu: MenuDef, { connected }: MenuContext): MenuDef {
  if (connected) return menu;
  const rest = <T extends Item | null | undefined>(item: T): T =>
    item && !OFFLINE.test(item.label) ? { ...item, disabled: true } : item;
  return {
    ...menu,
    tiles: menu.tiles?.map(rest),
    danger: menu.danger?.map(rest),
    groups: menu.groups.map(({ items, label }, i) => ({
      label: i === 0 ? "Not connected" : label,
      items: items.map(rest),
    })),
  };
}

/** What the header says below the name */
function aboutEntry(entry: FileEntry, { ssh, serverName }: MenuContext): string {
  const changed = shortTime(entry).replace(/^Today/, "today");
  const what =
    entry.kind === "directory" ? "Folder" : entry.kind === "symlink" ? "Symbolic link" : formatSize(entry.size);
  if (!ssh) return `${what}, on ${serverName}`;
  return changed ? `${what}, changed ${changed}` : what;
}

const paste = (c: FileCommands, folder: string, label: string, keys?: string): MenuAction => ({
  label,
  icon: ClipboardPaste,
  keys,
  onSelect: () => c.paste(folder),
});
const pasteLabel = ({ pasteCount }: MenuContext) => (pasteCount > 0 ? `Paste ${plural(pasteCount, "item")}` : "Paste");

const compressItem = (entries: FileEntry[], c: FileCommands): MenuAction => ({
  label: "Compress",
  icon: Package,
  onSelect: () => c.compress(entries),
});

/** Right click on rows, or the dots of one. */
export function entryMenu(entries: FileEntry[], c: FileCommands, ctx: MenuContext): MenuDef {
  const { ssh } = ctx;
  const one = entries.length === 1 ? entries[0] : null;
  const kind = one?.kind;
  const isFile = kind === "file";
  const isDir = kind === "directory";
  const archive = isFile && isArchive(one!.name);
  const image = isFile && isImage(one!.name);
  // FTP has no way to download a folder or to tell where a link leads.
  const canDownload = ssh || entries.every((e) => e.kind === "file");
  const { openInTerminal } = c;

  // Return opens a file in the way that fits it, so its key is on that action.
  const edit: Item = !!one && isFile && ssh && {
    label: "Edit",
    icon: Pencil,
    keys: archive || image ? undefined : KEYS.open,
    onSelect: () => c.edit(one),
  };
  const open: Item = !!one && !isFile && { label: "Open", icon: FolderOpen, keys: KEYS.open, onSelect: () => c.open(one) };
  const download: Item = canDownload && { label: "Download", icon: Download, onSelect: () => c.download(entries) };
  const copy: Item = ssh && { label: "Copy", icon: Copy, keys: KEYS.copy, onSelect: () => c.copy(entries) };
  const cut: Item = ssh && { label: "Cut", icon: Scissors, keys: KEYS.cut, onSelect: () => c.cut(entries) };

  let tiles: Item[] = [];
  if (ssh && !one) tiles = [copy, cut, download];
  else if (ssh && one && kind === "symlink") tiles = [open, copy, download];
  else if (ssh && one && isDir) {
    tiles = [
      open,
      !!openInTerminal && { label: "Terminal", icon: Terminal, onSelect: () => openInTerminal(one.path) },
      download,
    ];
  } else if (ssh && one) {
    tiles = [
      archive ? { label: "Extract", icon: PackageOpen, keys: KEYS.open, onSelect: () => c.extract(one) } : edit,
      { label: "Preview", icon: Eye, keys: image ? KEYS.open : undefined, onSelect: () => c.preview(one) },
      download,
    ];
  }
  /** No action stands twice in a menu */
  const unlessTile = (item: Item): Item => !tiles.includes(item) && item;

  return resting(
    {
      header: one
        ? { lead: fileIcon(one), title: one.name, subtitle: aboutEntry(one, ctx) }
        : {
            lead: Files,
            title: plural(entries.length, "item"),
            subtitle: entries.slice(0, 10).map((e) => e.name).join(", "),
          },
      tiles,
      groups: [
        {
          items: [
            unlessTile(open),
            unlessTile(edit),
            !!one && isFile && { label: "Open in code editor", icon: Code, onSelect: () => c.openInCodeEditor(one) },
            !!one && isDir && {
              label: "Open in new tab",
              icon: SquareArrowOutUpRight,
              onSelect: () => c.openInTab(one.path),
            },
            unlessTile(download),
          ],
        },
        {
          items: [
            unlessTile(copy),
            unlessTile(cut),
            ssh && !!one && isDir && ctx.pasteCount > 0 && paste(c, one.path, "Paste into folder"),
            ssh && !!one && compressItem(entries, c),
          ],
        },
        { items: [ssh && !one && compressItem(entries, c), ...restOfEntryMenu(entries, c, ctx)] },
      ],
      danger: [{ label: "Delete", icon: Trash2, keys: KEYS.delete, danger: true, onSelect: () => c.remove(entries) }],
    },
    ctx,
  );
}

function restOfEntryMenu(entries: FileEntry[], c: FileCommands, { ssh }: MenuContext): Item[] {
  const one = entries.length === 1 ? entries[0] : null;
  return [
    !!one && { label: "Rename", icon: TextCursorInput, keys: KEYS.rename, onSelect: () => c.rename(one) },
    ssh && { label: "Permissions", icon: ShieldCheck, onSelect: () => c.permissions(entries) },
    ssh && entries.some((e) => e.kind === "directory") && {
      label: "Calculate size",
      icon: Calculator,
      onSelect: () => c.measure(entries),
    },
    { label: one ? "Copy path" : "Copy paths", icon: Link, onSelect: () => c.copyPaths(entries) },
    { label: "Properties", icon: Info, onSelect: () => c.properties(entries) },
  ];
}

/** The dots of the selection bar: only what the bar itself doesn't show. */
export function selectionMenu(entries: FileEntry[], c: FileCommands, ctx: MenuContext): MenuDef {
  return resting(
    {
      groups: [
        { items: [ctx.ssh && ctx.pasteCount > 0 && paste(c, ctx.folder, pasteLabel(ctx), KEYS.paste)] },
        { items: [ctx.ssh && compressItem(entries, c), ...restOfEntryMenu(entries, c, ctx)] },
      ],
    },
    ctx,
  );
}

const newFile = (c: FileCommands): MenuAction => ({ label: "New file", icon: FilePlus, onSelect: c.newFile });
const newRest = (c: FileCommands, { ssh }: MenuContext): Item[] => [
  { label: "New folder", icon: FolderPlus, keys: KEYS.newFolder, onSelect: c.newFolder },
  ssh && { label: "New symbolic link", icon: Link2, onSelect: c.newLink },
];
const uploadFiles = (c: FileCommands): MenuAction => ({ label: "Upload files", icon: Upload, onSelect: c.uploadFiles });
const uploadRest = (c: FileCommands): MenuAction[] => [
  { label: "Upload a folder", icon: FolderUp, onSelect: c.uploadFolder },
];
const downloadUrl = (c: FileCommands): MenuAction => ({
  label: "Download from a link",
  icon: CloudDownload,
  onSelect: c.downloadUrl,
});

export const newMenu = (c: FileCommands, ctx: MenuContext): MenuDef =>
  resting({ groups: [{ items: [ctx.ssh && newFile(c), ...newRest(c, ctx)] }] }, ctx);

export const uploadMenu = (c: FileCommands, ctx: MenuContext): MenuDef =>
  resting(
    {
      groups: [
        { items: [uploadFiles(c), ...(ctx.ssh ? uploadRest(c) : [])] },
        { items: [ctx.ssh && downloadUrl(c)] },
      ],
    },
    ctx,
  );

const hereGroup = (c: FileCommands, { ssh, folder }: MenuContext, extra: Item[] = []): Item[] => [
  { label: "Open in new tab", icon: SquareArrowOutUpRight, onSelect: () => c.openInTab(folder) },
  ...extra,
  { label: "Copy path", icon: Link, onSelect: () => c.copyPaths([{ path: folder }]) },
  ssh && { label: "Properties", icon: Info, onSelect: () => c.properties([]) },
];

/** Right click beside the rows: about the folder itself. */
export function folderMenu(c: FileCommands, ctx: MenuContext): MenuDef {
  const { ssh, folder } = ctx;
  const { openInTerminal } = c;
  return resting(
    {
      header: { lead: FolderOpen, title: folder === "/" ? "Top folder" : baseName(folder), subtitle: folder },
      tiles: ssh
        ? [
            newFile(c),
            { label: "Upload", icon: Upload, onSelect: c.uploadFiles },
            !!openInTerminal && { label: "Terminal", icon: Terminal, onSelect: () => openInTerminal(folder) },
          ]
        : [],
      groups: [
        {
          items: [
            ...newRest(c, ctx),
            !ssh && uploadFiles(c),
            ssh && { ...paste(c, folder, pasteLabel(ctx), KEYS.paste), disabled: ctx.pasteCount === 0 },
          ],
        },
        { items: ssh ? [...uploadRest(c), downloadUrl(c)] : [] },
        { items: [{ label: "Refresh", icon: RefreshCw, onSelect: c.refresh }, ...hereGroup(c, ctx)] },
      ],
    },
    ctx,
  );
}

/** The dots of the toolbar. What has its own button there is left out. */
export function moreMenu(
  c: FileCommands,
  ctx: MenuContext,
  view: {
    home: string | null;
    onNavigate: (path: string) => void;
    showHidden: boolean;
    onToggleHidden: () => void;
    historyOpen: boolean;
    onToggleHistory: () => void;
  },
): MenuDef {
  const { home, onNavigate } = view;
  const { openInTerminal } = c;
  const groups: MenuGroup[] = [
    {
      items: [
        !!home && { label: "Home folder", icon: Home, onSelect: () => onNavigate(home) },
        { label: "Top folder", icon: HardDrive, onSelect: () => onNavigate("/") },
      ],
    },
    {
      items: [
        { label: "Hidden files", icon: Eye, checked: view.showHidden, mark: "switch", stay: true, onSelect: view.onToggleHidden },
        { label: "Transfer history", icon: History, checked: view.historyOpen, mark: "switch", stay: true, onSelect: view.onToggleHistory },
      ],
    },
    {
      items: hereGroup(c, ctx, [
        !!openInTerminal && { label: "Open in terminal", icon: Terminal, onSelect: () => openInTerminal(ctx.folder) },
      ]),
    },
  ];
  return resting({ groups }, ctx);
}
