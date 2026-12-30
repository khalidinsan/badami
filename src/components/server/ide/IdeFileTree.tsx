import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  Database,
  File,
  FileCode,
  FileImage,
  FileJson,
  FileText,
  Folder,
  Settings,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState } from "@/components/ui/view-state";
import { toastError } from "@/lib/errors";
import { serverErrorText } from "@/lib/serverErrors";
import { cn } from "@/lib/utils";
import { baseName, isWithin } from "@/stores/ideStore";
import type { FileEntry } from "@/types/server";
import { IdeMenu, type IdeMenuItem } from "./IdeMenu";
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
  const activeFile = useIdeStore((s) => s.activeFile);
  const openingPath = useIdeStore((s) => s.openingPath);
  const treeVersion = useIdeStore((s) => s.treeVersion);
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [dragging, setDragging] = useState<{ name: string; x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: IdeMenuItem[] } | null>(null);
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
  };

  const remove = async (entry: FileEntry) => {
    if (deleting) return;
    setDeleting(entry.path);
    try {
      if (await session.deleteEntry(entry)) collapse(entry.path);
    } catch (err) {
      toastError(`Couldn't delete ${entry.name}`, serverErrorText(err));
    } finally {
      setDeleting(null);
    }
    // Also after a failure: part of a folder may be gone.
    await load(parentOf(entry.path));
  };

  const createItems = (dir: string): IdeMenuItem[] => [
    { label: "New file", onSelect: () => askName({ type: "file", dir }) },
    { label: "New folder", onSelect: () => askName({ type: "folder", dir }) },
  ];

  const entryItems = (entry: FileEntry): IdeMenuItem[] => {
    const { path, name } = entry;
    const isOpen = expanded.has(path);
    return [
      ...(entry.kind === "directory"
        ? [
            ...createItems(path),
            "separator" as const,
            isOpen
              ? { label: "Collapse", onSelect: () => collapse(path) }
              : { label: "Expand", onSelect: () => expand([path]) },
            ...(isOpen ? [{ label: "Refresh", onSelect: () => void load(path) }] : []),
          ]
        : [
            { label: "Open", onSelect: () => void session.openFile(path) },
            { label: "Attach to AI", onSelect: () => onAttachFile(path, name) },
          ]),
      "separator",
      {
        label: "Rename",
        onSelect: () => askName({ type: "rename", dir: parentOf(path), entry }),
      },
      { label: "Delete", destructive: true, onSelect: () => void remove(entry) },
      "separator",
      { label: "Copy path", onSelect: () => void session.copyPath(path) },
      {
        label: "Copy relative path",
        onSelect: () =>
          void session.copyPath(path.slice(workingDir.replace(/\/$/, "").length + 1)),
      },
    ];
  };

  const openMenu = (e: React.MouseEvent, items: IdeMenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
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
        <ErrorState
          compact
          title={`Couldn't open ${baseName(dir)}`}
          error={error}
          onRetry={() => {
            setListings((prev) => ({ ...prev, [dir]: {} }));
            void load(dir);
          }}
        />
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
    return (
      <>
        {newEntry}
        {children.length === 0 && !newEntry && (
          <div className="py-1 text-xs text-muted-foreground" style={indent(level)}>
            Empty folder
          </div>
        )}
        {children.map((entry) => renderEntry(entry, level))}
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
          onContextMenu={(e) => openMenu(e, entryItems(entry))}
        >
          {isFolder ? (
            <ChevronRight
              className={cn(
                "size-3 shrink-0 text-muted-foreground transition-transform",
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
            <span role="status" className="shrink-0 text-[11px] text-muted-foreground">
              {deleting === entry.path ? "Deleting" : "Opening"}
            </span>
          )}
        </button>
        {isOpen && renderDir(entry.path, level + 1)}
      </div>
    );
  };

  return (
    <>
      <div
        className="min-h-full px-2 pb-6"
        onContextMenu={(e) =>
          openMenu(e, [
            ...createItems(workingDir),
            "separator",
            {
              label: "Refresh",
              onSelect: () => {
                for (const dir of [workingDir, ...expanded]) void load(dir);
              },
            },
          ])
        }
      >
        <div className="truncate px-2 pt-1 pb-1.5 text-[11px] font-semibold text-muted-foreground">
          {baseName(workingDir)}
        </div>
        {renderDir(workingDir, 0)}
      </div>
      {dragging && (
        <div
          className="bg-lead elev-blue pointer-events-none fixed z-[200] flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-white"
          style={{ left: dragging.x + 12, top: dragging.y - 8 }}
        >
          <File className="size-3.5" />
          {dragging.name}
        </div>
      )}
      {menu && <IdeMenu {...menu} onClose={() => setMenu(null)} />}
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
      setError("Use a name without slashes.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit(trimmed);
    } catch (err) {
      setError(serverErrorText(err));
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
          "h-7 w-full rounded-lg border bg-card px-2 text-[13px] outline-none placeholder:text-muted-foreground",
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
