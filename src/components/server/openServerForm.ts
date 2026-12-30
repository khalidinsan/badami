import { create } from "zustand";
import type { ServerCredentialRow } from "@/types/db";

interface ServerFormRequest {
  /** Leave out to add one */
  server?: ServerCredentialRow | null;
  /** Add it to this project, without asking for one */
  projectId?: string | null;
  /** Saved, and the form is closed. Without it a toast says so. */
  onSaved?: (id: string) => void;
}

export const useServerForm = create<{ request: (ServerFormRequest & { key: number }) | null }>(() => ({
  request: null,
}));

let nextKey = 0;

/** Add or edit a server, from anywhere in the window. */
export const openServerForm = (request: ServerFormRequest = {}) =>
  useServerForm.setState({ request: { ...request, key: nextKey++ } });

export const closeServerForm = () => useServerForm.setState({ request: null });
