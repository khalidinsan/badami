import { useEffect, useRef, useState } from "react";
import { File, Loader2, Search } from "lucide-react";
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
      className="absolute inset-0 z-[100] flex items-start justify-center pt-[15%]"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-label="Go to file"
        className="w-[480px] max-w-[90%] overflow-hidden rounded-lg border border-[#3c3c3c] bg-[#252526] shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[#3c3c3c] px-3">
          {searching ? (
            <Loader2 size={14} className="shrink-0 animate-spin text-[#888]" />
          ) : (
            <Search size={14} className="shrink-0 text-[#888]" />
          )}
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Go to file..."
            aria-label="File name"
            className="w-full bg-transparent py-2 text-sm text-[#ccc] outline-none placeholder:text-[#666]"
            autoFocus
          />
        </div>
        <div className="max-h-[280px] overflow-y-auto">
          {error ? (
            <ErrorState
              compact
              title="Couldn't search this folder"
              error={error}
              onRetry={() => setAttempt((n) => n + 1)}
            />
          ) : !files ? (
            <div className="px-3 py-3 text-xs text-[#888]">Searching...</div>
          ) : files.length === 0 ? (
            !searching && (
              <div className="px-3 py-3 text-xs text-[#888]">
                {query.trim() ? "No matching files" : "No files in this folder"}
              </div>
            )
          ) : (
            <>
              {files.map((file, i) => (
                <button
                  key={file}
                  ref={i === activeIndex ? activeRef : undefined}
                  className={cn(
                    "flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs",
                    i === activeIndex ? "bg-[#04395e] text-white" : "text-[#ccc] hover:bg-[#2a2d2e]",
                  )}
                  onClick={() => open(file)}
                >
                  <File size={13} className="shrink-0 text-[#888]" />
                  <span className="truncate">{file}</span>
                </button>
              ))}
              {files.length >= LIMIT && (
                <div className="px-3 py-2 text-[11px] text-[#888]">
                  Showing {LIMIT} files. Type more to narrow the search.
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
