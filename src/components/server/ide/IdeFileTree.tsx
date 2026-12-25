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
  FolderOpen,
  Loader2,
  Settings,
} from "lucide-react";
import { ErrorState } from "@/components/ui/view-state";
import { toastError } from "@/lib/errors";
import { serverErrorText } from "@/lib/serverErrors";
import { cn } from "@/lib/utils";
import { baseName, isWithin } from "@/stores/ideStore";
import type { FileEntry } from "@/types/server";
import { IdeMenu, type IdeMenuItem } from "./IdeMenu";
import { useIdeSession, useIdeStore } from "./ideSession";

const FILE_ICON_MAP: Record<string, { icon: typeof File; color: string }> = {
  ts: { icon: FileCode, color: "#3178c6" },
  tsx: { icon: FileCode, color: "#3178c6" },
  js: { icon: FileCode, color: "#f7df1e" },
  jsx: { icon: FileCode, color: "#f7df1e" },
  py: { icon: FileCode, color: "#3572a5" },
  rs: { icon: FileCode, color: "#dea584" },
  go: { icon: FileCode, color: "#00add8" },
  json: { icon: FileJson, color: "#cbcb41" },
  yaml: { icon: Settings, color: "#cb171e" },
  yml: { icon: Settings, color: "#cb171e" },
  toml: { icon: Settings, color: "#9c4121" },
  md: { icon: FileText, color: "#519aba" },
  txt: { icon: FileText, color: "#89a" },
  html: { icon: FileCode, color: "#e34c26" },
  css: { icon: FileCode, color: "#563d7c" },
  scss: { icon: FileCode, color: "#c6538c" },
  sql: { icon: Database, color: "#e38c00" },
  sh: { icon: FileCode, color: "#89e051" },
  bash: { icon: FileCode, color: "#89e051" },
  png: { icon: FileImage, color: "#a074c4" },
  jpg: { icon: FileImage, color: "#a074c4" },
  svg: { icon: FileImage, color: "#ffb13b" },
  lock: { icon: File, color: "#555" },
};

function getFileIcon(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return FILE_ICON_MAP[ext] || { icon: File, color: "#999" };
}

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const indent = (level: number) => ({ paddingLeft: `${level * 12 + 4}px` });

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
        document.body.style.userSelect = "none";
      }
      if (isDragging) setDragging({ name: entry.name, x: ev.clientX, y: ev.clientY });
    };

    const finish = (ev: PointerEvent) => {
      document.removeEventListener("pointermove", handleMove);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", finish);
      if (!isDragging) return;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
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
          className="flex items-center gap-1.5 py-1 text-xs text-[#888]"
          style={indent(level)}
        >
          <Loader2 className="h-3 w-3 animate-spin" /> Loading...
        </div>
      );
    }
    return (
      <>
        {newEntry}
        {children.length === 0 && !newEntry && (
          <div className="py-0.5 text-xs text-[#888]" style={indent(level)}>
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
    const { icon: FileIcon, color } = getFileIcon(entry.name);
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
            "flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-xs",
            !isFolder && entry.path === activeFile
              ? "bg-[#37373d] text-white"
              : "text-[#cccccc] hover:bg-[#2a2d2e]",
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
                "h-3 w-3 shrink-0 text-[#999] transition-transform",
                isOpen && "rotate-90",
              )}
            />
          ) : (
            <span className="w-3 shrink-0" />
          )}
          {isBusy ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#999]" />
          ) : isOpen ? (
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#dcb67a]" />
          ) : isFolder ? (
            <Folder className="h-3.5 w-3.5 shrink-0 text-[#dcb67a]" />
          ) : (
            <FileIcon className="h-3.5 w-3.5 shrink-0" style={{ color }} />
          )}
          <span className="truncate">{entry.name}</span>
        </button>
        {isOpen && renderDir(entry.path, level + 1)}
      </div>
    );
  };

  return (
    <>
      <div
        className="min-h-full py-1"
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
        <div className="truncate px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#888]">
          {baseName(workingDir)}
        </div>
        {renderDir(workingDir, 0)}
      </div>
      {dragging && (
        <div
          className="pointer-events-none fixed z-[200] flex items-center gap-1 rounded bg-[#0a84ff] px-2 py-1 text-[11px] text-white shadow-lg"
          style={{ left: dragging.x + 12, top: dragging.y - 8 }}
        >
          <File className="h-3 w-3" />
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
          "w-full rounded border bg-[#3c3c3c] px-1 py-0.5 text-xs text-[#ccc] outline-none",
          error ? "border-[#f48771]" : "border-[#0a84ff]",
          saving && "opacity-60",
        )}
      />
      {error && (
        <p role="alert" className="pt-0.5 text-[11px] text-[#f48771]">
          {error}
        </p>
      )}
    </div>
  );
}
