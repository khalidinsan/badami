import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import type { OnMount } from "@monaco-editor/react";
import Editor from "@/lib/monaco";
import { motion } from "framer-motion";
import { AArrowDown, AArrowUp, FileCode2, Maximize2, Minimize2, Minus, Save, WrapText, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/view-state";
import { cn } from "@/lib/utils";
import { detectLanguage } from "@/lib/editorLanguage";
import { useCloseInnerTab, useTabActive } from "@/components/layout/TabActive";
import { isDirty, type FileEditor } from "@/hooks/useFileEditor";
import { SaveState } from "./files/SaveState";
import { modelPath, useEditorModels } from "./files/useEditorModels";
import { useWindowButtons } from "./files/useWindowButtons";

interface FileEditorModalProps {
  editor: FileEditor;
  /** Shown beside the title, because several servers can be open */
  serverName: string;
  /** Whether it covers the list: false while it's minimized, and once it's closed */
  onShown: (shown: boolean) => void;
}

type EditorInstance = Parameters<OnMount>[0];
type ModalState = "normal" | "minimized" | "fullscreen";

const appear = {
  initial: { opacity: 0, y: 16 },
  animate: { opacity: 1, y: 0 },
  transition: { type: "spring", stiffness: 420, damping: 34 },
} as const;

export function FileEditorModal({ editor, serverName, onShown }: FileEditorModalProps) {
  const { tabs, activeId, target, openCount } = editor;

  const [instance, setInstance] = useState<EditorInstance | null>(null);
  const [wordWrap, setWordWrap] = useState<"on" | "off">("off");
  const [fontSize, setFontSize] = useState(13);
  const [modalState, setModalState] = useState<ModalState>("normal");
  const attachModels = useEditorModels(editor);

  const activeTab = tabs.find((t) => t.id === activeId);
  const language = activeTab ? detectLanguage(activeTab.name) : "plaintext";

  // Always the file on screen, for a shortcut that is only set once
  const save = useRef(() => {});
  save.current = () => void (activeId && editor.save(activeId));
  const handleEditorMount: OnMount = (mounted, monaco) => {
    // Not `addCommand`, whose shortcut would work across all open editors.
    mounted.addAction({
      id: "badami-save",
      label: "Save",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => save.current(),
    });
    setInstance(mounted);
  };

  // Opening a file shows the editor, also when it was minimized.
  useEffect(() => setModalState((state) => (state === "minimized" ? "normal" : state)), [openCount]);

  useEffect(() => instance?.focus(), [instance, activeId, openCount]);

  // The editor has changed to the active file by now: its effects run first.
  useEffect(() => {
    if (!instance || !target || target.id !== activeId) return;
    instance.setPosition({ lineNumber: target.line, column: 1 });
    instance.revealLineInCenter(target.line);
    instance.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each target
  }, [instance, target]);

  const closeAll = () => {
    // Show the files the question is about
    if (modalState === "minimized" && tabs.some(isDirty)) setModalState("normal");
    void editor.close(tabs.map((t) => t.id));
  };

  useCloseInnerTab(() => {
    if (modalState === "minimized" || !activeId) return false;
    void editor.close([activeId]);
    return true;
  });

  // Full screen has to leave the session panel, which sits under the sidebar and
  // the toolbar. The editor moves there as one element, and minimized it waits
  // outside the page: rendering it again would lose where the user was.
  const { isActive: pageActive } = useTabActive();
  const windowButtons = useWindowButtons();
  const fullscreen = modalState === "fullscreen" && pageActive;
  const open = modalState !== "minimized";
  const slotRef = useRef<HTMLDivElement>(null);
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "contents";
    return element;
  });
  const instanceRef = useRef(instance);
  instanceRef.current = instance;
  /** Without a size, the editor forgets how far it was scrolled. */
  const lastView = useRef<{ model: unknown; state: ReturnType<EditorInstance["saveViewState"]> } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    (fullscreen ? document.body : slotRef.current)?.appendChild(host);
    const shown = instanceRef.current;
    if (shown && lastView.current && shown.getModel() === lastView.current.model) {
      shown.layout();
      shown.restoreViewState(lastView.current.state);
    }
    shown?.focus();
    return () => {
      const leaving = instanceRef.current;
      lastView.current = leaving && { model: leaving.getModel(), state: leaving.saveViewState() };
      host.remove();
    };
  }, [host, open, fullscreen]);

  // Before the next key press, which goes to what is on screen
  useLayoutEffect(() => {
    onShown(open);
    return () => onShown(false);
  }, [onShown, open]);

  const unsaved = tabs.filter(isDirty).length;

  const pill = (
    <motion.div
      {...appear}
      // Beside the floating AI button, above the footer of the list
      className="glass absolute right-24 bottom-16 z-30 flex h-11 items-center gap-1 rounded-full pr-1.5 pl-4"
    >
      <FileCode2 className="size-4 text-blue-ink" />
      <span className="mr-2 ml-1 max-w-60 truncate text-[13px] font-medium">
        {tabs.length === 1 ? tabs[0].name : `${tabs.length} files`} open
        {unsaved > 0 && <span className="text-almond-ink">, {unsaved} unsaved</span>}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => setModalState("normal")}
        aria-label="Restore editor"
        title="Restore"
      >
        <Maximize2 />
      </Button>
      <Button variant="ghost" size="icon-sm" onClick={closeAll} aria-label="Close editor" title="Close">
        <X />
      </Button>
    </motion.div>
  );

  const panel = (
    <motion.section
      {...appear}
      aria-label={`Editor, ${serverName}`}
      className={cn(
        "flex flex-col overflow-hidden bg-card",
        // Normally it takes the place of the file list. Dialogs stay above it.
        fullscreen ? "fixed inset-0 z-[49]" : "absolute inset-0 z-50 rounded-2xl",
      )}
    >
      {/* Title and window buttons */}
      <div
        data-tauri-drag-region={fullscreen || undefined}
        className={cn("flex shrink-0 items-center gap-1 pt-3 pr-3 pb-2 pl-5", fullscreen && windowButtons && "pl-24")}
      >
        <h2 className="pointer-events-none font-display min-w-0 flex-1 truncate text-[17px] font-semibold">
          Files on {serverName}
        </h2>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setModalState("minimized")}
          aria-label="Minimize editor"
          title="Minimize"
        >
          <Minus />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setModalState(fullscreen ? "normal" : "fullscreen")}
          aria-label={fullscreen ? "Leave full screen" : "Full screen"}
          title={fullscreen ? "Leave full screen" : "Full screen"}
        >
          {fullscreen ? <Minimize2 /> : <Maximize2 />}
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={closeAll} aria-label="Close editor" title="Close">
          <X />
        </Button>
      </div>

      {/* Open files */}
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto px-3 pb-2">
        {tabs.map((tab) => {
          const isActive = tab.id === activeId;
          return (
            <div
              key={tab.id}
              className={cn(
                "group flex h-8 shrink-0 items-center rounded-xl pr-1.5 text-[13px] transition-colors",
                isActive ? "bg-blue-soft text-blue-ink" : "text-ink-2 hover:bg-well hover:text-foreground",
              )}
            >
              <button
                className="flex h-full items-center gap-1.5 rounded-xl pr-1 pl-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-pressed={isActive}
                onClick={() => editor.activate(tab.id)}
                title={tab.path}
              >
                {isDirty(tab) && (
                  <span
                    role="img"
                    className="size-2 shrink-0 rounded-full bg-almond"
                    aria-label="Unsaved changes"
                  />
                )}
                <span className={cn("max-w-[180px] truncate", isActive && "font-semibold")}>{tab.name}</span>
              </button>
              <button
                className="grid size-5 shrink-0 place-items-center rounded-full opacity-60 transition-opacity hover:bg-track hover:opacity-100 focus-visible:opacity-100"
                aria-label={`Close ${tab.name}`}
                onClick={() => void editor.close([tab.id])}
              >
                <X className="size-3" />
              </button>
            </div>
          );
        })}
      </div>

      {/* The file: where it is, whether it is saved, and how it looks */}
      {activeTab && (
        <div className="flex shrink-0 items-center gap-1 border-y border-border py-1.5 pr-3 pl-5">
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
            title={activeTab.path}
          >
            {activeTab.path}
          </span>
          <span className="px-2 text-xs text-muted-foreground">{language}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setFontSize((s) => Math.max(10, s - 1))}
            aria-label="Smaller text"
            title="Smaller text"
          >
            <AArrowDown />
          </Button>
          <span className="w-5 text-center text-xs text-muted-foreground tabular-nums">{fontSize}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setFontSize((s) => Math.min(24, s + 1))}
            aria-label="Larger text"
            title="Larger text"
          >
            <AArrowUp />
          </Button>
          <Button
            variant={wordWrap === "on" ? "secondary" : "ghost"}
            size="icon-sm"
            onClick={() => setWordWrap((w) => (w === "on" ? "off" : "on"))}
            aria-label="Toggle word wrap"
            aria-pressed={wordWrap === "on"}
            title="Toggle word wrap"
          >
            <WrapText />
          </Button>
          <span className="mx-2">
            <SaveState key={activeTab.id} saving={activeTab.saving} dirty={isDirty(activeTab)} />
          </span>
          <Button
            size="sm"
            onClick={() => void editor.save(activeTab.id)}
            disabled={activeTab.saving || !isDirty(activeTab)}
            title={isDirty(activeTab) ? "Save (⌘S)" : "Nothing to save"}
          >
            <Save />
            Save
          </Button>
        </div>
      )}

      <div className="dark bg-console min-h-0 flex-1 overflow-hidden text-foreground">
        {activeTab ? (
          <Editor
            path={modelPath(activeTab)}
            defaultValue={activeTab.content}
            language={language}
            // Its undo history stays until the file is closed.
            keepCurrentModel
            beforeMount={attachModels}
            onMount={handleEditorMount}
            loading={<LoadingState label="Loading the editor" className="h-full" />}
            options={{
              fontSize,
              fontFamily: '"JetBrains Mono", "Fira Code", "Menlo", "Courier New", monospace',
              minimap: { enabled: false },
              wordWrap,
              scrollBeyondLastLine: false,
              automaticLayout: true,
              tabSize: 2,
              lineNumbers: "on",
              renderLineHighlight: "line",
              cursorBlinking: "smooth",
              smoothScrolling: true,
              padding: { top: 8, bottom: 96 },
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            <p className="text-sm">No file open</p>
          </div>
        )}
      </div>
    </motion.section>
  );

  return (
    <>
      <div ref={slotRef} className="contents" />
      {createPortal(panel, host)}
      {!open && pill}
    </>
  );
}
