import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Folder, FolderOpen, Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import { Tip } from "@/components/ui/tooltip";
import { explainRefusal } from "@/lib/serverErrors";
import type { FileEntry } from "@/types/server";
import { useIdeSession } from "./ideSession";

type View =
  | { state: "loading" }
  | { state: "error"; error: unknown; retry: () => void }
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
        setView({ state: "error", error: err, retry: () => void show(findPath) });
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

  const refusal =
    view.state === "error" ? explainRefusal(view.error, { username: session.username(), action: "read" }) : null;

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
            <Tip label="Parent folder">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Parent folder"
                disabled={!path || path === "/"}
                onClick={() => void show(() => path!.slice(0, path!.lastIndexOf("/")) || "/")}
              >
                <ChevronLeft />
              </Button>
            </Tip>
            <Tip label="Home folder">
              <Button variant="ghost" size="icon-sm" aria-label="Home folder" onClick={() => void show(session.homeDir)}>
                <Home />
              </Button>
            </Tip>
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
              <div className="p-1.5">
                <Notice
                  title="Couldn't open this folder"
                  raw={refusal!.raw}
                  action={
                    <Button size="xs" variant="ghost" className="text-blue-ink" onClick={view.retry}>
                      Try again
                    </Button>
                  }
                >
                  {refusal!.text} You can go up, or start from home.
                </Notice>
              </div>
            ) : view.folders.length === 0 ? (
              <div className="flex h-[240px] flex-col items-center justify-center gap-1 text-center">
                <Plate icon={FolderOpen} size="md" className="mb-2" />
                <p className="text-[13px] font-semibold">No folders inside</p>
                <p className="text-xs text-muted-foreground">You can still open this one.</p>
              </div>
            ) : (
              <div className="animate-[ov-fade-in_160ms_ease-out] p-1.5">
                {view.folders.map((f) => (
                  <button
                    key={f.path}
                    className="group flex h-9 w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] font-medium outline-none transition-colors hover:bg-blue-soft focus-visible:ring-2 focus-visible:ring-ring"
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

        {view.state === "loading" ? (
          <p role="status" className="flex h-10 items-center gap-2 text-[13px] font-semibold text-blue-ink">
            <Spinner />
            Loading the folder
          </p>
        ) : (
          // After a failure it tries the same folder again
          <Button size="lg" onClick={() => (view.state === "error" ? view.retry() : session.openFolder(path!))}>
            <FolderOpen />
            Open this folder
          </Button>
        )}
      </div>
    </div>
  );
}
