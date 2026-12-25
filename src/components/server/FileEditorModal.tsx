import { useState, useRef, useEffect } from "react";
import type { OnMount } from "@monaco-editor/react";
import type { editor as monacoEditor } from "monaco-editor";
import Editor from "@/lib/monaco";
import {
  Save,
  X,
  WrapText,
  ZoomIn,
  ZoomOut,
  Loader2,
  Minimize2,
  Maximize2,
  Minus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { detectLanguage } from "@/lib/editorLanguage";
import { useResolvedTheme } from "@/lib/theme";
import { useCloseInnerTab } from "@/components/layout/TabActive";
import { isDirty, type FileEditor } from "@/hooks/useFileEditor";

interface FileEditorModalProps {
  editor: FileEditor;
  /** Shown beside the title, because several servers can be open */
  serverName: string;
}

type ModalState = "normal" | "minimized" | "fullscreen";

export function FileEditorModal({ editor, serverName }: FileEditorModalProps) {
  const { tabs, activePath } = editor;
  const isDarkTheme = useResolvedTheme() === "dark";

  const monacoRef = useRef<monacoEditor.IStandaloneCodeEditor | null>(null);
  const [wordWrap, setWordWrap] = useState<"on" | "off">("off");
  const [fontSize, setFontSize] = useState(13);
  const [modalState, setModalState] = useState<ModalState>("normal");

  const activeTab = tabs.find((t) => t.path === activePath);
  const language = activeTab ? detectLanguage(activeTab.name) : "plaintext";

  // Monaco leaves out a byte order mark, which the file has to keep.
  const bom = activeTab?.content.startsWith("\uFEFF") ? "\uFEFF" : "";

  const handleEditorMount: OnMount = (instance, monaco) => {
    monacoRef.current = instance;
    // Not `addCommand`, whose shortcut would work across all open editors.
    instance.addAction({
      id: "badami-save",
      label: "Save",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      // The editor is created anew for each file, so this path stays right.
      run: () => void (activePath && editor.save(activePath)),
    });
  };

  useEffect(() => {
    monacoRef.current?.updateOptions({ wordWrap });
  }, [wordWrap]);

  useEffect(() => {
    monacoRef.current?.updateOptions({ fontSize });
  }, [fontSize]);

  const closeAll = () => {
    // Show the files the question is about
    if (modalState === "minimized" && tabs.some(isDirty)) setModalState("normal");
    void editor.close(tabs.map((t) => t.path));
  };

  useCloseInnerTab(() => {
    if (modalState === "minimized" || !activePath) return false;
    void editor.close([activePath]);
    return true;
  });

  if (modalState === "minimized") {
    return (
      <div className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 shadow-lg">
        <span className="text-xs font-medium text-muted-foreground">
          Editor ({tabs.length} file{tabs.length > 1 ? "s" : ""})
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          onClick={() => setModalState("normal")}
          aria-label="Restore editor"
          title="Restore"
        >
          <Maximize2 className="h-3 w-3" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          onClick={closeAll}
            aria-label="Close editor"
        >
          <X className="h-3 w-3" />
        </Button>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "fixed z-50 flex flex-col overflow-hidden rounded-lg border border-border bg-background shadow-2xl",
        modalState === "fullscreen"
          ? "inset-0 rounded-none"
          : "bottom-6 left-16 right-6 top-12",
      )}
    >
      {/* Title bar */}
      <div className="flex h-9 items-center justify-between border-b border-border/40 bg-card/80 px-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="truncate text-xs font-medium text-muted-foreground">
            Editor — {serverName}
          </span>
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={() => setModalState("minimized")}
            aria-label="Minimize editor"
            title="Minimize"
          >
            <Minus className="h-3 w-3" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={() => setModalState(modalState === "fullscreen" ? "normal" : "fullscreen")}
            aria-label={modalState === "fullscreen" ? "Leave full screen" : "Full screen"}
            title={modalState === "fullscreen" ? "Leave full screen" : "Full screen"}
          >
            {modalState === "fullscreen" ? (
              <Minimize2 className="h-3 w-3" />
            ) : (
              <Maximize2 className="h-3 w-3" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={closeAll}
            aria-label="Close editor"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Tab bar */}
      <div className="flex h-8 items-center gap-0 overflow-x-auto border-b border-border/40 bg-card/50 px-1">
        {tabs.map((tab) => {
          const isActive = tab.path === activePath;
          return (
            <div
              key={tab.path}
              className={cn(
                "group relative flex h-8 shrink-0 cursor-pointer items-center gap-1.5 border-r border-border/20 px-3 text-xs transition-colors",
                isActive
                  ? "bg-background text-foreground after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2px] after:bg-[#007AFF]"
                  : "text-muted-foreground hover:bg-white/5 hover:text-foreground/70",
              )}
              onClick={() => editor.activate(tab.path)}
              title={tab.path}
            >
              <span className="max-w-[140px] truncate">
                {tab.name}
                {isDirty(tab) && (
                  <span className="ml-1 text-yellow-500" aria-label="Unsaved changes">
                    ●
                  </span>
                )}
              </span>
              <button
                className="ml-0.5 shrink-0 rounded p-0.5 opacity-0 hover:bg-white/10 focus-visible:opacity-100 group-hover:opacity-60"
                aria-label={`Close ${tab.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void editor.close([tab.path]);
                }}
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Toolbar */}
      {activeTab && (
        <div className="flex items-center justify-between border-b border-border/20 bg-card/30 px-3 py-1">
          <span className="text-[11px] text-muted-foreground/60 font-mono truncate">
            {activeTab.path}
          </span>
          <div className="flex items-center gap-1">
            <span className="text-[10px] text-muted-foreground/50 uppercase mr-2">
              {language}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-5 w-5"
              onClick={() => setFontSize((s) => Math.max(10, s - 1))}
              aria-label="Smaller text"
            >
              <ZoomOut className="h-3 w-3" />
            </Button>
            <span className="w-5 text-center text-[10px] text-muted-foreground">{fontSize}</span>
            <Button
              variant="ghost"
              size="icon"
              className="h-5 w-5"
              onClick={() => setFontSize((s) => Math.min(24, s + 1))}
              aria-label="Larger text"
            >
              <ZoomIn className="h-3 w-3" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className={cn("h-5 w-5", wordWrap === "on" && "text-primary")}
              onClick={() => setWordWrap((w) => (w === "on" ? "off" : "on"))}
              aria-label="Toggle word wrap"
              aria-pressed={wordWrap === "on"}
              title="Toggle word wrap"
            >
              <WrapText className="h-3 w-3" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-2 text-xs"
              onClick={() => void editor.save(activeTab.path)}
              disabled={activeTab.saving || !isDirty(activeTab)}
            >
              {activeTab.saving ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Save className="h-3 w-3" />
              )}
              {activeTab.saving ? "Saving..." : isDirty(activeTab) ? "Save" : "Saved"}
            </Button>
          </div>
        </div>
      )}

      {/* Editor */}
      <div className="flex-1 overflow-hidden">
        {activeTab ? (
          <Editor
            key={activeTab.path}
            value={activeTab.content.slice(bom.length)}
            language={language}
            theme={isDarkTheme ? "vs-dark" : "light"}
            onChange={(value) => editor.change(activeTab.path, bom + (value ?? ""))}
            onMount={handleEditorMount}
            loading={
              <div className="flex h-full items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            }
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
              padding: { top: 8, bottom: 8 },
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            <p className="text-sm">No file open</p>
          </div>
        )}
      </div>
    </div>
  );
}
