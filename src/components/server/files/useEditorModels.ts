import { useCallback, useEffect, useRef } from "react";
import type { IDisposable } from "monaco-editor";
import type { EditorTab, FileEditor } from "@/hooks/useFileEditor";

type Monaco = typeof import("monaco-editor");

const SCHEME = "badami-files";

/** Monaco's address of an open file. The same path on two servers is two files. */
export const modelPath = (tab: EditorTab) => `${SCHEME}:/${tab.id}`;

/**
 * Every open file has its own Monaco model, which keeps its undo history while
 * another file is shown. A model lives until its file is closed.
 */
export function useEditorModels({ tabs, change }: Pick<FileEditor, "tabs" | "change">) {
  const monaco = useRef<Monaco | null>(null);
  const listener = useRef<IDisposable | null>(null);
  const latest = useRef({ tabs, change });
  latest.current = { tabs, change };
  /** Which version from the server a model has */
  const loaded = useRef(new Map<string, number>());
  /** The server's version is put in a model, so it's no edit of the user. */
  const loading = useRef(false);

  const idOf = (uri: { scheme: string; path: string }) =>
    uri.scheme === SCHEME ? uri.path.replace(/^\//, "") : null;

  /** Call before the first model is made. */
  const attach = useCallback((instance: Monaco) => {
    if (listener.current) return;
    monaco.current = instance;
    listener.current = instance.editor.onDidCreateModel((model) => {
      const id = idOf(model.uri);
      const tab = latest.current.tabs.find((t) => t.id === id);
      if (!id || !tab) return;
      loaded.current.set(id, tab.loaded);
      model.onDidChangeContent(() => {
        if (loading.current) return;
        // Keeps the line endings and byte order mark of the file
        latest.current.change(id, model.getValue(instance.editor.EndOfLinePreference.TextDefined, true));
      });
    });
  }, []);

  useEffect(() => {
    if (!monaco.current) return;
    for (const [id, version] of [...loaded.current]) {
      const model = monaco.current.editor.getModel(monaco.current.Uri.parse(`${SCHEME}:/${id}`));
      const tab = tabs.find((t) => t.id === id);
      if (!tab) {
        loaded.current.delete(id);
        model?.dispose();
      } else if (model && tab.loaded !== version) {
        loaded.current.set(id, tab.loaded);
        loading.current = true;
        // One step that undo can take back. The model keeps a byte order mark on its own.
        model.pushStackElement();
        const text = tab.content.replace(/^\uFEFF/, "");
        model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
        model.pushStackElement();
        loading.current = false;
      }
    }
  }, [tabs]);

  useEffect(
    () => () => {
      listener.current?.dispose();
      listener.current = null;
      for (const id of loaded.current.keys()) {
        monaco.current?.editor.getModel(monaco.current.Uri.parse(`${SCHEME}:/${id}`))?.dispose();
      }
      loaded.current.clear();
    },
    [],
  );

  return attach;
}
