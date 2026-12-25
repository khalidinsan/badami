import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Folder, FolderOpen, Home, Loader2 } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ErrorState } from "@/components/ui/view-state";
import { serverErrorText } from "@/lib/serverErrors";
import type { FileEntry } from "@/types/server";
import { useIdeSession } from "./ideSession";

type View =
  | { state: "loading" }
  | { state: "error"; error: string; retry: () => void }
  | { state: "ready"; folders: FileEntry[] };

/** Choose the folder to work in. */
export function FolderPicker() {
  const session = useIdeSession();
  const [path, setPath] = useState<string | null>(null);
  const [view, setView] = useState<View>({ state: "loading" });
  const lastRequest = useRef(0);

  const show = useCallback(
    async (findPath: () => string | Promise<string>) => {
      const request = ++lastRequest.current;
      setView({ state: "loading" });
      try {
        const dir = await findPath();
        if (request !== lastRequest.current) return;
        setPath(dir);
        const items = await session.listDir(dir);
        if (request !== lastRequest.current) return;
        setView({ state: "ready", folders: items.filter((i) => i.kind === "directory") });
      } catch (err) {
        if (request !== lastRequest.current) return;
        setView({ state: "error", error: serverErrorText(err), retry: () => void show(findPath) });
      }
    },
    [session],
  );

  useEffect(() => {
    void show(session.initialDir);
    return () => {
      lastRequest.current++;
    };
  }, [show, session]);

  return (
    <div className="flex h-full flex-col items-center justify-center bg-[#1e1e1e] px-8">
      <FolderOpen className="mb-4 h-12 w-12 text-[#555]" />
      <h2 className="mb-1 text-sm font-medium text-[#ccc]">Open folder</h2>
      <p className="mb-4 text-xs text-[#888]">
        Select a working folder on {session.serverName()}
      </p>

      <div className="w-full max-w-sm overflow-hidden rounded-lg border border-[#3c3c3c] bg-[#252526]">
        <div className="flex items-center gap-1 border-b border-[#3c3c3c] px-2 py-1.5">
          <button
            aria-label="Parent folder"
            title="Parent folder"
            disabled={!path || path === "/"}
            onClick={() => void show(() => path!.slice(0, path!.lastIndexOf("/")) || "/")}
            className="rounded p-1 text-[#0a84ff] hover:bg-white/10 disabled:opacity-40"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            aria-label="Home folder"
            title="Home folder"
            onClick={() => void show(session.homeDir)}
            className="rounded p-1 text-[#0a84ff] hover:bg-white/10"
          >
            <Home className="h-3.5 w-3.5" />
          </button>
          <span className="flex-1 truncate text-right text-[11px] text-[#ccc]" title={path ?? ""}>
            {path}
          </span>
        </div>

        <ScrollArea className="h-[200px]">
          {view.state === "loading" ? (
            <div role="status" className="flex items-center gap-2 p-3 text-xs text-[#888]">
              <Loader2 className="h-3 w-3 animate-spin" /> Loading...
            </div>
          ) : view.state === "error" ? (
            <ErrorState
              compact
              title="Couldn't open this folder"
              error={view.error}
              onRetry={view.retry}
            />
          ) : view.folders.length === 0 ? (
            <div className="p-3 text-xs text-[#888]">No subfolders</div>
          ) : (
            <div className="py-1">
              {view.folders.map((f) => (
                <button
                  key={f.path}
                  className="flex w-full items-center gap-2 px-3 py-1 text-xs text-[#ccc] hover:bg-[#2a2d2e]"
                  onClick={() => void show(() => f.path)}
                >
                  <Folder className="h-3.5 w-3.5 shrink-0 text-[#dcb67a]" />
                  <span className="truncate">{f.name}</span>
                </button>
              ))}
            </div>
          )}
        </ScrollArea>
      </div>

      <button
        disabled={view.state !== "ready"}
        onClick={() => session.openFolder(path!)}
        className="mt-4 rounded-md bg-[#0a84ff] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#0a84ff]/90 disabled:opacity-50"
      >
        Open folder
      </button>
    </div>
  );
}
