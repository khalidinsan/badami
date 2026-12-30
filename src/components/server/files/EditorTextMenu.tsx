import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { OnMount } from "@monaco-editor/react";
import { ClipboardPaste, Copy, Save, Scissors, Search, TextCursorInput, TextSelect } from "lucide-react";
import type { MenuDef } from "@/components/ui/menu";
import { toastError } from "@/lib/errors";
import { FileMenu } from "./FileMenu";
import { withMod } from "./shortcuts";

export type CodeEditorInstance = Parameters<OnMount>[0];

/** Badami's menu for a right click in the text. Turn Monaco's own off with `contextmenu: false`. */
export function EditorTextMenu({
  editor,
  canSave,
  onSave,
}: {
  editor: CodeEditorInstance | null;
  canSave: boolean;
  onSave: () => void;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  /** As it was when the menu opened */
  const [hasSelection, setHasSelection] = useState(false);

  useEffect(() => {
    if (!editor) return;
    const listener = editor.onContextMenu(({ event, target }) => {
      event.preventDefault();
      event.stopPropagation();
      const { position } = target;
      // As in every text field: a click beside the selection moves the cursor there
      if (position && !editor.getSelections()?.some((s) => s.containsPosition(position))) {
        editor.setPosition(position);
      }
      setHasSelection(editor.getSelections()?.some((s) => !s.isEmpty()) ?? false);
      setAt({ x: event.browserEvent.clientX, y: event.browserEvent.clientY });
    });
    return () => listener.dispose();
  }, [editor]);

  if (!editor) return null;

  /** After the menu has let go of the focus */
  const inEditor = (run: () => void) => () =>
    requestAnimationFrame(() => {
      editor.focus();
      run();
    });
  const replaceSelections = (text: string) => {
    editor.pushUndoStop();
    editor.executeEdits(
      "badami-menu",
      (editor.getSelections() ?? []).map((range) => ({ range, text, forceMoveMarkers: true })),
    );
    editor.pushUndoStop();
  };
  const copy = () => {
    const model = editor.getModel();
    const text = (editor.getSelections() ?? []).map((s) => model?.getValueInRange(s) ?? "").join("\n");
    return navigator.clipboard.writeText(text);
  };

  const menu = (): MenuDef => ({
    groups: [
      {
        items: [
          {
            label: "Cut",
            icon: Scissors,
            keys: withMod("X"),
            disabled: !hasSelection,
            onSelect: inEditor(
              () => void copy().then(() => replaceSelections(""), (err) => toastError("Couldn't cut the text", err)),
            ),
          },
          {
            label: "Copy",
            icon: Copy,
            keys: withMod("C"),
            disabled: !hasSelection,
            onSelect: inEditor(() => void copy().catch((err) => toastError("Couldn't copy the text", err))),
          },
          {
            label: "Paste",
            icon: ClipboardPaste,
            keys: withMod("V"),
            // Monaco's own paste is refused outside a key press
            onSelect: inEditor(
              () =>
                void invoke<string>("read_clipboard_text").then(
                  (text) => text && replaceSelections(text),
                  (err) => toastError("Couldn't paste", err),
                ),
            ),
          },
          {
            label: "Select all",
            icon: TextSelect,
            keys: withMod("A"),
            onSelect: inEditor(() => editor.trigger("menu", "editor.action.selectAll", null)),
          },
        ],
      },
      {
        items: [
          {
            label: "Find",
            icon: Search,
            keys: withMod("F"),
            onSelect: inEditor(() => editor.trigger("menu", "actions.find", null)),
          },
          {
            label: "Change all like this",
            icon: TextCursorInput,
            keys: withMod("F2"),
            onSelect: inEditor(() => editor.trigger("menu", "editor.action.changeAll", null)),
          },
        ],
      },
      { items: [{ label: "Save", icon: Save, keys: withMod("S"), disabled: !canSave, onSelect: inEditor(onSave) }] },
    ],
  });

  return (
    <FileMenu
      console
      at={at}
      menu={menu}
      onClose={() => setAt(null)}
      onClosed={() => {
        if (document.activeElement === document.body) editor.focus();
      }}
    />
  );
}
