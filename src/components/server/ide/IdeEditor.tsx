import { useEffect, useState } from "react";
import type { OnMount } from "@monaco-editor/react";
import { FileCode2, X } from "lucide-react";
import { EmptyState, LoadingState } from "@/components/ui/view-state";
import { isMacOS } from "@/lib/platform";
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
      <EmptyState
        className="min-h-0 flex-1"
        icon={FileCode2}
        title="No file open"
        description={`Choose one in the file tree, or press ${isMacOS() ? "⌘P" : "Ctrl+P"} to go to a file.`}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 gap-1 overflow-x-auto px-2 pb-2">
        {tabs.map((tab) => (
          <div
            key={tab.path}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, path: tab.path });
            }}
            className={cn(
              "group flex h-8 shrink-0 items-center rounded-xl pr-1.5 text-[13px] transition-colors",
              tab.path === activeFile
                ? "bg-blue-soft font-semibold text-blue-ink"
                : "text-ink-2 hover:bg-well hover:text-foreground",
            )}
          >
            <button
              onClick={() => setActiveFile(tab.path)}
              onDoubleClick={() => promoteTab(tab.path)}
              title={tab.path}
              className={cn("flex h-full items-center gap-1.5 rounded-xl pr-1 pl-3 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                tab.isPreview && "italic",
              )}
            >
              {tab.isDirty && (
                <span role="img" className="size-2 rounded-full bg-almond" aria-label="Unsaved changes" />
              )}
              {tab.name}
            </button>
            <button
              aria-label={`Close ${tab.name}`}
              onClick={() => void session.closeFiles([tab.path])}
              className="grid size-5 place-items-center rounded-full opacity-60 transition-opacity hover:bg-track hover:opacity-100 focus-visible:opacity-100"
            >
              <X className="size-3" />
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

      <div className="dark bg-console min-h-0 flex-1 overflow-hidden text-foreground">
        <Editor
          height="100%"
          path={modelUri(session.id, activeTab.path)}
          defaultValue={activeTab.content}
          language={activeTab.language}
          // The session disposes a model when its tab closes.
          keepCurrentModel
          beforeMount={session.attachMonaco}
          onMount={setEditor}
          loading={<LoadingState label="Loading the editor" className="h-full" />}
          options={{
            fontSize: 13,
            minimap: { enabled: true },
            automaticLayout: true,
            wordWrap: "on",
            tabSize: 2,
            scrollBeyondLastLine: false,
            padding: { top: 8, bottom: 40 },
          }}
        />
      </div>
    </div>
  );
}
