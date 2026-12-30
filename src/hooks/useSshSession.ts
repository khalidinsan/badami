import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { v4 as uuidv4 } from "uuid";
import { isSessionLost, shellQuote } from "@/lib/remoteFiles";
import type { ServerAuth } from "@/lib/serverAuth";
import { explainConnectionError } from "@/lib/serverConnect";
import { isTerminalReply } from "@/lib/terminalText";
import { useActivityStore } from "@/stores/activityStore";

export type SshConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "disconnected"
  | "reconnecting";

const BACKOFF_DELAYS = [2000, 5000, 10000, 30000, 30000]; // ms
/** Report output that the terminal has shown in steps of this many characters. */
const ACKNOWLEDGE_SIZE = 32 * 1024;
/** Characters per write, so that Ctrl+C can still stop a long paste */
const WRITE_SIZE = 32 * 1024;
/** Dragging a divider gives many sizes. The shell gets the last one. */
const RESIZE_DELAY_MS = 80;
/** The shell waits for input when it has printed something and then nothing for this long. */
const PROMPT_QUIET_MS = 150;
const PROMPT_LIMIT_MS = 3000;
const INTERRUPT = "\x03";
const PASTE_END = "\x1b[201~";

/** `ssh-status-<id>`. "silent": no answer from the server for `SILENT_AFTER_MS`, and it may be gone. */
type BackendStatus = "connected" | "silent" | "answering" | "disconnected" | "closed";
const SILENT_AFTER_MS = 5000;

/** Where and how to log in */
export interface SshTarget extends ServerAuth {
  host: string;
  port: number;
  username: string;
}

/** The stages the app can tell apart. "server" is one call to the backend, from reaching it to an open shell. */
export type SshStep = "login" | "server";

/** Why there is no connection now */
export type SshEnding =
  | { kind: "failed"; error: unknown }
  /** Lost. `error` is why the last reconnect failed; `resumes` when coming back to the app tries again. */
  | { kind: "dropped"; error?: unknown; resumes: boolean }
  /** The shell ended, as after typing `exit` */
  | { kind: "closed" }
  | { kind: "stopped" };

export interface SshSessionState {
  status: SshConnectionStatus;
  connectedAt: number | null;
  /** Connected, but the server has not answered since this time */
  silentSince: number | null;
  /** The terminal has something in it */
  connectedOnce: boolean;
  step: SshStep;
  stepStartedAt: number;
  /** How long each finished step took */
  took: Partial<Record<SshStep, number>>;
  /** While reconnecting. `at` is when the next attempt starts, or null while it runs. */
  retry: { attempt: number; max: number; at: number | null } | null;
  ending: SshEnding | null;
}

interface SshSessionOptions {
  /** For the Island */
  id: string;
  server: { name: string; host: string; port: number };
  /** Load the login. Called for each connection that the user starts. */
  getTarget: () => Promise<SshTarget>;
  /** Call `shown` when the terminal has worked through it. The server waits for that. */
  onOutput: (data: string, shown: () => void) => void;
  /** A connection that worked has ended: the shell closed, or the connection was lost. */
  onEnded?: (reason: "closed" | "lost") => void;
  /** Folder to start in, asked for each connection. Without one it is the home folder. */
  getFolder?: () => string | undefined;
  /** A connection that the user started is ready. Not called after an automatic reconnect. */
  onConnected?: () => void;
  /** Bring the session on screen */
  onShow: () => void;
  autoReconnect: boolean;
  maxReconnectAttempts: number;
  keepaliveSecs: number;
}

const IDLE: SshSessionState = {
  status: "idle",
  connectedAt: null,
  silentSince: null,
  connectedOnce: false,
  step: "login",
  stepStartedAt: 0,
  took: {},
  retry: null,
  ending: null,
};

interface OpenSession {
  id: string;
  unlisten: UnlistenFn[];
  open: boolean;
  /** Input that has not been sent, in order */
  input: string;
  sending: boolean;
  /** The user has typed something */
  typed: boolean;
  /** Characters shown and not reported yet */
  shown: number;
  lastOutputAt: number;
  /** The size that the server knows */
  size: { cols: number; rows: number };
  timers: { resize?: ReturnType<typeof setTimeout>; prompt?: ReturnType<typeof setTimeout> };
}

export interface SshConnection {
  /** Connect because the user asked. Never rejects: see `ending`. */
  connect: () => Promise<void>;
  /** Give up connecting or reconnecting. */
  stop: () => void;
  /** Start the scheduled attempt without waiting for its time. */
  reconnectNow: () => Promise<void>;
  /** Send input. False when there is no connection to send it to. */
  write: (data: string) => boolean;
  resize: (cols: number, rows: number) => void;
  /** Returns what ends the session for good. */
  mount: () => () => void;
}

/** One terminal connection. `options` returns the latest ones, so settings can change while it is open. */
export function createSshConnection(
  options: () => SshSessionOptions,
  onChange: (state: SshSessionState) => void,
): SshConnection {
  let state = IDLE;
  /** Rises when a try starts or is given up, so that a late answer is ignored */
  let run = 0;
  let session: OpenSession | null = null;
  /** Kept for reconnecting */
  let target: SshTarget | null = null;
  let size = { cols: 80, rows: 24 };
  let attempts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const update = (changes: Partial<SshSessionState>) => {
    state = { ...state, ...changes };
    onChange(state);
  };

  // ── The Island ────────────────────────────────────────────────────

  const island = () => useActivityStore.getState();
  const activityId = () => `server:${options().id}`;
  const begin = (
    title: string,
    detail: string,
    slowDetail: string,
    action?: { label: string; run: () => void },
  ) =>
    island().startActivity({
      id: activityId(),
      title,
      detail,
      slowDetail,
      action,
      onCancel: stop,
      onOpen: () => options().onShow(),
    });
  const fail = (title: string, detail: string, label: string) =>
    island().failActivity(activityId(), {
      title,
      detail,
      onOpen: () => options().onShow(),
      action: {
        label,
        run: () => {
          options().onShow();
          void connect();
        },
      },
    });

  // ── Connecting ────────────────────────────────────────────────────

  const disconnect = (sessionId: string) =>
    void invoke("ssh_disconnect", { sessionId }).catch(() => {});

  /** Forget the current try or session, and end it. A try that is still running ends when it answers. */
  const release = () => {
    run++;
    clearTimeout(retryTimer);
    if (!session) return;
    clearTimeout(session.timers.resize);
    clearTimeout(session.timers.prompt);
    session.unlisten.forEach((unlisten) => unlisten());
    if (session.open) disconnect(session.id);
    session = null;
  };

  const markConnected = () => {
    if (!session || session.open) return;
    session.open = true;
    attempts = 0;
    const now = Date.now();
    const took = { ...state.took, server: now - state.stepStartedAt };
    const again = state.connectedOnce;
    update({
      status: "connected",
      connectedAt: now,
      silentSince: null,
      connectedOnce: true,
      retry: null,
      ending: null,
      took,
    });
    sendSize();
    const folder = options().getFolder?.();
    if (folder) openFolder(session, folder);
    const seconds = (((took.login ?? 0) + took.server) / 1000).toFixed(1);
    island().finishActivity(activityId(), {
      title: `${again ? "Connected again" : "Connected"} to ${options().server.name}`,
      detail: `Ready in ${seconds} seconds`,
      onOpen: () => options().onShow(),
    });
  };

  const handleLost = (closed: boolean) => {
    // The backend has ended this session already.
    if (session) session.open = false;
    release();
    options().onEnded?.(closed ? "closed" : "lost");
    if (closed) {
      target = null;
      update({
        status: "disconnected",
        connectedAt: null,
        silentSince: null,
        retry: null,
        ending: { kind: "closed" },
      });
      island().dismissActivity(activityId());
    } else {
      update({ connectedAt: null, silentSince: null });
      scheduleReconnect();
    }
  };

  /** False when it was given up meanwhile. Rejects when it fails. */
  const open = async (to: SshTarget): Promise<boolean> => {
    release();
    const current = run;
    // An ID of its own, so that a try given up earlier can't end this one.
    const opened: OpenSession = {
      id: uuidv4(),
      unlisten: [],
      open: false,
      input: "",
      sending: false,
      typed: false,
      shown: 0,
      lastOutputAt: 0,
      size,
      timers: {},
    };
    session = opened;
    update({ step: "server", stepStartedAt: Date.now() });

    // Listen before connecting, or the first lines get lost.
    const listeners = await Promise.all([
      listen<string>(`ssh-output-${opened.id}`, ({ payload }) => {
        if (run !== current) return;
        opened.lastOutputAt = Date.now();
        options().onOutput(payload, () => acknowledge(opened, payload.length));
      }),
      listen<BackendStatus>(`ssh-status-${opened.id}`, ({ payload }) => {
        if (run !== current) return;
        if (payload === "connected") markConnected();
        else if (payload === "silent") update({ silentSince: Date.now() - SILENT_AFTER_MS });
        else if (payload === "answering") update({ silentSince: null });
        else handleLost(payload === "closed");
      }),
    ]);
    if (run !== current) {
      listeners.forEach((unlisten) => unlisten());
      return false;
    }
    opened.unlisten = listeners;

    await invoke("ssh_connect", {
      sessionId: opened.id,
      ...to,
      ...opened.size,
      keepaliveSecs: options().keepaliveSecs,
      interactive: true,
    });
    if (run !== current) {
      disconnect(opened.id);
      return false;
    }
    markConnected();
    return true;
  };

  const connect = async () => {
    if (state.status === "connecting" || state.status === "connected") return;
    release();
    const mine = run;
    attempts = 0;
    const { server, getTarget } = options();
    const title = `Connecting to ${server.name}`;
    update({
      status: "connecting",
      step: "login",
      stepStartedAt: Date.now(),
      took: {},
      retry: null,
      ending: null,
    });
    begin(title, "Getting your saved login", "Still waiting for your saved login");
    let connecting: Promise<boolean> | undefined;
    let current = mine;
    try {
      const login = await getTarget();
      if (run !== mine) return;
      target = login;
      update({ took: { login: Date.now() - state.stepStartedAt } });
      begin(title, "Reaching the server and signing in", "No answer from the server yet");
      connecting = open(login);
      current = run;
      if (await connecting) options().onConnected?.();
    } catch (error) {
      if (run !== current) return;
      release();
      target = null;
      update({ status: "disconnected", ending: { kind: "failed", error } });
      const problem = explainConnectionError(error, options().server);
      fail(problem.title, problem.reason, "Try again");
    }
  };

  // ── Reconnecting ──────────────────────────────────────────────────

  const scheduleReconnect = (error?: unknown) => {
    const { autoReconnect, maxReconnectAttempts: max, server } = options();
    if (!target) return;
    if (!autoReconnect || attempts >= max) {
      update({
        status: "disconnected",
        retry: null,
        ending: { kind: "dropped", error, resumes: autoReconnect },
      });
      fail(
        `${server.name} dropped`,
        error === undefined
          ? "The connection was lost"
          : explainConnectionError(error, server).title,
        "Reconnect",
      );
      return;
    }
    const delay = BACKOFF_DELAYS[Math.min(attempts, BACKOFF_DELAYS.length - 1)];
    attempts++;
    update({
      status: "reconnecting",
      retry: { attempt: attempts, max, at: Date.now() + delay },
      ending: { kind: "dropped", error, resumes: true },
    });
    const next = `Next try in ${delay / 1000} s, attempt ${attempts} of ${max}`;
    begin(`${server.name} dropped`, next, next, { label: "Now", run: reconnectNow });
    // In short steps: a timer stands still while the computer sleeps, the clock doesn't.
    const wait = () => {
      const left = (state.retry?.at ?? 0) - Date.now();
      if (left <= 0) void reconnectNow();
      else retryTimer = setTimeout(wait, Math.min(left, 1000));
    };
    wait();
  };

  const reconnectNow = async () => {
    const { retry } = state;
    if (!target || !retry || retry.at === null) return;
    update({ retry: { ...retry, at: null }, took: {} });
    begin(
      `Reconnecting to ${options().server.name}`,
      `Attempt ${retry.attempt} of ${retry.max}`,
      "No answer from the server yet",
    );
    const opening = open(target);
    const current = run;
    try {
      await opening;
    } catch (error) {
      if (run !== current) return;
      release();
      const problem = explainConnectionError(error, options().server);
      // The user declined the server's key; retrying would only ask again.
      if (problem.raw.includes("Host key verification failed")) {
        update({ status: "disconnected", retry: null, ending: { kind: "failed", error } });
        fail(problem.title, problem.reason, "Try again");
        return;
      }
      scheduleReconnect(error);
    }
  };

  const stop = () => {
    if (state.status !== "connecting" && state.status !== "reconnecting") return;
    release();
    target = null;
    update({ status: "idle", retry: null, ending: { kind: "stopped" } });
    island().dismissActivity(activityId());
  };

  const retryFromStart = () => {
    clearTimeout(retryTimer);
    attempts = 0;
    scheduleReconnect(state.ending?.kind === "dropped" ? state.ending.error : undefined);
    void reconnectNow();
  };

  /** The user is back: try at once, also when the attempts ran out. */
  const resume = () => {
    if (document.visibilityState === "hidden") return;
    const waiting = state.retry !== null && state.retry.at !== null;
    if (waiting || (state.ending?.kind === "dropped" && state.ending.resumes && !state.retry)) retryFromStart();
  };

  /** The network is back. An attempt that runs began without it, so start over. */
  const resumeOnline = () => {
    if (state.status === "reconnecting") retryFromStart();
    else resume();
  };

  // ── Using it ──────────────────────────────────────────────────────

  // One call at a time, because parallel ones could arrive out of order. What
  // comes in meanwhile goes into the next one.
  const write = (data: string): boolean => {
    if (state.status !== "connected" || !session) return false;
    session.typed ||= !isTerminalReply(data);
    if (data === INTERRUPT) {
      // It also throws away what is still waiting, as a terminal does with input
      // that no program has read. The rest of a paste would run otherwise. A
      // program that waits for the end of the paste still gets that.
      session.input = session.input.includes(PASTE_END) ? PASTE_END + data : data;
    } else session.input += data;
    if (!session.sending) void sendInput(session);
    return true;
  };

  const sendInput = async (to: OpenSession) => {
    to.sending = true;
    // Keys of the same moment go together.
    await Promise.resolve();
    while (to.input && session === to) {
      const end = wholeCharacters(to.input, WRITE_SIZE);
      const data = to.input.slice(0, end);
      to.input = to.input.slice(end);
      try {
        await invoke("ssh_write", { sessionId: to.id, data });
      } catch (err) {
        if (session !== to) return;
        if (isSessionLost(err)) return handleLost(false);
        // The shell has ended. Its status says so.
        to.input = "";
      }
    }
    to.sending = false;
  };

  /** Without this the server stops sending after a while. */
  const acknowledge = (to: OpenSession, chars: number) => {
    to.shown += chars;
    if (to.shown < ACKNOWLEDGE_SIZE || session !== to) return;
    const shown = to.shown;
    to.shown = 0;
    // Fails only for a session that has ended, which needs none.
    invoke("ssh_acknowledge", { sessionId: to.id, chars: shown }).catch(() => {});
  };

  const openFolder = (to: OpenSession, folder: string) => {
    const started = Date.now();
    const check = () => {
      if (session !== to || to.typed) return;
      const now = Date.now();
      const ready = to.lastOutputAt > 0 && now - to.lastOutputAt >= PROMPT_QUIET_MS;
      // The space keeps it out of the history of most shells.
      if (ready || now - started >= PROMPT_LIMIT_MS) write(` cd ${shellQuote(folder)}\r`);
      else to.timers.prompt = setTimeout(check, 50);
    };
    check();
  };

  const sendSize = () => {
    if (!session?.open) return;
    const to = session;
    if (to.size.cols === size.cols && to.size.rows === size.rows) return;
    to.size = size;
    invoke("ssh_resize", { sessionId: to.id, ...size }).catch((err) => {
      if (session === to && isSessionLost(err)) handleLost(false);
    });
  };

  const resize = (cols: number, rows: number) => {
    size = { cols, rows };
    if (!session) return;
    clearTimeout(session.timers.resize);
    session.timers.resize = setTimeout(sendSize, RESIZE_DELAY_MS);
  };

  const mount = () => {
    window.addEventListener("online", resumeOnline);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("online", resumeOnline);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      release();
      target = null;
      island().dismissActivity(activityId());
    };
  };

  return { connect, stop, reconnectNow, write, resize, mount };
}

export function useSshSession(options: SshSessionOptions) {
  const latest = useRef(options);
  latest.current = options;
  const [state, setState] = useState(IDLE);
  const [connection] = useState(() => createSshConnection(() => latest.current, setState));
  useEffect(() => connection.mount(), [connection]);
  return { state, connection };
}

/** Where to cut `text` at `max`, without splitting a character of two units. */
function wholeCharacters(text: string, max: number): number {
  if (text.length <= max) return text.length;
  const last = text.charCodeAt(max - 1);
  return last >= 0xd800 && last < 0xdc00 ? max - 1 : max;
}
