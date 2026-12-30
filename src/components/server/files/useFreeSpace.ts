import { useEffect, useState } from "react";
import { remoteFreeSpace } from "@/lib/remoteFiles";
import type { FileEntry } from "@/types/server";

/** Space left where a folder is, read again with each listing. Null when unknown. */
export function useFreeSpace(sessionId: string, path: string, entries: FileEntry[] | null, enabled: boolean) {
  const [space, setSpace] = useState<{ free: number; total: number } | null>(null);
  useEffect(() => {
    if (!enabled || !entries) return;
    let open = true;
    remoteFreeSpace(sessionId, path).then(
      (found) => open && setSpace(found),
      () => open && setSpace(null),
    );
    return () => void (open = false);
  }, [sessionId, path, entries, enabled]);
  return space;
}
