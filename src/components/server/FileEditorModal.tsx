import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import type { OnMount } from "@monaco-editor/react";
import Editor from "@/lib/monaco";
import { AnimatePresence, motion, useIsPresent } from "framer-motion";
import { AArrowDown, AArrowUp, FileCode2, Maximize2, Minimize2, Minus, Save, WrapText, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CloseButton } from "@/components/ui/dialog";
import { EASE_LEAVE, EASE_OUT } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { LoadingState } from "@/components/ui/view-state";
import { cn } from "@/lib/utils";
import { detectLanguage } from "@/lib/editorLanguage";
import { useCloseInnerTab, useTabActive } from "@/components/layout/TabActive";
import { isDirty, type FileEditor } from "@/hooks/useFileEditor";
import { EditorTextMenu } from "./files/EditorTextMenu";
import { FileTabs } from "./files/FileTabs";
import { languageName } from "./files/format";
import { SaveState } from "./files/SaveState";
import { modelPath, useEditorModels } from "./files/useEditorModels";
import { useWindowButtons } from "./files/useWindowButtons";

interface FileEditorModalProps {
  editor: FileEditor;
  /** Shown beside the title, because several servers can be open */
  serverName: string;
  onCopyPath: (path: string) => void;
  /** Whether it covers the list: false while it's minimized, and once it's closed */
  onShown: (shown: boolean) => void;
}

type EditorInstance = Parameters<OnMount>[0];
type ModalState = "normal" | "minimized" | "fullscreen";

const HIDDEN = { opacity: 0, y: 16, transition: { duration: 0.17, ease: EASE_LEAVE } };
const SHOWN = { opacity: 1, y: 0, transition: { duration: 0.34, ease: EASE_OUT } };

/** The editor over the file list, while files are open. It leaves with the files it had last. */
export function FileEditorModal(props: FileEditorModalProps) {
  return <AnimatePresence>{props.editor.tabs.length > 0 && <EditorWindow key="editor" {...props} />}</AnimatePresence>;
}

const tool = (label: string, Icon: LucideIcon, onClick: () => void, on?: boolean) => (
  <Tip label={label}>
    <Button variant={on ? "secondary" : "ghost"} size="icon-sm" onClick={onClick} aria-label={label} aria-pressed={on}>
      <Icon />
    </Button>
  </Tip>
);

function EditorWindow({ editor, serverName, onCopyPath, onShown }: FileEditorModalProps) {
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
  /** False while it leaves with its last files */
  const present = useIsPresent();
  /** In the page: also while it fades out into the pill */
  const [attached, setAttached] = useState(true);
  if (open && !attached) setAttached(true);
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
    if (!attached) return;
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
  }, [host, attached, fullscreen]);

  // The keys go back to the list at once
  useLayoutEffect(() => {
    if (open && present) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && host.contains(focused)) focused.blur();
  }, [host, open, present]);

  // Before the next key press, which goes to what is on screen
  useLayoutEffect(() => {
    onShown(open && present);
    return () => onShown(false);
  }, [onShown, open, present]);

  const unsaved = tabs.filter(isDirty).length;

  const pill = (
    <motion.div
      initial={HIDDEN}
      animate={SHOWN}
      exit={{ ...HIDDEN, transition: { duration: 0.12, ease: EASE_LEAVE } }}
      // Beside the floating AI button, above the footer of the list
      className="glass absolute right-24 bottom-16 z-30 flex h-11 items-center gap-1 rounded-full pr-1.5 pl-4"
    >
      <FileCode2 className="size-4 text-blue-ink" />
      <span className="mr-2 ml-1 max-w-60 truncate text-[13px] font-medium">
        {tabs.length === 1 ? tabs[0].name : `${tabs.length} files`} open
        {unsaved > 0 && <span className="text-almond-ink">, {tabs.length === 1 ? "not saved" : `${unsaved} not saved`}</span>}
      </span>
      {tool("Restore editor", Maximize2, () => setModalState("normal"))}
      {tool("Close editor", X, closeAll)}
    </motion.div>
  );

  const panel = (
    <motion.section
      initial={HIDDEN}
      animate={open ? SHOWN : HIDDEN}
      exit={HIDDEN}
      onAnimationComplete={() => !open && setAttached(false)}
      inert={!open || !present}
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
        className={cn("flex shrink-0 items-center gap-1 pt-3 pr-3 pb-2 pl-[18px]", fullscreen && windowButtons && "pl-24")}
      >
        <h2 className="pointer-events-none font-display min-w-0 flex-1 truncate text-[17px] font-semibold">
          Files on {serverName}
        </h2>
        {tool("Minimize editor", Minus, () => setModalState("minimized"))}
        {tool(fullscreen ? "Leave full screen" : "Full screen", fullscreen ? Minimize2 : Maximize2, () =>
          setModalState(fullscreen ? "normal" : "fullscreen"),
        )}
        <CloseButton label="Close editor" onClick={closeAll} className="ml-1" />
      </div>

      <FileTabs
        tabs={tabs.map((t) => ({ id: t.id, name: t.name, path: t.path, dirty: isDirty(t) }))}
        activeId={activeId}
        onActivate={editor.activate}
        onClose={(ids) => void editor.close(ids)}
        onCopyPath={onCopyPath}
      />

      {/* The file: where it is, whether it is saved, and how it looks */}
      {activeTab && (
        <div className="flex shrink-0 items-center gap-1 border-y border-border py-1.5 pr-3 pl-[18px]">
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
            title={activeTab.path}
          >
            {activeTab.path}
          </span>
          <span className="px-2 text-xs text-muted-foreground">{languageName(language)}</span>
          {tool("Smaller text", AArrowDown, () => setFontSize((s) => Math.max(10, s - 1)))}
          <span className="w-5 text-center text-xs text-muted-foreground tabular-nums">{fontSize}</span>
          {tool("Larger text", AArrowUp, () => setFontSize((s) => Math.min(24, s + 1)))}
          {tool("Wrap long lines", WrapText, () => setWordWrap((w) => (w === "on" ? "off" : "on")), wordWrap === "on")}
          <span className="mx-2">
            <SaveState key={activeTab.id} saving={activeTab.saving} dirty={isDirty(activeTab)} />
          </span>
          <Button
            size="sm"
            variant={isDirty(activeTab) ? "default" : "ghost"}
            onClick={() => void editor.save(activeTab.id)}
            disabled={activeTab.saving || !isDirty(activeTab)}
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
              contextmenu: false,
              glyphMargin: false,
              lineNumbersMinChars: 3,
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
      <EditorTextMenu
        editor={instance}
        canSave={!!activeTab && isDirty(activeTab)}
        onSave={() => save.current()}
      />
    </motion.section>
  );

  return (
    <>
      <div ref={slotRef} className="contents" />
      {createPortal(panel, host)}
      <AnimatePresence propagate>{!open && pill}</AnimatePresence>
    </>
  );
}
