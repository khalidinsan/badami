import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Folder, FolderOpen, Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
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
    <div className="flex h-full flex-col items-center overflow-y-auto px-6 py-6">
      <div className="my-auto flex w-full max-w-md flex-col items-center gap-4">
        <div className="space-y-1 text-center">
          <h2 className="font-display text-xl font-bold">Choose a folder</h2>
          <p className="text-[13px] text-ink-2">
            The code editor opens it on {session.serverName()}.
          </p>
        </div>

        <div className="w-full overflow-hidden rounded-2xl bg-well">
          <div className="flex items-center gap-1 border-b border-border p-2">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Parent folder"
              title="Parent folder"
              disabled={!path || path === "/"}
              onClick={() => void show(() => path!.slice(0, path!.lastIndexOf("/")) || "/")}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Home folder"
              title="Home folder"
              onClick={() => void show(session.homeDir)}
            >
              <Home />
            </Button>
            <span className="min-w-0 flex-1 truncate px-1 font-mono text-xs" title={path ?? ""}>
              {path}
            </span>
          </div>

          <ScrollArea className="h-[240px]">
            {view.state === "loading" ? (
              <div role="status" className="space-y-4 p-4">
                <span className="sr-only">Loading folders</span>
                {["w-1/3", "w-1/2", "w-2/5", "w-1/4"].map((width) => (
                  <Skeleton key={width} className={`h-4 ${width}`} />
                ))}
              </div>
            ) : view.state === "error" ? (
              <ErrorState
                compact
                title="Couldn't open this folder"
                error={view.error}
                onRetry={view.retry}
              />
            ) : view.folders.length === 0 ? (
              <EmptyState compact icon={FolderOpen} title="No folders inside" description="You can still open this one." />
            ) : (
              <div className="p-1.5">
                {view.folders.map((f) => (
                  <button
                    key={f.path}
                    className="group flex h-9 w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium outline-none transition-colors hover:bg-track focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => void show(() => f.path)}
                  >
                    <Folder className="size-4 shrink-0 fill-primary text-primary" />
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                  </button>
                ))}
              </div>
            )}
          </ScrollArea>
        </div>

        <Button size="lg" disabled={view.state !== "ready"} onClick={() => session.openFolder(path!)}>
          <FolderOpen />
          {view.state === "loading" ? "Loading the folder" : "Open this folder"}
        </Button>
      </div>
    </div>
  );
}
