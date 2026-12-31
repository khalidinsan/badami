import { useEditorState } from "@blocknote/react";
import { Bold, Code, Heading1, Italic, List, ListChecks, Quote } from "lucide-react";
import { isMacOS } from "@/lib/platform";
import type { NotesEditor } from "./schema";

const BLOCKS = {
  heading: { label: "Heading", icon: Heading1, block: { type: "heading", props: { level: 1 } } },
  bulletListItem: { label: "Bulleted list", icon: List, block: { type: "bulletListItem" } },
  checkListItem: { label: "To-do list", icon: ListChecks, block: { type: "checkListItem" } },
  quote: { label: "Quote", icon: Quote, block: { type: "quote" } },
  codeBlock: { label: "Code", icon: Code, block: { type: "codeBlock" } },
} as const;
type BlockType = keyof typeof BLOCKS;

const STYLES = {
  bold: { label: "Bold", icon: Bold, keys: isMacOS() ? "⌘B" : "Ctrl+B" },
  italic: { label: "Italic", icon: Italic, keys: isMacOS() ? "⌘I" : "Ctrl+I" },
} as const;

/** What a bar beside the text can turn on and off, as props for its buttons */
export function useFormatting(editor: NotesEditor) {
  const { type, bold, italic } = useEditorState({
    editor,
    selector: ({ editor }) => {
      const styles = editor.getActiveStyles();
      return {
        type: editor.getTextCursorPosition().block.type as string,
        bold: !!styles.bold,
        italic: !!styles.italic,
      };
    },
  });

  const toggleBlock = (next: BlockType) => {
    editor.focus();
    const selected = editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
    // Others, such as tables and images, would lose what is in them.
    const text = selected.filter((block) => Array.isArray(block.content));
    editor.transact(() => {
      for (const block of text) {
        editor.updateBlock(block, type === next ? { type: "paragraph" } : BLOCKS[next].block);
      }
    });
  };

  return {
    block: (key: BlockType) => ({
      label: BLOCKS[key].label,
      icon: BLOCKS[key].icon,
      active: type === key,
      onClick: () => toggleBlock(key),
    }),
    style: (key: keyof typeof STYLES) => ({
      ...STYLES[key],
      active: key === "bold" ? bold : italic,
      onClick: () => {
        editor.focus();
        editor.toggleStyles({ [key]: true });
      },
    }),
  };
}
