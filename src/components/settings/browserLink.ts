import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface BrowserPairing {
  id: number;
  browser: string;
  /** Six digits, the same as in the extension */
  code: string;
}

export interface BrowserUnlock {
  browser: string;
  /** The site to fill, such as "github.com" */
  site: string | null;
}

export interface KnownBrowser {
  id: string;
  name: string;
  installed: boolean;
  connected: boolean;
}

export interface PairedBrowser {
  id: string;
  name: string;
  /** Id of the known browser */
  browser: string | null;
  pairedAt: string;
  lastUsedAt: string;
}

export interface BrowserStatus {
  enabled: boolean;
  offerToSave: boolean;
  /** Why browsers can't connect although it is on */
  problem: string | null;
  browsers: KnownBrowser[];
  paired: PairedBrowser[];
  pairing: BrowserPairing | null;
  unlock: BrowserUnlock | null;
}

export const getBrowserStatus = () => invoke<BrowserStatus>("browser_status");

/** Call `run` for an event from Rust until the component is gone. */
export function useRustEvent<T>(event: string, run: (payload: T) => void) {
  useEffect(() => {
    const unlisten = listen<T>(event, ({ payload }) => run(payload));
    return () => {
      unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [event, run]);
}

/** Stays up to date while browsers connect, and after `reload`. */
export function useBrowserStatus() {
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const reload = useCallback(async () => {
    try {
      setStatus(await getBrowserStatus());
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    void reload();
    // A browser can be installed in the meantime
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);
  useRustEvent("browser-status-changed", reload);
  return { status, error, reload };
}
