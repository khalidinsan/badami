import { useMemo } from "react";
import { useCredentialStore } from "@/stores/credentialStore";

/** Saved credentials, or those of one project. */
export function useCredentials(projectId?: string) {
  const all = useCredentialStore((s) => s.credentials);
  const loaded = useCredentialStore((s) => s.loaded);
  const error = useCredentialStore((s) => s.error);
  const reload = useCredentialStore((s) => s.loadAllCredentials);

  const credentials = useMemo(
    () => (projectId ? all.filter((c) => c.project_id === projectId) : all),
    [all, projectId],
  );

  return { credentials, loaded, error, reload };
}
