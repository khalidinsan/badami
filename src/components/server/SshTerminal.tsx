import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { invoke } from "@tauri-apps/api/core";
import {
  Bookmark,
  ClipboardPaste,
  Columns2,
  Copy,
  Eraser,
  FolderOpen,
  Keyboard,
  Rows2,
  Save,
  Search,
  TextSelect,
  X,
} from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { useCloseInnerTab, useTabActive, useTabKeydown } from "@/components/layout/TabActive";
import type { MenuAction, MenuDef } from "@/components/ui/menu";
import { EASE_LEAVE, EASE_OUT } from "@/components/ui/motion";
import type { SshConnectionStatus, SshSessionState } from "@/hooks/useSshSession";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { isTerminalReply, pastedLines } from "@/lib/terminalText";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { cn } from "@/lib/utils";
import type { ServerCredentialRow } from "@/types/db";
import { openServerForm } from "./openServerForm";
import { SavedCommandsPanel } from "./SavedCommandsPanel";
import { ConnectionStatus } from "./session/ConnectionStatus";
import { ConnectPanel } from "./session/ConnectPanel";
import { ConsoleButton } from "./session/ConsoleButton";
import { PaneDivider } from "./session/PaneDivider";
import {
  layoutPanes,
  MAX_PANES,
  paneBeside,
  paneIds,
  removePane,
  setRatio,
  splitPane,
  type PaneTree,
  type SplitDirection,
} from "./session/panes";
import { mainStatus } from "./session/sessionStatus";
import { actionKeys, terminalAction, type TerminalAction } from "./session/terminalActions";
import { DEFAULT_FONT_SIZE, TerminalPane, type PaneHandle } from "./session/TerminalPane";
import { TerminalSearch, type FindOptions, type FindResult } from "./session/TerminalSearch";

/** How long the joined plugs stay before the terminal shows */
const CONNECTED_SHOWN_MS = 650;
/** Lines of a paste that the question shows */
const PASTE_LINES_SHOWN = 6;
const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 32;

interface SshTerminalProps {
  /** Session tab */
  sessionId: string;
  server: ServerCredentialRow;
  onStatusChange?: (status: SshConnectionStatus) => void;
  /** The shell reported the folder it is in */
  onFolderChange?: (folder: string) => void;
  onOpenFileManager?: () => void;
  /** Bring this session on screen */
  onShow: () => void;
  /** Close this session */
  onClose: () => void;
  /** Folder to start in */
  initialCdPath?: string;
}

/** A terminal tab: up to four shells on one server, side by side. */
export function SshTerminal({
  sessionId,
  server,
  onStatusChange,
  onFolderChange,
  onOpenFileManager,
  onShow,
  onClose,
  initialCdPath,
}: SshTerminalProps) {
  const { isActive } = useTabActive();
  const rootRef = useRef<HTMLDivElement>(null);
  const handles = useRef(new Map<string, PaneHandle>());

  const [tree, setTree] = useState<PaneTree>({ pane: sessionId });
  const [activePane, setActivePane] = useState(sessionId);
  /** In the order they were opened, for their names */
  const [opened, setOpened] = useState([{ id: sessionId, number: 1, startFolder: initialCdPath }]);
  const [states, setStates] = useState<Record<string, SshSessionState>>({});
  const [folders, setFolders] = useState<Record<string, string>>({});
  const [typeInAll, setTypeInAll] = useState(false);

  const [findOptions, setFindOptions] = useState<FindOptions | null>(null);
  const [findFocus, setFindFocus] = useState(0);
  const [found, setFound] = useState<FindResult>(null);
  const [commandsPanelOpen, setCommandsPanelOpen] = useState(false);
  const [sizes, setSizes] = useState<Record<string, string>>({});
  /** The terminal has taken the place of the connection panel */
  const [revealed, setRevealed] = useState(false);
  /** For the menu, as it was when it opened */
  const [hasSelection, setHasSelection] = useState(false);

  const { panes, dividers } = useMemo(() => layoutPanes(tree), [tree]);
  const split = panes.length > 1;
  const full = panes.length >= MAX_PANES;
  const state: SshSessionState | undefined = states[activePane];
  const connected = state?.status === "connected";
  const pane = () => handles.current.get(activePane);

  // ── What the panes report ─────────────────────────────────────────

  const handleHandle = useCallback((id: string, handle: PaneHandle | null) => {
    if (handle) handles.current.set(id, handle);
    else handles.current.delete(id);
  }, []);
  const handleState = useCallback(
    (id: string, next: SshSessionState) => setStates((s) => ({ ...s, [id]: next })),
    [],
  );
  const handleFolder = useCallback(
    (id: string, folder: string) => setFolders((f) => (f[id] === folder ? f : { ...f, [id]: folder })),
    [],
  );
  const handleSize = useCallback(
    (id: string, size: string) => setSizes((s) => (s[id] === size ? s : { ...s, [id]: size })),
    [],
  );
  const activePaneRef = useRef(activePane);
  activePaneRef.current = activePane;
  const handleFound = useCallback((id: string, result: FindResult) => {
    if (id === activePaneRef.current) setFound(result);
  }, []);

  const status = mainStatus(panes.flatMap(({ id }) => states[id] ?? []));
  useEffect(() => onStatusChange?.(status), [status]);
  const folder = folders[activePane];
  useEffect(() => {
    if (folder) onFolderChange?.(folder);
  }, [folder]);

  useEffect(() => {
    const { setReconnect } = useServerSessionStore.getState();
    setReconnect(sessionId, () => {
      const { connection } = handles.current.get(activePaneRef.current) ?? {};
      void connection?.connect();
    });
    return () => setReconnect(sessionId, null);
  }, [sessionId]);

  const connectedOnce = panes.some(({ id }) => states[id]?.connectedOnce);
  useEffect(() => {
    if (!connectedOnce || revealed) return;
    const timer = setTimeout(() => setRevealed(true), CONNECTED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [connectedOnce, revealed]);

  // ── Panes ─────────────────────────────────────────────────────────

  // Moving to another pane also moves the keyboard and the search.
  const shownFind = useRef(activePane);
  useEffect(() => {
    if (shownFind.current === activePane) return;
    handles.current.get(shownFind.current)?.endFind();
    shownFind.current = activePane;
    setFound(null);
    if (findOptions) pane()?.find(findOptions, "first");
  }, [activePane, findOptions]);

  const moveTo = (id: string | undefined) => {
    if (!id) return;
    setActivePane(id);
    handles.current.get(id)?.focus();
  };

  const addPane = (direction: SplitDirection) => {
    if (full || !revealed) return;
    const id = uuidv4();
    setTree(splitPane(tree, activePane, direction, id, uuidv4()));
    const number = Math.max(...opened.map((p) => p.number)) + 1;
    setOpened([...opened, { id, number, startFolder: folders[activePane] }]);
    setActivePane(id);
  };

  const closePane = (id: string) => {
    if (!split) {
      onClose();
      return;
    }
    const next = removePane(tree, id);
    const rest = paneIds(next);
    if (id === activePane) {
      const sides = ["left", "up", "right", "down"] as const;
      const beside = sides.map((side) => paneBeside(tree, id, side)).find((other) => other && rest.includes(other));
      moveTo(beside ?? rest[0]);
    }
    if (rest.length === 1) setTypeInAll(false);
    setTree(next);
    const without = <T,>({ [id]: _closed, ...others }: Record<string, T>) => others;
    setOpened((o) => o.filter((p) => p.id !== id));
    setStates(without);
    setFolders(without);
  };
  useCloseInnerTab(() => {
    if (!split) return false;
    closePane(activePane);
    return true;
  });

  // ── Input ─────────────────────────────────────────────────────────

  const targets = (id: string): PaneHandle[] =>
    (typeInAll ? panes.map((p) => p.id) : [id]).flatMap((target) => handles.current.get(target) ?? []);

  const handleInput = (id: string, data: string) => {
    const to = isTerminalReply(data) ? [handles.current.get(id)] : targets(id);
    for (const handle of to) handle?.type(data);
  };

  const paste = async (id: string, text: string) => {
    if (!text) return;
    const to = targets(id);
    const lines = pastedLines(text);
    if (lines > 1 && to.some((handle) => !handle.takesPastes())) {
      const shown = text.split(/\r\n|\r|\n/).slice(0, PASTE_LINES_SHOWN);
      const confirmed = await confirmAction({
        title: `Paste ${lines} lines?`,
        description: "Each line can run as its own command.",
        icon: ClipboardPaste,
        tone: "amber",
        body: (
          <pre className="bg-console overflow-x-auto rounded-2xl px-4 py-3 font-mono text-xs leading-5 text-[#dce6ff]">
            {shown.join("\n")}
            {lines > shown.length && (
              <span className="text-[#8fa3d1]">{`\nand ${lines - shown.length} more`}</span>
            )}
          </pre>
        ),
        confirmLabel: `Paste ${lines} lines`,
      });
      handles.current.get(id)?.focus();
      if (!confirmed) return;
    }
    for (const handle of to) handle.paste(text);
  };

  const pasteClipboard = async () => {
    const id = activePane;
    try {
      await paste(id, await invoke<string>("read_clipboard_text"));
    } catch (err) {
      toastError("Couldn't paste", err);
    }
  };

  const runSavedCommand = async (command: string, run: boolean) => {
    if (run) {
      for (const handle of targets(activePane)) {
        handle.paste(command);
        handle.type("\r");
      }
    } else await paste(activePane, command);
    pane()?.focus();
  };

  // ── Search ────────────────────────────────────────────────────────

  const openFind = () => {
    setFindOptions((o) => o ?? { query: "", caseSensitive: false, regex: false });
    setFindFocus((n) => n + 1);
  };
  const changeFind = (options: FindOptions) => {
    setFindOptions(options);
    if (options.query) pane()?.find(options, "first");
    else {
      setFound(null);
      pane()?.endFind();
    }
  };
  const stepFind = (back: boolean) => {
    if (findOptions?.query) pane()?.find(findOptions, back ? "previous" : "next");
  };
  const closeFind = () => {
    setFindOptions(null);
    setFound(null);
    pane()?.endFind();
    pane()?.focus();
  };

  // ── Actions, from keys and the menu ───────────────────────────────

  const setFontSize = (size: number) =>
    void useSettingsStore
      .getState()
      .saveSetting("ssh_terminal_font_size", String(Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size))));
  const fontSize = () =>
    Number(useSettingsStore.getState().getSetting("ssh_terminal_font_size")) || DEFAULT_FONT_SIZE;

  const act = (action: TerminalAction) => {
    switch (action) {
      case "copy":
        return pane()?.copy();
      case "paste":
        return void pasteClipboard();
      case "selectAll":
        return pane()?.selectAll();
      case "find":
        return openFind();
      case "findNext":
      case "findPrevious":
        return stepFind(action === "findPrevious");
      case "splitRight":
        return addPane("right");
      case "splitDown":
        return addPane("down");
      case "closePane":
        return closePane(activePane);
      case "bigger":
        return setFontSize(fontSize() + 1);
      case "smaller":
        return setFontSize(fontSize() - 1);
      case "normalSize":
        return setFontSize(DEFAULT_FONT_SIZE);
      default:
        return moveTo(paneBeside(tree, activePane, action));
    }
  };

  useTabKeydown((e) => {
    const action = terminalAction(e);
    const focused = document.activeElement;
    if (!action || e.defaultPrevented || !revealed) return;
    if (focused && focused !== document.body && !rootRef.current?.contains(focused)) return;
    e.preventDefault();
    act(action);
  });

  const menuItem = (action: TerminalAction, label: string, icon: typeof Copy, disabled = false): MenuAction => ({
    label,
    icon,
    keys: actionKeys(action) || undefined,
    disabled,
    onSelect: () => act(action),
  });
  const menu = (): MenuDef => ({
    groups: [
      {
        items: [
          menuItem("copy", "Copy", Copy, !hasSelection),
          menuItem("paste", "Paste", ClipboardPaste, !connected),
          menuItem("selectAll", "Select all", TextSelect),
        ],
      },
      {
        items: [
          menuItem("find", "Find", Search),
          { label: "Save output to a file", icon: Save, onSelect: () => void pane()?.saveOutput() },
          { label: "Clear", icon: Eraser, onSelect: () => pane()?.clear() },
        ],
      },
      {
        label: full ? `${MAX_PANES} panes are the most a tab holds` : undefined,
        items: [
          menuItem("splitRight", "Split right", Columns2, full),
          menuItem("splitDown", "Split down", Rows2, full),
          split && {
            label: typeInAll ? "Type in this pane only" : "Type in all panes",
            icon: Keyboard,
            onSelect: () => setTypeInAll(!typeInAll),
          },
          split && menuItem("closePane", "Close pane", X),
        ],
      },
    ],
  });

  const splitTip = (label: string) => (full ? `${MAX_PANES} panes are the most a tab holds` : label);
  const paneNames = new Map(
    opened.map(({ id, number }) => {
      const at = folders[id]?.split("/").filter(Boolean).pop() ?? (folders[id] ? "/" : null);
      return [id, split ? `Shell ${number}${at ? `, ${at}` : ""}` : `Terminal on ${server.name}`];
    }),
  );

  return (
    <div ref={rootRef} data-terminal-tab className="relative h-full">
      {/* Laid out from the start, so that the shell opens with the right size */}
      <motion.div
        inert={!connectedOnce}
        initial={false}
        animate={{ opacity: revealed ? 1 : 0 }}
        transition={{ duration: 0.25 }}
        className="bg-console elev-card flex h-full flex-col overflow-hidden rounded-2xl"
      >
        <div className="flex h-11 shrink-0 items-center gap-1 border-b border-white/8 px-3">
          {state && (
            <ConnectionStatus
              state={state}
              about={split ? `${panes.length} panes` : [server.username, sizes[activePane]].filter(Boolean).join(", ")}
              onReconnectNow={() => void pane()?.connection.reconnectNow()}
              onReconnect={() => void pane()?.connection.connect()}
            />
          )}
          {split && (
            <ConsoleButton
              label="Type in all panes"
              pressed={typeInAll}
              onClick={() => {
                setTypeInAll(!typeInAll);
                pane()?.focus();
              }}
            >
              <Keyboard />
            </ConsoleButton>
          )}
          <ConsoleButton
            label="Split right"
            tip={splitTip("Split right")}
            keys={actionKeys("splitRight")}
            disabled={full}
            onClick={() => addPane("right")}
          >
            <Columns2 />
          </ConsoleButton>
          <ConsoleButton
            label="Split down"
            tip={splitTip("Split down")}
            keys={actionKeys("splitDown")}
            disabled={full}
            onClick={() => addPane("down")}
          >
            <Rows2 />
          </ConsoleButton>
          {onOpenFileManager && (
            <ConsoleButton label="Open file manager" onClick={onOpenFileManager}>
              <FolderOpen />
            </ConsoleButton>
          )}
          <ConsoleButton
            label="Saved commands"
            pressed={commandsPanelOpen}
            onClick={() => setCommandsPanelOpen(!commandsPanelOpen)}
          >
            <Bookmark />
          </ConsoleButton>
          <ConsoleButton
            label="Find"
            keys={actionKeys("find")}
            pressed={findOptions !== null}
            onClick={() => (findOptions ? closeFind() : openFind())}
          >
            <Search />
          </ConsoleButton>
        </div>

        {typeInAll && (
          <div
            role="status"
            className="flex shrink-0 animate-[ov-fade-in_200ms_ease-out] items-center gap-2 border-b border-white/8 bg-[#ffc98f]/15 py-1.5 pr-2 pl-3 text-xs text-[#ffc98f]"
          >
            <Keyboard className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">
              What you type, paste, or run goes to every pane.
            </span>
            <button
              type="button"
              onClick={() => {
                setTypeInAll(false);
                pane()?.focus();
              }}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-white/15 px-3 font-semibold text-white outline-none hover:bg-white/25 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" />
              Turn off
            </button>
          </div>
        )}

        {/* Panes + Commands panel */}
        <div
          className="@container relative min-h-0 flex-1 overflow-hidden"
          onContextMenuCapture={() => setHasSelection(pane()?.hasSelection() ?? false)}
        >
          {/* The panel stands beside the panes when there is room, so that the prompt stays in sight */}
          <div
            className={cn(
              "absolute inset-0 transition-transform duration-200 ease-out-quint",
              commandsPanelOpen && "@min-[900px]:right-[316px]",
              // The find bar must not hide a match in the first lines. One pane has room to move down
              // without a new size; several share the space anew.
              findOptions && (split ? "top-10" : "translate-y-10"),
            )}
          >
            {/* In the order they were opened: moving a pane in the page would close its connection. */}
            {opened.map(({ id, startFolder }) => {
              const box = panes.find((p) => p.id === id)?.box;
              if (!box) return null;
              return (
                <TerminalPane
                  key={id}
                  id={id}
                  name={paneNames.get(id) ?? ""}
                  server={server}
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    width: `${box.width * 100}%`,
                    height: `${box.height * 100}%`,
                  }}
                  split={split}
                  active={id === activePane}
                  onScreen={isActive && connectedOnce}
                  typedByAll={typeInAll}
                  covered={!revealed}
                  clearOfAiButton={box.x + box.width > 0.999 && box.y + box.height > 0.999}
                  startFolder={startFolder}
                  menu={menu}
                  onHandle={handleHandle}
                  onState={handleState}
                  onFolder={handleFolder}
                  onInput={handleInput}
                  onPaste={(target, text) => void paste(target, text)}
                  onFound={handleFound}
                  onSize={handleSize}
                  onMenuClosed={() => {
                    if (!rootRef.current?.querySelector("[role=search] input:focus")) pane()?.focus();
                  }}
                  onActivate={setActivePane}
                  onEdit={() => openServerForm({ server })}
                  onShow={() => {
                    onShow();
                    setActivePane(id);
                  }}
                  onClose={closePane}
                />
              );
            })}
            {dividers.map((divider) => (
              <PaneDivider
                key={divider.id}
                divider={divider}
                onChange={(ratio) => setTree((t) => setRatio(t, divider.id, ratio))}
              />
            ))}
          </div>
          <AnimatePresence>
            {findOptions && (
              <TerminalSearch
                options={findOptions}
                result={found}
                focusKey={findFocus}
                onChange={changeFind}
                onStep={stepFind}
                onClose={closeFind}
              />
            )}
          </AnimatePresence>
          <AnimatePresence>
            {commandsPanelOpen && (
              <motion.div
                key="commands"
                initial={{ x: "105%" }}
                animate={{ x: 0, transition: { duration: 0.44, ease: EASE_OUT } }}
                exit={{ x: "105%", transition: { duration: 0.22, ease: EASE_LEAVE } }}
                className={cn(
                  "pointer-events-none absolute bottom-2 right-2 z-30 w-[300px] max-w-[calc(100%-1rem)] *:pointer-events-auto",
                  findOptions ? "top-12" : "top-2",
                )}
              >
                <SavedCommandsPanel
                  serverId={server.id}
                  serverName={server.name}
                  projectId={server.project_id}
                  connected={connected}
                  onRunCommand={(command, run) => void runSavedCommand(command, run)}
                  onClose={() => setCommandsPanelOpen(false)}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>

      <AnimatePresence initial={false}>
        {!revealed && state && (
          <motion.div
            key="connect"
            exit={{ opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.2 }}
            className="absolute inset-0 z-10 flex overflow-y-auto p-4 [@media(max-height:640px)]:p-1"
          >
            <div className="m-auto w-full">
              <ConnectPanel
                server={server}
                session={state}
                onRetry={() => void pane()?.connection.connect()}
                onStop={() => pane()?.connection.stop()}
                onEdit={() => openServerForm({ server })}
                onClose={onClose}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
