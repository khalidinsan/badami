import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ApiWorkspace } from "@/components/api/ApiWorkspace";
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
      onToggleSidebar={() => setSidebarOpen((open) => !open)}
    />
  );
}
