import { useEffect } from "react";
import { useDataChanged } from "@/lib/dataEvents";
import { useApiStore } from "@/stores/apiStore";

/** Load the API collections and keep them up to date while a screen shows them. */
export function useApiCollections() {
  const load = useApiStore((s) => s.load);

  useEffect(() => {
    void load();
  }, [load]);

  // Deleting a project unlinks its collections.
  useDataChanged(["api", "projects"], (change) => {
    // The store already has its own changes.
    if (change.kind === "api" && change.local) return;
    void load();
  });
}
