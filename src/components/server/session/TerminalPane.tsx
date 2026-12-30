import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { AnimatePresence } from "framer-motion";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import "@xterm/xterm/css/xterm.css";
import dayjs from "dayjs";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { X } from "lucide-react";
import { toast } from "sonner";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { MenuDef } from "@/components/ui/menu";
import { useSshSession, type SshConnection, type SshSessionState } from "@/hooks/useSshSession";
import { toastError } from "@/lib/errors";
import { openInOS } from "@/lib/osOpen";
import { resolveServerAuth } from "@/lib/serverAuth";
import { leaveProgram, reportedFolder, terminalText } from "@/lib/terminalText";
import { cn } from "@/lib/utils";
import { useServerStore } from "@/stores/serverStore";
import { useSettingsStore } from "@/stores/settingsStore";
import type { ServerCredentialRow } from "@/types/db";
import { ConsoleButton } from "./ConsoleButton";
import { consoleTheme } from "./consoleTheme";
import { ReconnectCard } from "./ReconnectCard";
import { describeConnection } from "./sessionStatus";
import { terminalAction } from "./terminalActions";
import { FIND_LIMIT, type FindOptions, type FindResult } from "./TerminalSearch";
import { useNow } from "./useNow";

export const DEFAULT_FONT_SIZE = 13;

/** What the tab does with a pane */
export interface PaneHandle {
  connection: SshConnection;
  focus: () => void;
  /** Send input as it is */
  type: (data: string) => void;
  /** Send text the way a paste arrives */
  paste: (text: string) => void;
  /** The program marks pastes, so their lines don't run by themselves */
  takesPastes: () => boolean;
  hasSelection: () => boolean;
  copy: () => void;
  selectAll: () => void;
  clear: () => void;
  saveOutput: () => Promise<void>;
  find: (options: FindOptions, step: "first" | "next" | "previous") => void;
  endFind: () => void;
}

/** The current match is also selected, which covers its background. So it gets a border. */
const FIND_COLORS = {
  dark: { matchBackground: "#574a1f", activeMatchBackground: "#b3661a", activeMatchBorder: "#ffc98f" },
  light: { matchBackground: "#ffe49a", activeMatchBackground: "#ffb14d", activeMatchBorder: "#b35c00" },
};

const TONE_DOTS = {
  ok: "bg-[#7de6be]",
  working: "bg-[#8fb4ff]",
  slow: "bg-[#ffc98f]",
  failed: "bg-[#ffa3a6]",
  idle: "border-[1.5px] border-[#8fa3d1]",
  new: "bg-[#8fb4ff]",
} as const;

/** The top of a pane when there are several */
function PaneBar({
  name,
  active,
  state,
  onClose,
}: {
  name: string;
  active: boolean;
  state: SshSessionState;
  onClose: () => void;
}) {
  const quiet = state.status === "connected" && state.silentSince === null;
  const now = useNow(!quiet);
  const { tone, label, detail } = describeConnection(state, now);
  return (
    <div
      className={cn(
        "flex h-7 shrink-0 items-center gap-2 border-b border-white/8 pr-1.5 pl-3 text-[11px] transition-colors duration-150",
        active ? "bg-[#8fb4ff]/18 text-white" : "text-[#a9b8dd]",
      )}
    >
      <span role="img" aria-label={label} className={cn("size-2 shrink-0 rounded-full", TONE_DOTS[tone])} />
      <span className={cn("min-w-0 truncate", active && "font-semibold")}>{name}</span>
      {!quiet && (
        <span className="min-w-0 flex-1 truncate tabular-nums">
          {label}
          {detail && `, ${detail[0].toLowerCase()}${detail.slice(1)}`}
        </span>
      )}
      <span className="ml-auto">
        <ConsoleButton small label={`Close ${name}`} onClick={onClose}>
          <X />
        </ConsoleButton>
      </span>
    </div>
  );
}

/** One shell with its own connection. A tab shows up to four of them. */
export function TerminalPane({
  id,
  name,
  server,
  style,
  split,
  active,
  onScreen,
  typedByAll,
  covered,
  clearOfAiButton,
  startFolder,
  menu,
  onHandle,
  onState,
  onFolder,
  onInput,
  onPaste,
  onFound,
  onSize,
  onMenuClosed,
  onActivate,
  onEdit,
  onShow,
  onClose,
}: {
  id: string;
  name: string;
  server: ServerCredentialRow;
  style: CSSProperties;
  /** There are other panes beside it */
  split: boolean;
  /** The pane that the tab works with */
  active: boolean;
  /** The tab is the visible one */
  onScreen: boolean;
  /** Input goes to all panes */
  typedByAll: boolean;
  /** Something else shows the first connection */
  covered: boolean;
  /** Its corner is under the floating AI button */
  clearOfAiButton: boolean;
  startFolder?: string;
  menu: () => MenuDef;
  onHandle: (id: string, handle: PaneHandle | null) => void;
  onState: (id: string, state: SshSessionState) => void;
  onFolder: (id: string, folder: string) => void;
  onInput: (id: string, data: string) => void;
  onPaste: (id: string, text: string) => void;
  onFound: (id: string, result: FindResult) => void;
  onSize: (id: string, size: string) => void;
  onMenuClosed: () => void;
  onActivate: (id: string) => void;
  onEdit: () => void;
  onShow: () => void;
  onClose: (id: string) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const folderRef = useRef(startFolder);
  const [cardHidden, setCardHidden] = useState(false);

  const getSetting = useSettingsStore((s) => s.getSetting);
  const fontSize = useSettingsStore((s) => Number(s.getSetting("ssh_terminal_font_size"))) || DEFAULT_FONT_SIZE;
  const fontFamily = useSettingsStore((s) => s.getSetting("ssh_terminal_font_family", "JetBrains Mono"));
  const themeName = useSettingsStore((s) => s.getSetting("ssh_terminal_theme", "dark"));
  const looks = {
    fontSize,
    fontFamily: `"${fontFamily}", "Menlo", "Courier New", monospace`,
    theme: consoleTheme(themeName),
  };
  const themeRef = useRef(themeName);
  themeRef.current = themeName;

  const { state, connection } = useSshSession({
    id,
    server,
    getTarget: async () => ({
      host: server.host,
      port: server.port,
      username: server.username,
      ...(await resolveServerAuth(server)),
    }),
    getFolder: () => folderRef.current,
    onOutput: (data, shown) => {
      if (termRef.current) termRef.current.write(data, shown);
      else shown();
    },
    onEnded: (reason) => {
      if (termRef.current) leaveProgram(termRef.current, reason === "lost" ? "Connection lost" : "Session ended");
    },
    // Update last_connected_at (optimistic, no full reload)
    onConnected: () => void useServerStore.getState().touchServerConnected(server.id),
    onShow,
    autoReconnect: getSetting("ssh_auto_reconnect", "true") === "true",
    maxReconnectAttempts: Number(getSetting("ssh_auto_reconnect_max_attempts", "5")) || 5,
    keepaliveSecs: Number(getSetting("ssh_keepalive_interval", "30")) || 30,
  });
  const { status, connectedOnce, ending } = state;
  const connected = status === "connected";

  // The listeners of the terminal outlive a render.
  const callbacks = useRef({ onInput, onFolder, onFound, onSize });
  callbacks.current = { onInput, onFolder, onFound, onSize };

  useEffect(() => onState(id, state), [id, state, onState]);

  /** Fit to the box. While hidden it has no size, so keep the last one. */
  const fit = useCallback(() => {
    const term = termRef.current;
    if (!term || !boxRef.current?.clientWidth) return;
    fitAddonRef.current?.fit();
    connection.resize(term.cols, term.rows);
    callbacks.current.onSize(id, `${term.cols} x ${term.rows}`);
  }, [id, connection]);

  useEffect(() => {
    if (!boxRef.current) return;
    const term = new Terminal({
      ...looks,
      cursorBlink: true,
      cursorStyle: "block",
      allowTransparency: true,
      scrollback: 10000,
      // Marks for search results
      allowProposedApi: true,
    });
    const fitAddon = new FitAddon();
    const search = new SearchAddon({ highlightLimit: FIND_LIMIT });
    term.loadAddon(fitAddon);
    term.loadAddon(search);
    term.loadAddon(
      new WebLinksAddon((_event, uri) => {
        openInOS(uri).catch((err) => toastError("Couldn't open the link", err));
      }),
    );
    term.open(boxRef.current);
    termRef.current = term;
    fitAddonRef.current = fitAddon;
    searchRef.current = search;
    // Also the size that the first connection asks for
    fit();

    // The tab handles these, and the shell must not get them too.
    term.attachCustomKeyEventHandler((e) => terminalAction(e) === null);
    term.onData((data) => callbacks.current.onInput(id, data));
    term.parser.registerOscHandler(7, (data) => {
      const folder = reportedFolder(data);
      if (folder) {
        folderRef.current = folder;
        callbacks.current.onFolder(id, folder);
      }
      return true;
    });
    search.onDidChangeResults(({ resultIndex, resultCount }) =>
      callbacks.current.onFound(id, { index: resultIndex, total: resultCount }),
    );

    const resizeObserver = new ResizeObserver(fit);
    resizeObserver.observe(boxRef.current);
    return () => {
      resizeObserver.disconnect();
      term.dispose();
      termRef.current = null;
    };
    // Changes of the look go into this terminal, below, to keep its output.
  }, [id, fit]);

  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options = looks;
    fit();
    // `looks` is made of these
  }, [fontSize, fontFamily, themeName, fit]);

  /** What was copied lights up once. */
  const flashSelection = useCallback(() => {
    const term = termRef.current;
    if (!term) return;
    const theme = consoleTheme(themeRef.current);
    term.options.theme = { ...theme, selectionBackground: "#8fb4ffb3" };
    setTimeout(() => {
      if (termRef.current === term) term.options.theme = consoleTheme(themeRef.current);
    }, 200);
  }, []);

  // Connect once. In a timeout, so that StrictMode's extra mount in
  // development doesn't open a second connection.
  useEffect(() => {
    const timer = setTimeout(() => void connection.connect(), 0);
    return () => clearTimeout(timer);
  }, [connection]);

  // Let the user type when it connects or comes on screen, but don't take the
  // focus from something else the user went on with.
  useEffect(() => {
    if (!connected || !active || !onScreen) return;
    const focused = document.activeElement;
    const tab = boxRef.current?.closest("[data-terminal-tab]");
    if (!focused || focused === document.body || tab?.contains(focused)) termRef.current?.focus();
  }, [connected, active, onScreen]);

  // Show the card again after each change, such as the next drop
  const endingKind = ending?.kind;
  useEffect(() => {
    if (connected || endingKind !== "dropped") setCardHidden(false);
  }, [connected, endingKind]);

  useEffect(() => {
    const type = (data: string) => {
      if (!connection.write(data)) setCardHidden(false);
    };
    const copy = () => {
      const text = termRef.current?.getSelection();
      if (!text) return;
      navigator.clipboard
        .writeText(text)
        .then(flashSelection, (err) => toastError("Couldn't copy the text", err));
    };
    onHandle(id, {
      connection,
      focus: () => termRef.current?.focus(),
      type,
      paste: (text) => {
        const lines = text.replace(/\r?\n/g, "\r");
        // Without escape characters, or the text could end the paste by itself.
        type(
          termRef.current?.modes.bracketedPasteMode
            ? `\x1b[200~${lines.split("\x1b").join("")}\x1b[201~`
            : lines,
        );
        termRef.current?.scrollToBottom();
      },
      takesPastes: () => termRef.current?.modes.bracketedPasteMode ?? false,
      hasSelection: () => termRef.current?.hasSelection() ?? false,
      copy,
      selectAll: () => termRef.current?.selectAll(),
      clear: () => termRef.current?.clear(),
      saveOutput: async () => {
        if (!termRef.current) return;
        const text = terminalText(termRef.current);
        const fileName = `${server.name.replace(/[\\/:]/g, "-")} ${dayjs().format("YYYY-MM-DD HH.mm")}.txt`;
        try {
          const path = await save({ defaultPath: fileName });
          if (!path) return;
          await writeTextFile(path, text);
          toast.success("Output saved", { description: path.split(/[\\/]/).pop() });
        } catch (err) {
          toastError("Couldn't save the output", err);
        }
      },
      find: ({ query, caseSensitive, regex }, step) => {
        const search = searchRef.current;
        if (!search) return;
        const colors = FIND_COLORS[themeRef.current === "light" ? "light" : "dark"];
        const options = {
          caseSensitive,
          regex,
          incremental: step === "first",
          decorations: {
            ...colors,
            matchOverviewRuler: colors.matchBackground,
            activeMatchColorOverviewRuler: colors.activeMatchBackground,
          },
        };
        try {
          if (regex) new RegExp(query);
        } catch {
          search.clearDecorations();
          callbacks.current.onFound(id, "invalid");
          return;
        }
        // Otherwise the addon keeps the old matches when only an option changed.
        if (step === "first") search.clearDecorations();
        if (step === "next") search.findNext(query, options);
        else search.findPrevious(query, options);
      },
      endFind: () => {
        searchRef.current?.clearDecorations();
        termRef.current?.clearSelection();
      },
    });
    return () => onHandle(id, null);
  }, [id, connection, onHandle, server.name, flashSelection]);

  return (
    <section
      aria-label={name}
      style={style}
      onPointerDownCapture={() => onActivate(id)}
      onFocusCapture={() => onActivate(id)}
      className="absolute flex animate-[ov-fade-in_160ms_ease-out] flex-col overflow-hidden"
    >
      {split && <PaneBar name={name} active={active} state={state} onClose={() => onClose(id)} />}
      <div className="relative min-h-0 flex-1 [container-type:size]">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              // Cmd+C on macOS, which doesn't go through the menu
              onCopy={flashSelection}
              onPasteCapture={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onPaste(id, e.clipboardData.getData("text/plain"));
              }}
              className={cn(
                "h-full pr-2",
                split ? "pt-2 pl-3" : "pt-3 pl-4",
                // A short pane needs its rows more
                clearOfAiButton ? "pb-14 [@container(max-height:170px)]:pb-2" : "pb-2",
              )}
              style={{ background: looks.theme.background }}
            >
              <div ref={boxRef} className="h-full w-full overflow-hidden [&_.xterm-viewport]:!bg-transparent" />
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent
            console
            menu={menu}
            className="min-w-60"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              onMenuClosed();
            }}
          />
        </ContextMenu>
        <AnimatePresence>
          {!covered && !connected && !cardHidden && (
            <ReconnectCard
              key="reconnect"
              server={server}
              session={state}
              compact={split}
              focus={onScreen && active && connectedOnce && !!boxRef.current?.contains(document.activeElement)}
              onReconnectNow={() => void connection.reconnectNow()}
              onReconnect={() => void connection.connect()}
              onStop={connection.stop}
              onEdit={onEdit}
              onClose={() => onClose(id)}
              onHide={() => setCardHidden(true)}
            />
          )}
        </AnimatePresence>
      </div>
      {split && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-0 z-10 transition-opacity duration-150",
            typedByAll ? "shadow-[inset_0_0_0_1.5px_#ffc98f]" : "shadow-[inset_0_0_0_1.5px_#8fb4ff]",
            !typedByAll && !active && "opacity-0",
          )}
        />
      )}
    </section>
  );
}
