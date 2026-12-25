import { useEffect, useState } from "react";
import type { OnMount } from "@monaco-editor/react";
import { X } from "lucide-react";
import Editor from "@/lib/monaco";
import { cn } from "@/lib/utils";
import { IdeMenu } from "./IdeMenu";
import { modelUri, useIdeSession, useIdeStore } from "./ideSession";

interface IdeEditorProps {
  onCursorChange: (line: number, col: number) => void;
}

export function IdeEditor({ onCursorChange }: IdeEditorProps) {
  const session = useIdeSession();
  const tabs = useIdeStore((s) => s.tabs);
  const activeFile = useIdeStore((s) => s.activeFile);
  const { setActiveFile, promoteTab } = session.store.getState();
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const [editor, setEditor] = useState<Parameters<OnMount>[0] | null>(null);

  const activeTab = tabs.find((t) => t.path === activeFile);

  // Saving is a shortcut of the whole IDE, not of the editor: Monaco sends
  // editor commands to the newest editor, which can belong to another session.
  useEffect(() => {
    if (!editor) return;
    const listener = editor.onDidChangeCursorPosition((e) =>
      onCursorChange(e.position.lineNumber, e.position.column),
    );
    return () => listener.dispose();
  }, [editor, onCursorChange]);

  if (!activeTab) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[#1e1e1e] text-sm text-zinc-500">
        No files open
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 overflow-x-auto border-b border-[#1e1e1e] bg-[#252526]">
        {tabs.map((tab) => (
          <div
            key={tab.path}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, path: tab.path });
            }}
            className={cn(
              "group flex shrink-0 items-center border-r border-[#1e1e1e] pr-1.5 text-xs",
              tab.path === activeFile
                ? "bg-[#1e1e1e] text-white"
                : "text-zinc-400 hover:bg-[#2d2d2d]",
            )}
          >
            <button
              onClick={() => setActiveFile(tab.path)}
              onDoubleClick={() => promoteTab(tab.path)}
              title={tab.path}
              className={cn("flex items-center gap-1.5 py-1.5 pl-3 pr-1", tab.isPreview && "italic")}
            >
              {tab.isDirty && (
                <span className="h-2 w-2 rounded-full bg-white" aria-label="Unsaved changes" />
              )}
              {tab.name}
            </button>
            <button
              aria-label={`Close ${tab.name}`}
              onClick={() => void session.closeFiles([tab.path])}
              className="rounded p-0.5 opacity-60 hover:bg-white/10 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      {menu && (
        <IdeMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "Close", onSelect: () => void session.closeFiles([menu.path]) },
            {
              label: "Close others",
              onSelect: () =>
                void session.closeFiles(tabs.map((t) => t.path).filter((p) => p !== menu.path)),
            },
            {
              label: "Close all",
              onSelect: () => void session.closeFiles(tabs.map((t) => t.path)),
            },
            "separator",
            { label: "Copy path", onSelect: () => void session.copyPath(menu.path) },
          ]}
        />
      )}

      <div className="flex h-6 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap bg-[#1e1e1e] px-3 text-[11px] text-[#888]">
        {activeTab.path.split("/").map((segment, i, all) => (
          <span key={i} className="flex items-center gap-1">
            {i > 0 && <span>/</span>}
            <span className={i === all.length - 1 ? "text-[#ccc]" : ""}>{segment}</span>
          </span>
        ))}
      </div>

      <Editor
        height="100%"
        path={modelUri(session.id, activeTab.path)}
        defaultValue={activeTab.content}
        language={activeTab.language}
        theme="vs-dark"
        // The session disposes a model when its tab closes.
        keepCurrentModel
        beforeMount={session.attachMonaco}
        onMount={setEditor}
        options={{
          fontSize: 13,
          minimap: { enabled: true },
          automaticLayout: true,
          wordWrap: "on",
          tabSize: 2,
          scrollBeyondLastLine: false,
        }}
      />
    </div>
  );
}
