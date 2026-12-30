import { FormattingToolbarExtension, getDefaultSlashMenuItems } from "@blocknote/core/extensions";
import { useEditorState, useExtensionState } from "@blocknote/react";
import {
  Bold,
  Code,
  Heading1,
  Image,
  Italic,
  Link as LinkIcon,
  List,
  ListChecks,
  Quote,
  Sparkles,
  Table2,
} from "lucide-react";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import { BarButton, BarLine, watchSideEdges } from "./BarButton";
import { LinkPopover } from "./LinkMenus";
import type { editorSchema } from "./schema";

type NotesEditor = typeof editorSchema.BlockNoteEditor;

const BLOCKS = {
  heading: { label: "Heading", icon: Heading1, block: { type: "heading", props: { level: 1 } } },
  bulletListItem: { label: "Bulleted list", icon: List, block: { type: "bulletListItem" } },
  checkListItem: { label: "To-do list", icon: ListChecks, block: { type: "checkListItem" } },
  quote: { label: "Quote", icon: Quote, block: { type: "quote" } },
  codeBlock: { label: "Code", icon: Code, block: { type: "codeBlock" } },
} as const;
type BlockType = keyof typeof BLOCKS;

/** The most used formatting, always in reach. Everything else is in the "/" menu. */
export function EditorToolbar({ editor }: { editor: NotesEditor }) {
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

  // One bar at a time: the one at the selected text has all of this too
  const isSelecting = useExtensionState(FormattingToolbarExtension, { editor });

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

  const toggleStyle = (style: "bold" | "italic") => {
    editor.focus();
    editor.toggleStyles({ [style]: true });
  };

  /** The same as picking it in the "/" menu */
  const insert = (key: "table" | "image") => {
    editor.focus();
    const { block } = editor.getTextCursorPosition();
    if (!Array.isArray(block.content)) {
      const [below] = editor.insertBlocks([{ type: "paragraph" }], block, "after");
      editor.setTextCursorPosition(below);
    }
    getDefaultSlashMenuItems(editor)
      .find((item) => item.key === key)
      ?.onItemClick();
  };

  return (
    // Sits at the end of the text, but never leaves the visible part of the page.
    <div className="@container pointer-events-none sticky bottom-5 z-30 mt-auto pt-10">
      {/* A narrow page leaves the corner to the button of the chat */}
      <div className="flex justify-center pr-16 pl-3 @2xl:px-4">
        <div
          role="toolbar"
          aria-label="Formatting"
          // Keeps the text selected
          onMouseDown={(e) => e.preventDefault()}
          inert={isSelecting}
          className={cn(
            "glass pointer-events-auto flex max-w-full items-center rounded-full p-1.5 transition-[opacity,translate] duration-200 ease-out-quint",
            isSelecting && "translate-y-2 opacity-0",
          )}
        >
          <div
            ref={watchSideEdges}
            className="note-fade-x flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
          >
            <BarButton
              label={BLOCKS.heading.label}
              icon={BLOCKS.heading.icon}
              active={type === "heading"}
              onClick={() => toggleBlock("heading")}
            />
            <BarButton
              label="Bold"
              keys={isMacOS() ? "⌘B" : "Ctrl+B"}
              icon={Bold}
              active={bold}
              onClick={() => toggleStyle("bold")}
            />
            <BarButton
              label="Italic"
              keys={isMacOS() ? "⌘I" : "Ctrl+I"}
              icon={Italic}
              active={italic}
              onClick={() => toggleStyle("italic")}
            />
            {(["bulletListItem", "checkListItem", "quote", "codeBlock"] as const).map((key) => (
              <BarButton
                key={key}
                label={BLOCKS[key].label}
                icon={BLOCKS[key].icon}
                active={type === key}
                onClick={() => toggleBlock(key)}
              />
            ))}
            <BarButton label="Insert table" icon={Table2} onClick={() => insert("table")} />
            <LinkPopover editor={editor}>
              <BarButton label="Link" icon={LinkIcon} />
            </LinkPopover>
            <BarButton label="Insert image" icon={Image} onClick={() => insert("image")} />
          </div>
          <BarLine />
          <button
            type="button"
            onClick={() => useAiWidgetStore.getState().setOpen(true)}
            className="flex h-8 shrink-0 items-center gap-2 rounded-full px-3 text-[13px] font-semibold text-blue-ink bg-blue-soft outline-none press hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Sparkles className="size-[18px]" />
            Ask AI
          </button>
        </div>
      </div>
    </div>
  );
}
