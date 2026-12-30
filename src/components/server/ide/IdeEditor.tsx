import { useEffect, useState } from "react";
import { Art } from "@/components/ui/art";
import { Keys } from "@/components/ui/keys";
import { LoadingState } from "@/components/ui/view-state";
import Editor from "@/lib/monaco";
import { EditorTextMenu, type CodeEditorInstance } from "../files/EditorTextMenu";
import { FileTabs } from "../files/FileTabs";
import { withMod } from "../files/shortcuts";
import { modelUri, useIdeSession, useIdeStore } from "./ideSession";

interface IdeEditorProps {
  onCursorChange: (line: number, col: number) => void;
  onGoToFile: () => void;
}

export function IdeEditor({ onCursorChange, onGoToFile }: IdeEditorProps) {
  const session = useIdeSession();
  const tabs = useIdeStore((s) => s.tabs);
  const activeFile = useIdeStore((s) => s.activeFile);
  const { setActiveFile, promoteTab } = session.store.getState();
  const [editor, setEditor] = useState<CodeEditorInstance | null>(null);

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
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-10 text-center">
        <Art name="focus" className="size-32 [@media(max-height:560px)]:hidden" />
        <p className="font-display text-xl font-bold">No file open</p>
        <p className="mt-1 text-[13px] text-ink-2">Choose one in the tree, or go to a file.</p>
        <button
          onClick={onGoToFile}
          className="mt-3 flex items-center gap-2 rounded-lg px-2 py-1 text-[13px] font-semibold text-blue-ink outline-none hover:bg-blue-soft focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Keys keys={withMod("P")} />
          Go to a file
        </button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FileTabs
        tabs={tabs.map((t) => ({ id: t.path, name: t.name, path: t.path, dirty: t.isDirty, preview: t.isPreview }))}
        activeId={activeFile}
        onActivate={setActiveFile}
        onKeep={promoteTab}
        onClose={(paths) => void session.closeFiles(paths)}
        onCopyPath={(path) => void session.copyPath(path)}
      />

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
            contextmenu: false,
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
      <EditorTextMenu
        editor={editor}
        canSave={activeTab.isDirty}
        onSave={() => {
          const { activeFile: path } = session.store.getState();
          if (path) void session.saveFile(path);
        }}
      />
    </div>
  );
}
