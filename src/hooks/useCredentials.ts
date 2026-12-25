import { useMemo } from "react";
import { useCredentialStore } from "@/stores/credentialStore";

/**
 * Bytes of a stored BLOB column. The database driver writes byte arrays as JSON
 * text ("[123,45,...]") and returns real blobs as base64.
 */
export function toByteArray(val: unknown): number[] {
  if (!val) return [];
  if (Array.isArray(val)) return val as number[];
  if (val instanceof Uint8Array) return Array.from(val);
  if (typeof val !== "string") return [];
  if (val.startsWith("[")) return JSON.parse(val) as number[];
  return Array.from(atob(val), (c) => c.charCodeAt(0));
}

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
