import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import { en } from "@blocknote/core/locales";
import "@blocknote/mantine/style.css";
import "./editor.css";
import { useCallback, useRef, useEffect } from "react";
import { useResolvedTheme } from "@/lib/theme";
import { EditorMenus, NO_DEFAULT_MENUS } from "./EditorMenus";
import { useFileUrls } from "./fileUrls";
import { uploadFile } from "./images";
import { editorSchema, parseEditorContent } from "./schema";

const dictionary = { ...en, placeholders: { ...en.placeholders, default: "Notes, or / for more" } };

interface MiniBlockNoteProps {
  /** A later change is shown too, once the user is not typing */
  initialContent?: string | null;
  /** Called for the user's own edits only */
  onChange?: (content: string) => void;
}

export function MiniBlockNote({ initialContent, onChange }: MiniBlockNoteProps) {
  const theme = useResolvedTheme();
  const resolveFileUrl = useFileUrls();
  const editor = useCreateBlockNote({
    schema: editorSchema,
    dictionary,
    uploadFile,
    resolveFileUrl,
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
      <BlockNoteView editor={editor} onChange={handleChange} theme={theme} {...NO_DEFAULT_MENUS}>
        <EditorMenus kind="mini" />
      </BlockNoteView>
    </div>
  );
}
