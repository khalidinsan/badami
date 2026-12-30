import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { File, Search } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { ErrorState } from "@/components/ui/view-state";
import { shellQuote } from "@/lib/remoteFiles";
import { serverErrorText } from "@/lib/serverErrors";
import { baseName } from "@/stores/ideStore";
import { cn } from "@/lib/utils";
import { useIdeSession } from "./ideSession";

const LIMIT = 100;
const SKIPPED = ["node_modules", ".git", "__pycache__"];

/** Search on the server, because the folder can hold more files than we want to list. */
function findCommand(dir: string, query: string) {
  const pattern = `./*${query.replace(/[\\*?[\]]/g, "\\$&")}*`;
  const skipped = SKIPPED.map((name) => `-name ${name}`).join(" -o ");
  return `cd ${shellQuote(dir)} && find . \\( ${skipped} \\) -prune -o -type f -ipath ${shellQuote(pattern)} -print 2>/dev/null | head -n ${LIMIT}`;
}

/** Matches in the file name come before matches in the folders. */
function sortMatches(files: string[], query: string) {
  const inName = (file: string) => baseName(file).toLowerCase().includes(query.toLowerCase());
  return files.sort(
    (a, b) => Number(inName(b)) - Number(inName(a)) || a.length - b.length || a.localeCompare(b),
  );
}

interface Props {
  workingDir: string;
  onClose: () => void;
}

export function IdeQuickOpen({ workingDir, onClose }: Props) {
  const session = useIdeSession();
  const [query, setQuery] = useState("");
  /** Paths relative to the working folder */
  const [files, setFiles] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let current = true;
    setSearching(true);
    const timer = setTimeout(
      async () => {
        try {
          const result = await session.query(findCommand(workingDir, query.trim()));
          if (result.exit_code !== 0) throw new Error(result.stderr || "The search failed");
          if (!current) return;
          const found = result.stdout.split("\n").filter(Boolean);
          setFiles(sortMatches(found.map((f) => f.replace(/^\.\//, "")), query.trim()));
          setError(null);
          setActiveIndex(0);
        } catch (err) {
          if (current) setError(serverErrorText(err));
        }
        if (current) setSearching(false);
      },
      query ? 200 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [session, workingDir, query, attempt]);

  useEffect(() => activeRef.current?.scrollIntoView({ block: "nearest" }), [activeIndex]);

  const open = (file: string) => {
    onClose();
    void session.openFile(`${workingDir.replace(/\/$/, "")}/${file}`);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const count = files?.length ?? 0;
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") setActiveIndex((i) => Math.max(0, Math.min(i + 1, count - 1)));
    else if (e.key === "ArrowUp") setActiveIndex((i) => Math.max(i - 1, 0));
    // While searching, the list still belongs to the previous query.
    else if (e.key === "Enter") {
      if (!searching && !error && files?.[activeIndex]) open(files[activeIndex]);
    } else return;
    e.preventDefault();
  };

  return (
    <div
      className="absolute inset-0 z-[100] flex items-start justify-center bg-[#0b1430]/25 pt-[10%]"
      onMouseDown={onClose}
    >
      <motion.div
        role="dialog"
        aria-label="Go to file"
        initial={{ opacity: 0, y: -10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 420, damping: 34 }}
        className="glass w-[520px] max-w-[90%] overflow-hidden rounded-3xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-border px-4">
          {searching ? (
            <Spinner className="text-primary" />
          ) : (
            <Search className="size-4 shrink-0 text-muted-foreground" />
          )}
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Go to a file"
            aria-label="File name"
            className="min-w-0 flex-1 bg-transparent py-3.5 text-sm outline-none placeholder:text-muted-foreground"
            autoFocus
          />
          {searching && (
            <span role="status" className="text-xs text-muted-foreground">
              Searching
            </span>
          )}
        </div>
        <div className="max-h-[320px] overflow-y-auto p-1.5">
          {error ? (
            <ErrorState
              compact
              title="Couldn't search this folder"
              error={error}
              onRetry={() => setAttempt((n) => n + 1)}
            />
          ) : !files ? (
            <p className="px-3 py-3 text-[13px] text-muted-foreground">Looking through the folder</p>
          ) : files.length === 0 ? (
            !searching && (
              <p className="px-3 py-3 text-[13px] text-muted-foreground">
                {query.trim() ? "No file has this in its name or path" : "No files in this folder"}
              </p>
            )
          ) : (
            <>
              {files.map((file, i) => (
                <button
                  key={file}
                  ref={i === activeIndex ? activeRef : undefined}
                  className={cn(
                    "flex h-9 w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] transition-colors",
                    i === activeIndex ? "bg-blue-soft text-blue-ink" : "hover:bg-track",
                  )}
                  onClick={() => open(file)}
                >
                  <File className="size-4 shrink-0 text-ink-2" />
                  <span className="shrink-0 font-medium">{baseName(file)}</span>
                  <span className="min-w-0 truncate text-xs text-muted-foreground" title={file}>
                    {file.slice(0, -baseName(file).length - 1)}
                  </span>
                </button>
              ))}
              {files.length >= LIMIT && (
                <div className="px-3 py-2 text-xs text-muted-foreground">
                  Showing {LIMIT} files. Type more to narrow the search.
                </div>
              )}
            </>
          )}
        </div>
      </motion.div>
    </div>
  );
}
