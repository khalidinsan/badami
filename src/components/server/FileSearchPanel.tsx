import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Folder, FolderOpen, Search, X } from "lucide-react";
import { motion } from "framer-motion";
import { v4 as uuidv4 } from "uuid";
import { Button } from "@/components/ui/button";
import { Art } from "@/components/ui/art";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { CloseButton } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Keys } from "@/components/ui/keys";
import { Collapse, EASE_LEAVE, EASE_OUT } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { baseName, cancelRemoteTask, parentPath, searchRemoteContent, searchRemoteNames } from "@/lib/remoteFiles";
import { explainRefusal, serverErrorText } from "@/lib/serverErrors";
import { fileIcon } from "./files/fileIcon";
import { cn } from "@/lib/utils";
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
  /** Searched without a word */
  const [empty, setEmpty] = useState(false);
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
    if (!text.trim()) {
      setEmpty(true);
      inputRef.current?.focus();
      return;
    }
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
    setEmpty(false);
    setResult(null);
    setError(null);
  };

  const option = (label: string, on: boolean, toggle: (on: boolean) => void) => (
    <label className="flex items-center gap-2.5 text-[13px]">
      <Checkbox checked={on} onCheckedChange={(next) => toggle(next === true)} />
      {label}
    </label>
  );
  const nothing = (title: string, text: string) => (
    <div className="flex animate-[ov-fade-in_160ms_ease-out] flex-col items-center px-6 py-8 text-center">
      <Art name="searchempty" className="size-28 [@media(max-height:560px)]:hidden" />
      <p className="font-display text-[17px] font-semibold">{title}</p>
      <p className="mt-1 text-[13px] text-ink-2">{text}</p>
    </div>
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
        className="elev-pop absolute top-2 right-2 bottom-16 z-30 flex w-[400px] max-w-[calc(100%-16px)] flex-col overflow-hidden rounded-[22px] bg-card outline-none [@media(max-height:560px)]:right-20 [@media(max-height:560px)]:bottom-2 [@media(max-height:560px)]:max-w-[calc(100%-88px)]"
        initial={{ x: "105%" }}
        animate={{ x: 0, transition: { duration: 0.44, ease: EASE_OUT } }}
        exit={{ x: "120%", transition: { duration: 0.22, ease: EASE_LEAVE } }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          onClose();
        }}
      >
        <div className="flex items-center gap-2.5 pt-4 pr-4 pb-3 pl-5">
          <h2 className="font-display text-[17px] font-semibold">Search files</h2>
          <Keys keys={KEYS.find} />
          <CloseButton label="Close search" onClick={onClose} className="ml-auto" />
        </div>

        <form
          className="px-5 pb-3"
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <Segmented
            label="Search in"
            value={mode}
            onChange={switchMode}
            options={[
              { value: "names", label: "Names" },
              { value: "content", label: "Contents" },
            ]}
            className="mb-3 flex w-full bg-well shadow-none [&>button]:flex-1 [&>button]:justify-center"
          />
          <div className="relative flex items-center gap-2">
            <Search aria-hidden className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
            <Input
              ref={inputRef}
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setEmpty(false);
              }}
              aria-invalid={empty || undefined}
              placeholder={mode === "names" ? "File name" : "Text in files"}
              aria-label={mode === "names" ? "File name" : "Text in files"}
              autoComplete="off"
              spellCheck={false}
              className="flex-1 pl-9"
            />
            {searching ? (
              // Its own element: turned into the submit button during the click, it would search again.
              <Button
                key="stop"
                type="button"
                variant="secondary"
                onClick={() => {
                  stop();
                  inputRef.current?.focus();
                }}
              >
                <X />
                Stop
              </Button>
            ) : (
              <Button key="search" type="submit">
                Search
              </Button>
            )}
          </div>

          <Collapse open={empty}>
            <p role="alert" className="pt-1.5 text-xs text-danger-ink">
              {mode === "names" ? "Type a part of the name" : "Type the text to look for"}
            </p>
          </Collapse>
          <Collapse open={mode === "content"}>
            <Field label="Only in these files" optional className="pt-3">
              {(c) => (
                <Input
                  {...c}
                  value={include}
                  onChange={(e) => setInclude(e.target.value)}
                  placeholder="*.php, *.js"
                  autoComplete="off"
                  spellCheck={false}
                />
              )}
            </Field>
            <div className="flex flex-wrap gap-x-5 gap-y-2 pt-3">
              {option("Match capital letters", caseSensitive, setCaseSensitive)}
              {option("Regular expression", regex, setRegex)}
            </div>
          </Collapse>
          {mode === "names" && <div className="pt-3">{option("Look in subfolders too", recursive, setRecursive)}</div>}
          <div className="flex items-center gap-2 pt-2.5">
            <Folder className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-2" title={currentPath}>
              {currentPath}
            </span>
          </div>
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto border-t border-border">
          {searching ? (
            <div className="p-3">
              <Notice tone="blue" icon={<Spinner />} title="Searching the server" />
            </div>
          ) : error ? (
            <div className="p-3">
              <Notice
                title="The search failed"
                action={
                  <Button size="xs" variant="ghost" className="text-blue-ink" onClick={() => void search()}>
                    Try again
                  </Button>
                }
              >
                {explainRefusal(error, { action: "read" }).text}
              </Notice>
            </div>
          ) : !result ? (
            mode === "names" ? (
              nothing("Find a file", "Type a part of its name, then press Enter.")
            ) : (
              nothing("Find a text", "Type what is in the file, then press Enter.")
            )
          ) : (result.mode === "names" ? result.entries : result.matches).length === 0 ? (
            nothing(
              "Nothing found",
              result.mode === "names" && !recursive
                ? "Look in the subfolders too."
                : "Check the spelling, or search a higher folder.",
            )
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
    <p role="status" className="bg-well px-5 py-3 text-xs text-ink-2">
      {text}
    </p>
  );
}

const ROW =
  "flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring";

function EntryIcon({ entry }: { entry: Pick<FileEntry, "kind" | "name"> }) {
  const Icon = fileIcon(entry);
  return <Icon className={cn("size-4 shrink-0", entry.kind === "directory" ? "fill-primary text-primary" : "text-ink-2")} />;
}

function ShowButton({ path, onShow }: { path: string; onShow: (path: string) => void }) {
  return (
    <Button
      variant="secondary"
      size="xs"
      className="mr-1.5 bg-card opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
      aria-label={`Show ${baseName(path)} in its folder`}
      onClick={() => onShow(path)}
    >
      <FolderOpen />
      Show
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
    <ul className="animate-[ov-fade-in_160ms_ease-out] p-2">
      {entries.map((entry) => (
        <li key={entry.path} className="group flex items-center rounded-xl focus-within:bg-blue-soft hover:bg-blue-soft">
          <button className={`${ROW} py-2`} onClick={() => onOpen(entry)}>
            <EntryIcon entry={entry} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{entry.name}</span>
              <span className="block truncate font-mono text-[11px] text-muted-foreground" title={entry.path}>
                {parentPath(entry.path)}
              </span>
            </span>
            {entry.kind !== "directory" && (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums group-hover:hidden">{formatSize(entry.size)}</span>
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
    <ul className="animate-[ov-fade-in_160ms_ease-out] space-y-1.5 p-2">
      {files.map(([path, matches]) => (
        <li key={path} className="[contain-intrinsic-size:auto_80px] [content-visibility:auto]">
          <div className="group flex items-center gap-2 rounded-lg pl-2.5">
            <EntryIcon entry={{ name: baseName(path), kind: "file" }} />
            <span className="min-w-0 flex-1 truncate py-1.5 text-[13px] font-semibold" title={path}>
              {path.startsWith(base) ? path.slice(base.length) : path}
            </span>
            <Badge className="tabular-nums">{matches.length}</Badge>
            <ShowButton path={path} onShow={onShow} />
          </div>
          {matches.map(({ line, text }, i) => (
            <button
              key={i}
              className={`${ROW} w-full py-1.5 hover:bg-blue-soft`}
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
