import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CaseSensitive, File, Folder, FolderSearch, FolderTree, Regex, Search, X } from "lucide-react";
import { motion } from "framer-motion";
import { v4 as uuidv4 } from "uuid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { baseName, cancelRemoteTask, parentPath, searchRemoteContent, searchRemoteNames } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";
import type { ContentMatch, FileEntry } from "@/types/server";
import { formatSize, plural } from "./files/format";
import { KEYS } from "./files/shortcuts";

const MAX_NAMES = 200;

type Mode = "names" | "content";
type Result =
  | { mode: "names"; entries: FileEntry[]; folder: string }
  | { mode: "content"; matches: ContentMatch[]; truncated: boolean; skipped: number; folder: string; pattern: RegExp | null };

interface FileSearchPanelProps {
  sessionId: string;
  currentPath: string;
  onOpen: (entry: FileEntry) => void;
  /** Open a text file at a line */
  onOpenLine: (path: string, line: number) => void;
  /** Go to the folder of a file and select it */
  onShow: (path: string) => void;
  onClose: () => void;
}

/** What to mark in the lines that were found. Null when the server's pattern means nothing here. */
function markPattern(query: string, regex: boolean, caseSensitive: boolean): RegExp | null {
  try {
    const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(source, caseSensitive ? "" : "i");
  } catch {
    return null;
  }
}

function Marked({ text, pattern }: { text: string; pattern: RegExp | null }) {
  const found = pattern?.exec(text);
  if (!found?.[0]) return text;
  // Long lines start shortly before what was found
  const start = Math.max(0, found.index - 40);
  return (
    <>
      {start > 0 && "..."}
      {text.slice(start, found.index)}
      <mark className="rounded-sm bg-almond-soft text-almond-ink">{found[0]}</mark>
      {text.slice(found.index + found[0].length)}
    </>
  );
}

export function FileSearchPanel({ sessionId, currentPath, onOpen, onOpenLine, onShow, onClose }: FileSearchPanelProps) {
  const [mode, setMode] = useState<Mode>("names");
  const [query, setQuery] = useState("");
  const [recursive, setRecursive] = useState(true);
  const [include, setInclude] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const stop = useCallback(() => {
    if (running.current) void cancelRemoteTask(running.current).catch(() => {});
    running.current = null;
    setSearching(false);
  }, []);
  useEffect(() => stop, [stop]);

  const search = async () => {
    const text = mode === "names" ? query.trim() : query;
    if (!text.trim()) return;
    stop();
    const taskId = uuidv4();
    running.current = taskId;
    const isLatest = () => running.current === taskId;
    setSearching(true);
    setError(null);
    setResult(null);
    try {
      const found: Result =
        mode === "names"
          ? {
              mode,
              folder: currentPath,
              entries: await searchRemoteNames(sessionId, taskId, {
                basePath: currentPath,
                query: text,
                recursive,
                maxResults: MAX_NAMES,
              }),
            }
          : {
              mode,
              folder: currentPath,
              pattern: markPattern(text, regex, caseSensitive),
              ...(await searchRemoteContent(sessionId, taskId, currentPath, text, {
                caseSensitive,
                regex,
                include: include.trim() || null,
              })),
            };
      if (isLatest()) setResult(found);
    } catch (err) {
      if (isLatest()) setError(serverErrorText(err));
    } finally {
      if (isLatest()) {
        running.current = null;
        setSearching(false);
      }
    }
  };

  const switchMode = (next: Mode) => {
    stop();
    setMode(next);
    setResult(null);
    setError(null);
  };

  const option = (label: string, icon: ReactNode, on: boolean, toggle: () => void, text?: string) => (
    <Button
      type="button"
      variant={on ? "secondary" : "ghost"}
      size={text ? "xs" : "icon-xs"}
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      {icon}
      {text}
    </Button>
  );

  return (
    <>
      <motion.div
        className="absolute inset-0 z-20 bg-[#0b1430]/25"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16 }}
        onClick={onClose}
      />

      <motion.section
        aria-label="Search files"
        // Takes the focus from a click beside the fields, so that Escape works
        tabIndex={-1}
        // Above the floating AI button, or beside it in a low window
        className="outline-none glass absolute top-2 right-2 bottom-16 z-30 flex w-[380px] max-w-[calc(100%-16px)] [@media(max-height:560px)]:right-20 [@media(max-height:560px)]:bottom-2 [@media(max-height:560px)]:max-w-[calc(100%-88px)] flex-col overflow-hidden rounded-xl"
        initial={{ x: 40, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: 40, opacity: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 34 }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          onClose();
        }}
      >
        <div className="flex items-center gap-2 pt-2.5 pr-2.5 pb-2 pl-3">
          <Segmented
            label="Search in"
            value={mode}
            onChange={switchMode}
            options={[
              { value: "names", label: "Names" },
              { value: "content", label: "Contents" },
            ]}
          />
          <span className="flex-1" />
          <kbd className="rounded-md bg-track px-1.5 py-0.5 text-[11px] text-ink-2">{KEYS.find}</kbd>
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close search" title="Close">
            <X />
          </Button>
        </div>

        <form
          className="space-y-2 px-3 pb-3"
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <div className="flex items-center gap-2">
            <Input
              ref={inputRef}
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={mode === "names" ? "File name" : "Text in files"}
              aria-label={mode === "names" ? "File name" : "Text in files"}
              autoComplete="off"
              spellCheck={false}
              className="flex-1 rounded-full"
            />
            {searching ? (
              // Its own element: turned into the submit button during the click, it would search again.
              <Button
                key="stop"
                type="button"
                variant="outline"
                onClick={() => {
                  stop();
                  inputRef.current?.focus();
                }}
              >
                <X />
                Stop
              </Button>
            ) : (
              <Button key="search" type="submit" disabled={!query.trim()}>
                Search
              </Button>
            )}
          </div>

          {mode === "content" && (
            <div className="flex items-center gap-1">
              <Input
                value={include}
                onChange={(e) => setInclude(e.target.value)}
                placeholder="All files, or *.php, *.js"
                aria-label="Only in these files"
                autoComplete="off"
                spellCheck={false}
                className="h-8 flex-1 rounded-full text-[13px]"
              />
              {option("Match capital letters", <CaseSensitive />, caseSensitive, () => setCaseSensitive(!caseSensitive))}
              {option("Regular expression", <Regex />, regex, () => setRegex(!regex))}
            </div>
          )}

          <div className="flex min-h-6 items-center gap-2">
            <Folder className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-2" title={currentPath}>
              {currentPath}
            </span>
            {mode === "names" &&
              option(
                recursive ? "Search only this folder" : "Search the folders in it too",
                <FolderTree />,
                recursive,
                () => setRecursive(!recursive),
                recursive ? "With subfolders" : "This folder only",
              )}
          </div>
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto border-t border-border">
          {searching ? (
            <p role="status" className="flex items-center gap-2 p-4 text-[13px] text-muted-foreground">
              <Spinner className="text-primary" />
              Searching the server
            </p>
          ) : error ? (
            <ErrorState compact title="The search failed" error={error} onRetry={() => void search()} />
          ) : !result ? (
            <EmptyState
              compact
              icon={Search}
              title={mode === "names" ? "Type a file name and press Enter" : "Type a text and press Enter"}
            />
          ) : (result.mode === "names" ? result.entries : result.matches).length === 0 ? (
            <EmptyState
              compact
              icon={Search}
              title="Nothing found"
              description={
                result.mode === "names" && !recursive
                  ? "Search the subfolders too."
                  : "Check the spelling, or search a higher folder."
              }
            />
          ) : result.mode === "names" ? (
            <Names entries={result.entries} onOpen={onOpen} onShow={onShow} />
          ) : (
            <Matches result={result} onOpenLine={onOpenLine} onShow={onShow} />
          )}
        </div>

        {result && !searching && <Summary result={result} />}
      </motion.section>
    </>
  );
}

function Summary({ result }: { result: Result }) {
  let text: string;
  if (result.mode === "names") {
    const { length } = result.entries;
    text = length >= MAX_NAMES ? `The first ${MAX_NAMES}. Type more of the name to see fewer.` : `${plural(length, "item")} found`;
  } else {
    const files = new Set(result.matches.map((m) => m.path)).size;
    text = `${plural(result.matches.length, "line")} in ${plural(files, "file")}`;
    if (result.truncated) text = `The first ${text}. Search for more text to see fewer.`;
    if (result.skipped > 0) text += `${result.truncated ? "" : "."} ${plural(result.skipped, "file or line", "files or lines")} couldn't be read.`;
  }
  return (
    <p role="status" className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
      {text}
    </p>
  );
}

const ROW =
  "flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring";

function ShowButton({ path, onShow }: { path: string; onShow: (path: string) => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className="mr-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      aria-label={`Show ${baseName(path)} in its folder`}
      title="Show in its folder"
      onClick={() => onShow(path)}
    >
      <FolderSearch />
    </Button>
  );
}

function Names({
  entries,
  onOpen,
  onShow,
}: {
  entries: FileEntry[];
  onOpen: (entry: FileEntry) => void;
  onShow: (path: string) => void;
}) {
  return (
    <ul className="p-1.5">
      {entries.map((entry) => (
        <li key={entry.path} className="group flex items-center rounded-lg hover:bg-accent">
          <button className={`${ROW} py-2`} onClick={() => onOpen(entry)}>
            {entry.kind === "directory" ? (
              <Folder className="size-4 shrink-0 fill-primary text-primary" />
            ) : (
              <File className="size-4 shrink-0 text-ink-2" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{entry.name}</span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground" title={entry.path}>
                {parentPath(entry.path)}
              </span>
            </span>
            {entry.kind !== "directory" && (
              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{formatSize(entry.size)}</span>
            )}
          </button>
          <ShowButton path={entry.path} onShow={onShow} />
        </li>
      ))}
    </ul>
  );
}

function Matches({
  result,
  onOpenLine,
  onShow,
}: {
  result: Result & { mode: "content" };
  onOpenLine: (path: string, line: number) => void;
  onShow: (path: string) => void;
}) {
  const files = useMemo(() => {
    const byPath = new Map<string, ContentMatch[]>();
    for (const match of result.matches) {
      const lines = byPath.get(match.path);
      if (lines) lines.push(match);
      else byPath.set(match.path, [match]);
    }
    return [...byPath];
  }, [result.matches]);
  const base = result.folder === "/" ? "/" : `${result.folder}/`;

  return (
    <ul className="space-y-1.5 p-1.5">
      {files.map(([path, matches]) => (
        <li key={path} className="[contain-intrinsic-size:auto_80px] [content-visibility:auto]">
          <div className="group flex items-center gap-2 rounded-lg pl-2.5">
            <File className="size-3.5 shrink-0 text-ink-2" />
            <span className="min-w-0 flex-1 truncate py-1.5 text-xs font-semibold" title={path}>
              {path.startsWith(base) ? path.slice(base.length) : path}
            </span>
            <span className="rounded-md bg-track px-1.5 text-[11px] text-ink-2 tabular-nums">{matches.length}</span>
            <ShowButton path={path} onShow={onShow} />
          </div>
          {matches.map(({ line, text }, i) => (
            <button
              key={i}
              className={`${ROW} w-full py-1 hover:bg-accent`}
              title={text.trim().slice(0, 500)}
              onClick={() => onOpenLine(path, line)}
            >
              <span className="w-9 shrink-0 text-right font-mono text-[11px] text-muted-foreground tabular-nums">
                {line}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                <Marked text={text.trim()} pattern={result.pattern} />
              </span>
            </button>
          ))}
        </li>
      ))}
    </ul>
  );
}
