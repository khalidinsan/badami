import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Globe, PanelLeft } from "lucide-react";
import { toast } from "sonner";
import { ApiWorkspace, HistoryButton } from "@/components/api/ApiWorkspace";
import { getCollectionById, getRequestById } from "@/db/queries/api";
import { toastError } from "@/lib/errors";
import { useOpenIntent } from "@/lib/openIntent";
import { useApiStore } from "@/stores/apiStore";
import { useProjectStore } from "@/stores/projectStore";

export const Route = createFileRoute("/api/")({
  component: () => null,
});

/** Show a request or a collection that was picked in Quick Search. */
async function openItem(id: string) {
  try {
    // The store may still be loading.
    const [request, collection] = await Promise.all([getRequestById(id), getCollectionById(id)]);
    if (request) useApiStore.getState().selectRequest(id);
    else if (collection) useApiStore.getState().reveal(id);
    else toast.info("This item no longer exists");
  } catch (err) {
    toastError("Couldn't open the item", err);
  }
}

export function ApiPage() {
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // Names of the groups in the sidebar
  useEffect(() => {
    if (!useProjectStore.getState().loaded) void useProjectStore.getState().loadProjects();
  }, []);

  useOpenIntent("api", (intent) => {
    if (intent.type !== "open") return;
    setSidebarOpen(true);
    void openItem(intent.id);
  });

  return (
    <ApiWorkspace
      sidebarOpen={sidebarOpen}
      header={
        <div className="flex shrink-0 items-center justify-between border-b border-border/50 bg-background/80 px-6 py-3 backdrop-blur-sm">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen((open) => !open)}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
              aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            <Globe className="h-5 w-5 text-[#007AFF]" />
            <h1 className="text-xl font-bold tracking-tight">API</h1>
          </div>
          <HistoryButton />
        </div>
      }
    />
  );
}
