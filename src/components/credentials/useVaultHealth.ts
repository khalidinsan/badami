import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useCredentialStore } from "@/stores/credentialStore";

/** What the backend found about the password of an item. The password stays there. */
export interface HealthItem {
  id: string;
  weak: boolean;
  /** Ids of the other items with the same password */
  reusedWith: string[];
  /** Since the password was changed */
  oldDays: number;
  /** Has an http address, where a password can be read on the way */
  insecureUrl: boolean;
}

/** Looks again whenever the items change. `health` is null until the first answer. */
export function useVaultHealth(enabled: boolean) {
  const credentials = useCredentialStore((s) => s.credentials);
  const unlocked = useCredentialStore((s) => s.vaultStatus === "unlocked");
  const [items, setItems] = useState<HealthItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !unlocked) return;
    let cancelled = false;
    invoke<{ items: HealthItem[] }>("vault_health").then(
      (report) => {
        if (cancelled) return;
        setItems(report.items);
        setError(null);
      },
      (err) => {
        if (!cancelled) setError(err);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, unlocked, credentials, attempt]);

  const health = useMemo(() => items && new Map(items.map((i) => [i.id, i])), [items]);
  return { health, error, retry: () => setAttempt((n) => n + 1) };
}
