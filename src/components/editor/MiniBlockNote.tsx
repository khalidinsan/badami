import { useCreateBlockNote, SuggestionMenuController, getDefaultReactSlashMenuItems } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import { filterSuggestionItems } from "@blocknote/core";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import { useCallback, useRef, useEffect } from "react";
import { useResolvedTheme } from "@/lib/theme";
import { editorSchema, parseEditorContent } from "./schema";

interface MiniBlockNoteProps {
  /** A later change is shown too, once the user is not typing */
  initialContent?: string | null;
  /** Called for the user's own edits only */
  onChange?: (content: string) => void;
}

export function MiniBlockNote({ initialContent, onChange }: MiniBlockNoteProps) {
  const theme = useResolvedTheme();
  const editor = useCreateBlockNote({
    schema: editorSchema,
    initialContent: parseEditorContent(initialContent) as any,
  });

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const replacingRef = useRef(false);
  // Content from another window that waits until the user leaves the editor
  const waitingRef = useRef<string | null | undefined>(undefined);
  const lastContentRef = useRef(initialContent);

  const applyWaiting = useCallback(() => {
    const content = waitingRef.current;
    if (content === undefined) return;
    waitingRef.current = undefined;
    if (JSON.stringify(editor.document) === content) return;
    replacingRef.current = true;
    try {
      editor.replaceBlocks(
        editor.document,
        (parseEditorContent(content) ?? [{ type: "paragraph" }]) as any,
      );
    } finally {
      replacingRef.current = false;
    }
  }, [editor]);

  useEffect(() => {
    if (initialContent === lastContentRef.current) return;
    lastContentRef.current = initialContent;
    waitingRef.current = initialContent ?? null;
    if (!editor.isFocused()) applyWaiting();
  }, [initialContent, editor, applyWaiting]);

  const handleChange = useCallback(() => {
    if (replacingRef.current) return;
    // The user's own edit is newer
    waitingRef.current = undefined;
    onChangeRef.current?.(JSON.stringify(editor.document));
  }, [editor]);

  return (
    <div className="sticky-mini-editor" onBlur={applyWaiting}>
      <BlockNoteView
        editor={editor}
        onChange={handleChange}
        theme={theme}
        sideMenu={false}
        formattingToolbar={false}
        slashMenu={false}
      >
        <SuggestionMenuController
          triggerCharacter="/"
          getItems={async (query) =>
            filterSuggestionItems(getDefaultReactSlashMenuItems(editor), query)
          }
        />
      </BlockNoteView>
    </div>
  );
}
