import { useEffect, useRef, useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { v4 as uuidv4 } from "uuid";
import type { ServerAuth } from "@/lib/serverAuth";
import { serverErrorText } from "@/lib/serverErrors";

export type SshConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "disconnected"
  | "reconnecting";

const BACKOFF_DELAYS = [2000, 5000, 10000, 30000, 30000]; // ms

/** Where and how to log in */
export interface SshTarget extends ServerAuth {
  host: string;
  port: number;
  username: string;
}

interface UseSshSessionOptions {
  onOutput: (data: string) => void;
  onStatusChange?: (status: SshConnectionStatus) => void;
  /** Enable auto-reconnect on unexpected disconnect. Default: true */
  autoReconnect?: boolean;
  /** Max reconnect attempts. Default: 5 */
  maxReconnectAttempts?: number;
  /** SSH keepalive interval in seconds. Default: 30 */
  keepaliveSecs?: number;
}

export function useSshSession({
  onOutput,
  onStatusChange,
  autoReconnect = true,
  maxReconnectAttempts = 5,
  keepaliveSecs = 30,
}: UseSshSessionOptions) {
  const [status, setStatus] = useState<SshConnectionStatus>("idle");
  const [sessionId] = useState(() => uuidv4());
  const [connectedAt, setConnectedAt] = useState<number | null>(null);

  const statusRef = useRef<SshConnectionStatus>("idle");
  const onOutputRef = useRef(onOutput);
  onOutputRef.current = onOutput;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  // Kept for auto-reconnect (cleared when the session ends).
  const targetRef = useRef<SshTarget | null>(null);
  const mountedRef = useRef(true);
  // Last known PTY size — updated on every resize().
  const terminalSizeRef = useRef({ cols: 80, rows: 24 });

  // Settings as refs so the listener effect does not tear down the session
  // when they change mid-session.
  const optionsRef = useRef({ autoReconnect, maxReconnectAttempts, keepaliveSecs });
  optionsRef.current = { autoReconnect, maxReconnectAttempts, keepaliveSecs };

  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateStatus = useCallback((s: SshConnectionStatus) => {
    statusRef.current = s;
    setStatus(s);
    onStatusChangeRef.current?.(s);
  }, []);

  const cancelReconnect = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const openSession = useCallback(
    async (target: SshTarget) => {
      await invoke("ssh_connect", {
        sessionId,
        ...target,
        ...terminalSizeRef.current,
        keepaliveSecs: optionsRef.current.keepaliveSecs,
      });
      // Closed while connecting: nobody else would end this session.
      if (!mountedRef.current) invoke("ssh_disconnect", { sessionId }).catch(() => {});
    },
    [sessionId],
  );

  // Listeners once per sessionId. The rest is read from refs so settings
  // changes do not re-run this effect and kill the live session.
  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    /** Attempts ran out; try again when the network or the user comes back. */
    let gaveUp = false;

    const scheduleReconnect = () => {
      const target = targetRef.current;
      if (!active || !target) return;

      const { autoReconnect: shouldReconnect, maxReconnectAttempts: maxAttempts } = optionsRef.current;
      if (!shouldReconnect || reconnectAttemptRef.current >= maxAttempts) {
        gaveUp = shouldReconnect;
        updateStatus("disconnected");
        return;
      }

      const attempt = reconnectAttemptRef.current;
      const delay = BACKOFF_DELAYS[Math.min(attempt, BACKOFF_DELAYS.length - 1)];
      reconnectAttemptRef.current = attempt + 1;

      const delaySec = Math.round(delay / 1000);
      onOutputRef.current(
        `\r\n\x1b[33mReconnecting in ${delaySec}s... (attempt ${attempt + 1}/${maxAttempts})\x1b[0m\r\n`,
      );
      updateStatus("reconnecting");

      reconnectTimerRef.current = setTimeout(async () => {
        try {
          await openSession(target);
          // Success → backend emits "connected" (counter resets there).
        } catch (err) {
          // ssh_connect failed before a session existed, so no backend
          // "disconnected" event will fire. Re-schedule the next attempt.
          if (!active) return;
          const reason = serverErrorText(err);
          onOutputRef.current(`\r\n\x1b[31mReconnect failed: ${reason}\x1b[0m\r\n`);
          // The user declined the server's key; retrying would only ask again.
          if (reason.includes("Host key verification failed")) {
            updateStatus("disconnected");
            return;
          }
          scheduleReconnect();
        }
      }, delay);
    };

    const resume = () => {
      if (!gaveUp || statusRef.current !== "disconnected") return;
      gaveUp = false;
      reconnectAttemptRef.current = 0;
      scheduleReconnect();
    };
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);

    const listening = [
      listen<string>(`ssh-output-${sessionId}`, (event) => {
        if (active) onOutputRef.current(event.payload);
      }),
      listen<"connected" | "disconnected" | "closed">(`ssh-status-${sessionId}`, (event) => {
        if (!active) return;
        if (event.payload === "connected") {
          updateStatus("connected");
          setConnectedAt(Date.now());
          reconnectAttemptRef.current = 0;
        } else if (statusRef.current === "connected") {
          updateStatus("disconnected");
          setConnectedAt(null);
          // "closed": the shell ended, as after typing `exit`. Stay disconnected.
          if (event.payload === "closed") targetRef.current = null;
          else scheduleReconnect();
        }
      }),
    ];

    return () => {
      active = false;
      mountedRef.current = false;
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      cancelReconnect();
      targetRef.current = null;
      for (const listener of listening) listener.then((unlisten) => unlisten()).catch(() => {});
      invoke("ssh_disconnect", { sessionId }).catch(() => {});
    };
  }, [sessionId, updateStatus, cancelReconnect, openSession]);

  /** Connect to the target that `getTarget` resolves to. Rejects on failure. */
  const connect = useCallback(
    async (getTarget: () => Promise<SshTarget>) => {
      if (statusRef.current === "connecting" || statusRef.current === "connected") return;
      cancelReconnect();
      reconnectAttemptRef.current = 0;
      updateStatus("connecting");
      try {
        const target = await getTarget();
        if (!mountedRef.current) return;
        targetRef.current = target;
        await openSession(target);
      } catch (err) {
        targetRef.current = null;
        updateStatus("disconnected");
        throw err;
      }
    },
    [updateStatus, cancelReconnect, openSession],
  );

  // Coalesce rapid keystrokes into one IPC call. Per-char invoke() was a
  // major source of typing lag (Tauri bridge + Rust lock per key). One call
  // at a time, because parallel ones could arrive out of order.
  const writeQueueRef = useRef("");
  const writingRef = useRef(false);

  const write = useCallback(
    async (data: string) => {
      if (statusRef.current !== "connected") return;
      writeQueueRef.current += data;
      if (writingRef.current) return;
      writingRef.current = true;
      await Promise.resolve();
      while (writeQueueRef.current && statusRef.current === "connected") {
        const payload = writeQueueRef.current;
        writeQueueRef.current = "";
        try {
          await invoke("ssh_write", { sessionId, data: payload });
        } catch {
          // Drop on failure; status listener handles disconnect.
        }
      }
      writeQueueRef.current = "";
      writingRef.current = false;
    },
    [sessionId],
  );

  const resize = useCallback(
    async (cols: number, rows: number) => {
      terminalSizeRef.current = { cols, rows };
      if (statusRef.current !== "connected") return;
      try {
        await invoke("ssh_resize", { sessionId, cols, rows });
      } catch {
        // ignore transient resize errors
      }
    },
    [sessionId],
  );

  return {
    sessionId,
    status,
    connectedAt,
    connect,
    write,
    resize,
  };
}
