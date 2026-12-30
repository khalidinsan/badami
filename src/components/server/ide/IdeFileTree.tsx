import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Database,
  File,
  FileCode,
  FileImage,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderPlus,
  Link,
  Link2,
  Paperclip,
  Pencil,
  RefreshCw,
  Settings,
  TextCursorInput,
  Trash2,
} from "lucide-react";
import { motion } from "framer-motion";
import { toast } from "sonner";
import { useTabActive } from "@/components/layout/TabActive";
import { Button } from "@/components/ui/button";
import type { MenuAction, MenuDef } from "@/components/ui/menu";
import { Collapse, EASE_OUT } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { toastError } from "@/lib/errors";
import { explainRefusal, serverErrorText } from "@/lib/serverErrors";
import { cn } from "@/lib/utils";
import { baseName, isWithin } from "@/stores/ideStore";
import type { FileEntry } from "@/types/server";
import { DeleteDialog } from "../files/dialogs/DeleteDialog";
import { FileMenu } from "../files/FileMenu";
import { useTreeShowsHidden } from "../files/hiddenFiles";
import { useIdeSession, useIdeStore } from "./ideSession";

const FILE_ICONS: [icon: typeof File, extensions: string[]][] = [
  [FileCode, ["ts", "tsx", "js", "jsx", "py", "rs", "go", "php", "html", "css", "scss", "sh", "bash"]],
  [FileJson, ["json"]],
  [Settings, ["yaml", "yml", "toml"]],
  [FileText, ["md", "txt"]],
  [Database, ["sql"]],
  [FileImage, ["png", "jpg", "svg"]],
];

function getFileIcon(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return FILE_ICONS.find(([, extensions]) => extensions.includes(ext))?.[0] ?? File;
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
/** Larger folders open at once: moving that many rows is not smooth */
const ANIMATED_ROWS = 100;
const GLOW_MS = 1200;
const indent = (level: number) => ({ paddingLeft: `${level * 14 + 8}px` });

interface Listing {
  children?: FileEntry[];
  error?: string;
}

type NameInput =
  | { dir: string; type: "file" }
  | { dir: string; type: "folder" }
  | { dir: string; type: "rename"; entry: FileEntry };

interface Props {
  workingDir: string;
  /** Expand the folders down to this file */
  reveal: { path: string } | null;
  onAttachFile: (path: string, name: string) => void;
  onDragStateChange: (dragging: boolean) => void;
}

/** Files of the working folder. Mount it with the folder as key. */
export function IdeFileTree({ workingDir, reveal, onAttachFile, onDragStateChange }: Props) {
  const session = useIdeSession();
  const { isActive } = useTabActive();
  const activeFile = useIdeStore((s) => s.activeFile);
  const openingPath = useIdeStore((s) => s.openingPath);
  const treeVersion = useIdeStore((s) => s.treeVersion);
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [dragging, setDragging] = useState<{ name: string; x: number; y: number } | null>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  /** What the menu is about. It stays while the menu fades out. */
  const [menuDef, setMenuDef] = useState<() => MenuDef>(() => () => ({ groups: [] }));
  const menuOpener = useRef<HTMLElement | null>(null);
  /** Waits for the answer to "Delete it?" */
  const [asking, setAsking] = useState<FileEntry | null>(null);
  /** Just made or renamed: lights up once */
  const [fresh, setFresh] = useState<string | null>(null);
  const showHidden = useTreeShowsHidden();
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => setFresh(null), GLOW_MS);
    return () => clearTimeout(timer);
  }, [fresh]);
  const [nameInput, setNameInput] = useState<NameInput | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const requests = useRef(new Map<string, number>());

  /** Read a folder. What it showed before stays until the answer is in. */
  const load = useCallback(
    async (dir: string) => {
      const request = (requests.current.get(dir) ?? 0) + 1;
      requests.current.set(dir, request);
      let listing: Listing;
      try {
        listing = { children: await session.listDir(dir) };
      } catch (err) {
        listing = { error: serverErrorText(err) };
      }
      if (requests.current.get(dir) === request) {
        setListings((prev) => ({ ...prev, [dir]: listing }));
      }
    },
    [session],
  );

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  useEffect(() => {
    for (const dir of [workingDir, ...expandedRef.current]) void load(dir);
  }, [load, workingDir, treeVersion]);

  const expand = useCallback(
    (dirs: string[]) => {
      const closed = dirs.filter((dir) => !expandedRef.current.has(dir));
      if (closed.length === 0) return;
      setExpanded((prev) => new Set([...prev, ...closed]));
      for (const dir of closed) void load(dir);
    },
    [load],
  );

  const collapse = (dir: string) =>
    setExpanded((prev) => new Set([...prev].filter((path) => path !== dir)));

  useEffect(() => {
    if (!reveal || !isWithin(reveal.path, workingDir)) return;
    const dirs: string[] = [];
    for (let dir = parentOf(reveal.path); isWithin(dir, workingDir); dir = parentOf(dir)) {
      if (dir === workingDir || dir === "/") break;
      dirs.push(dir);
    }
    expand(dirs);
  }, [reveal, workingDir, expand]);

  // ── File operations ───────────────────────────────────────────────

  const askName = (input: NameInput) => {
    if (input.type !== "rename" && input.dir !== workingDir) expand([input.dir]);
    setNameInput(input);
  };

  const submitName = async (input: NameInput, name: string) => {
    if (input.type === "file") await session.createFile(input.dir, name);
    else if (input.type !== "rename") await session.createFolder(input.dir, name);
    else if (name !== input.entry.name) {
      await session.renameEntry(input.entry.path, input.dir, name);
    }
    setNameInput(null);
    await load(input.dir);
    setFresh(`${input.dir.replace(/\/$/, "")}/${name}`);
  };

  const remove = async (entry: FileEntry) => {
    if (deleting) return;
    setDeleting(entry.path);
    try {
      await session.deleteEntry(entry);
      collapse(entry.path);
      toast.success(`Deleted ${entry.name}`);
    } catch (err) {
      toastError(`Couldn't delete ${entry.name}`, serverErrorText(err));
    } finally {
      setDeleting(null);
    }
    // Also after a failure: part of a folder may be gone.
    await load(parentOf(entry.path));
  };

  const relativePath = (path: string) => path.slice(workingDir.replace(/\/$/, "").length + 1);
  /** Once the menu has let go of the focus, or the name field would lose it again */
  const nameSoon = (input: NameInput) => () => requestAnimationFrame(() => askName(input));
  const createItems = (dir: string): MenuAction[] => [
    { label: "New file", icon: FilePlus, takesFocus: true, onSelect: nameSoon({ type: "file", dir }) },
    { label: "New folder", icon: FolderPlus, takesFocus: true, onSelect: nameSoon({ type: "folder", dir }) },
  ];

  const entryMenu = (entry: FileEntry): MenuDef => {
    const { path, name } = entry;
    const isFolder = entry.kind === "directory";
    const isOpen = expanded.has(path);
    return {
      header: {
        lead: isFolder ? Folder : getFileIcon(name),
        title: name,
        subtitle: isFolder ? `Folder, ${isOpen ? "open" : "closed"}` : parentOf(path) === workingDir ? workingDir : relativePath(path),
      },
      tiles: isFolder
        ? [
            ...createItems(path),
            isOpen
              ? { label: "Collapse", icon: ChevronsDownUp, onSelect: () => collapse(path) }
              : { label: "Expand", icon: ChevronsUpDown, onSelect: () => expand([path]) },
          ]
        : [],
      groups: [
        {
          items: isFolder
            ? [isOpen && { label: "Refresh", icon: RefreshCw, onSelect: () => void load(path) }]
            : [
                { label: "Open", icon: Pencil, keys: "↩", onSelect: () => void session.openFile(path) },
                { label: "Attach to AI", icon: Paperclip, onSelect: () => onAttachFile(path, name) },
              ],
        },
        {
          items: [
            {
              label: "Rename",
              icon: TextCursorInput,
              takesFocus: true,
              onSelect: nameSoon({ type: "rename", dir: parentOf(path), entry }),
            },
            { label: "Copy path", icon: Link, onSelect: () => void session.copyPath(path) },
            { label: "Copy relative path", icon: Link2, onSelect: () => void session.copyPath(relativePath(path)) },
          ],
        },
      ],
      danger: [{ label: "Delete", icon: Trash2, danger: true, onSelect: () => !deleting && setAsking(entry) }],
    };
  };

  const openMenu = (e: React.MouseEvent, menu: () => MenuDef) => {
    e.preventDefault();
    e.stopPropagation();
    menuOpener.current = (e.target as HTMLElement).closest("button");
    setMenuDef(() => menu);
    setMenuAt({ x: e.clientX, y: e.clientY });
  };

  // Pointer-based drag (bypasses Tauri DnD interception)
  const startDrag = (e: React.PointerEvent, entry: FileEntry) => {
    if (entry.kind === "directory" || e.button !== 0) return;
    const { clientX: startX, clientY: startY } = e;
    let isDragging = false;

    const handleMove = (ev: PointerEvent) => {
      if (!isDragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
        isDragging = true;
        onDragStateChange(true);
        document.body.style.cursor = "copy";
        document.body.style.webkitUserSelect = "none";
      }
      if (isDragging) setDragging({ name: entry.name, x: ev.clientX, y: ev.clientY });
    };

    const finish = (ev: PointerEvent) => {
      document.removeEventListener("pointermove", handleMove);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", finish);
      if (!isDragging) return;
      document.body.style.cursor = "";
      document.body.style.webkitUserSelect = "";
      const target = document.elementFromPoint(ev.clientX, ev.clientY);
      if (ev.type === "pointerup" && target?.closest("[data-ide-drop-zone]")) {
        onAttachFile(entry.path, entry.name);
      }
      setDragging(null);
      onDragStateChange(false);
    };

    document.addEventListener("pointermove", handleMove);
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", finish);
  };

  // ── Rows ──────────────────────────────────────────────────────────

  const renderNameInput = (input: NameInput) => (
    <NameField
      initial={input.type === "rename" ? input.entry.name : ""}
      label={
        input.type === "rename" ? "New name" : input.type === "file" ? "File name" : "Folder name"
      }
      onSubmit={(name) => submitName(input, name)}
      onCancel={() => setNameInput(null)}
    />
  );

  const renderDir = (dir: string, level: number) => {
    const { children, error } = listings[dir] ?? {};
    const newEntry =
      nameInput && nameInput.type !== "rename" && nameInput.dir === dir ? (
        <div style={indent(level)} className="py-0.5 pr-2">
          {renderNameInput(nameInput)}
        </div>
      ) : null;

    if (error) {
      return (
        <Notice
          title={`Couldn't open ${baseName(dir)}`}
          className="my-1 px-3 py-2.5"
        >
          {explainRefusal(error, { username: session.username(), action: "read" }).text}
          <Button
            size="xs"
            variant="ghost"
            className="mt-1 -ml-2 flex text-blue-ink"
            onClick={() => {
              setListings((prev) => ({ ...prev, [dir]: {} }));
              void load(dir);
            }}
          >
            Try again
          </Button>
        </Notice>
      );
    }
    if (!children) {
      return (
        <div
          role="status"
          className="view-state-delayed space-y-3 py-2 pr-2"
          style={indent(level)}
        >
          <span className="sr-only">Loading files</span>
          {(level === 0 ? ["w-1/2", "w-2/3", "w-2/5", "w-3/5"] : ["w-1/2", "w-2/5"]).map((width) => (
            <Skeleton key={width} className={cn("h-3.5", width)} />
          ))}
        </div>
      );
    }
    const shown = showHidden ? children : children.filter((e) => !e.is_hidden);
    return (
      <>
        {newEntry}
        {shown.length === 0 && !newEntry && (
          <div className="py-1 text-xs text-muted-foreground" style={indent(level)}>
            {children.length === 0 ? "Empty folder" : "Only hidden files"}
          </div>
        )}
        {shown.map((entry) => renderEntry(entry, level))}
      </>
    );
  };

  const renderEntry = (entry: FileEntry, level: number) => {
    const isFolder = entry.kind === "directory";
    const isOpen = isFolder && expanded.has(entry.path);
    const FileIcon = getFileIcon(entry.name);
    const isBusy = openingPath === entry.path || deleting === entry.path;

    if (nameInput?.type === "rename" && nameInput.entry.path === entry.path) {
      return (
        <div key={entry.path} style={indent(level)} className="py-0.5 pr-2">
          {renderNameInput(nameInput)}
        </div>
      );
    }

    return (
      <div key={entry.path}>
        <button
          className={cn(
            "flex h-7 w-full items-center gap-1.5 rounded-lg pr-2 text-left text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
            !isFolder && entry.path === activeFile
              ? "bg-blue-soft font-medium text-blue-ink"
              : "hover:bg-well active:bg-track",
            entry.path === fresh && "motion-glow",
            deleting === entry.path && "opacity-50",
          )}
          style={indent(level)}
          title={entry.path}
          aria-expanded={isFolder ? isOpen : undefined}
          onClick={() => {
            if (!isFolder) void session.openFile(entry.path, true);
            else if (isOpen) collapse(entry.path);
            else expand([entry.path]);
          }}
          onDoubleClick={() => {
            if (!isFolder) void session.openFile(entry.path);
          }}
          onPointerDown={(e) => startDrag(e, entry)}
          onContextMenu={(e) => openMenu(e, () => entryMenu(entry))}
        >
          {isFolder ? (
            <ChevronRight
              className={cn(
                "size-3 shrink-0 text-muted-foreground transition-transform duration-200 ease-out-quint",
                isOpen && "rotate-90",
              )}
            />
          ) : (
            <span className="w-3 shrink-0" />
          )}
          {isBusy ? (
            <Spinner className="size-3.5 text-primary" />
          ) : isFolder ? (
            <Folder className="size-3.5 shrink-0 fill-primary text-primary" />
          ) : (
            <FileIcon className="size-3.5 shrink-0 text-ink-2" />
          )}
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          {isBusy && (
            <span role="status" className="shrink-0 text-[11px] font-medium text-blue-ink">
              {deleting === entry.path ? "Deleting" : "Opening"}
            </span>
          )}
        </button>
        {isFolder && (listings[entry.path]?.children?.length ?? 0) < ANIMATED_ROWS ? (
          <Collapse open={isOpen}>{renderDir(entry.path, level + 1)}</Collapse>
        ) : (
          isOpen && renderDir(entry.path, level + 1)
        )}
      </div>
    );
  };

  return (
    <>
      <div
        className="min-h-full px-2 pb-6"
        onContextMenu={(e) =>
          openMenu(e, () => ({
            groups: [
              { items: createItems(workingDir) },
              {
                items: [
                  {
                    label: "Refresh",
                    icon: RefreshCw,
                    onSelect: () => {
                      for (const dir of [workingDir, ...expanded]) void load(dir);
                    },
                  },
                ],
              },
            ],
          }))
        }
      >
        <div className="truncate px-2 pt-1 pb-1.5 text-[11px] font-semibold text-muted-foreground">
          {baseName(workingDir)}
        </div>
        {renderDir(workingDir, 0)}
      </div>
      {dragging && (
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.14, ease: EASE_OUT }}
          className="bg-lead elev-blue pointer-events-none fixed z-[200] flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px] font-semibold text-white"
          style={{ left: dragging.x + 12, top: dragging.y - 8 }}
        >
          <File className="size-3.5" />
          {dragging.name}
        </motion.div>
      )}
      <FileMenu
        at={isActive ? menuAt : null}
        menu={menuDef}
        onClose={() => setMenuAt(null)}
        onClosed={() => {
          if (document.activeElement === document.body) menuOpener.current?.focus();
        }}
      />
      {asking && (
        <DeleteDialog
          entries={[asking]}
          serverName={session.serverName()}
          username={session.username()}
          measure={session.measure}
          unsaved={session.unsavedIn(asking.path)}
          // The row tells how it goes
          onDelete={() => void remove(asking)}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );
}

interface NameFieldProps {
  initial: string;
  label: string;
  onSubmit: (name: string) => Promise<void>;
  onCancel: () => void;
}

/** Enter saves. Escape and clicking away cancel. The text stays when saving fails. */
function NameField({ initial, label, onSubmit, onCancel }: NameFieldProps) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const trimmed = name.trim();
    if (saving) return;
    if (!trimmed) return onCancel();
    if (trimmed.includes("/") || trimmed === "." || trimmed === "..") {
      setError("Use a name without slashes");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit(trimmed);
    } catch (err) {
      setError(explainRefusal(err).text);
      setSaving(false);
    }
  };

  return (
    <div>
      <input
        autoFocus
        value={name}
        readOnly={saving}
        aria-label={label}
        aria-invalid={!!error}
        placeholder={label}
        onFocus={(e) => {
          const dot = initial.lastIndexOf(".");
          e.target.setSelectionRange(0, dot > 0 ? dot : initial.length);
        }}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") void submit();
          if (e.key === "Escape" && !saving) onCancel();
        }}
        onBlur={(e) => {
          // Still focused: only the window lost focus.
          if (!saving && document.activeElement !== e.target) onCancel();
        }}
        className={cn(
          "h-7 w-full rounded-lg border bg-card transition-colors px-2 text-[13px] outline-none placeholder:text-muted-foreground",
          error ? "border-danger" : "border-ring",
          saving && "opacity-60",
        )}
      />
      {saving && (
        <p role="status" className="pt-1 text-[11px] text-muted-foreground">
          Saving the name
        </p>
      )}
      {error && (
        <p role="alert" className="pt-1 text-[11px] text-danger-ink">
          {error}
        </p>
      )}
    </div>
  );
}
