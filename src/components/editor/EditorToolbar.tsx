import { useEffect, useState, type ComponentType, type FormEvent } from "react";
import { getDefaultSlashMenuItems, ShowSelectionExtension } from "@blocknote/core/extensions";
import { useEditorState } from "@blocknote/react";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import type { editorSchema } from "./schema";

type NotesEditor = typeof editorSchema.BlockNoteEditor;
type Icon = ComponentType<{ className?: string }>;

const BLOCKS = {
  heading: { label: "Heading", icon: Heading1, block: { type: "heading", props: { level: 1 } } },
  bulletListItem: { label: "Bulleted list", icon: List, block: { type: "bulletListItem" } },
  checkListItem: { label: "To-do list", icon: ListChecks, block: { type: "checkListItem" } },
  quote: { label: "Quote", icon: Quote, block: { type: "quote" } },
  codeBlock: { label: "Code", icon: Code, block: { type: "codeBlock" } },
} as const;
type BlockType = keyof typeof BLOCKS;

const itemClass = (active?: boolean) =>
  cn(
    "grid size-9 shrink-0 @max-2xl:size-8 place-items-center rounded-full outline-none transition-[background-color,color,transform] duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[18px]",
    active ? "bg-blue-soft text-blue-ink" : "text-ink-2 hover:bg-track hover:text-foreground",
  );

function ToolButton({
  label,
  icon: Icon,
  active,
  onClick,
}: {
  label: string;
  icon: Icon;
  /** Leave it out for a button that inserts something */
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={itemClass(active)}
    >
      <Icon />
    </button>
  );
}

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
          className="glass pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full p-1.5 [scrollbar-width:none] @max-sm:gap-1"
        >
          <ToolButton
            label={BLOCKS.heading.label}
            icon={BLOCKS.heading.icon}
            active={type === "heading"}
            onClick={() => toggleBlock("heading")}
          />
          <ToolButton label="Bold" icon={Bold} active={bold} onClick={() => toggleStyle("bold")} />
          <ToolButton label="Italic" icon={Italic} active={italic} onClick={() => toggleStyle("italic")} />
          {(["bulletListItem", "checkListItem", "quote", "codeBlock"] as const).map((key) => (
            <ToolButton
              key={key}
              label={BLOCKS[key].label}
              icon={BLOCKS[key].icon}
              active={type === key}
              onClick={() => toggleBlock(key)}
            />
          ))}
          <ToolButton label="Insert table" icon={Table2} onClick={() => insert("table")} />
          <LinkButton editor={editor} />
          <ToolButton label="Insert image" icon={Image} onClick={() => insert("image")} />
          <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />
          <button
            type="button"
            title="Ask AI"
            onClick={() => useAiWidgetStore.getState().setOpen(true)}
            className="flex h-9 shrink-0 items-center gap-2 rounded-full px-3 text-[13px] font-semibold text-ink-2 outline-none transition-[background-color,color,transform] duration-150 hover:bg-track hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] @max-2xl:px-2"
          >
            <Sparkles className="size-[18px]" />
            <span className="@max-2xl:sr-only">Ask AI</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/** "example.com" is a link too, but the app would open it as a path. */
const withScheme = (url: string) => (/^([a-z][a-z\d+.-]*:\/\/|mailto:|tel:)/i.test(url) ? url : `https://${url}`);

function LinkButton({ editor }: { editor: NotesEditor }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");

  // The selection stays visible while the address is typed.
  useEffect(() => {
    if (!open) return;
    const selection = editor.getExtension(ShowSelectionExtension);
    selection?.showSelection(true, "toolbarLink");
    return () => selection?.showSelection(false, "toolbarLink");
  }, [open, editor]);

  const handleOpenChange = (next: boolean) => {
    if (next) setUrl(editor.getSelectedLinkUrl() ?? "");
    setOpen(next);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const address = url.trim();
    if (!address) return;
    // Without selected text, the address itself becomes the text.
    editor.createLink(withScheme(address), editor.getSelectedText() ? undefined : address);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Link" title="Link" className={itemClass(open)}>
          <LinkIcon />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        sideOffset={12}
        className="w-80 p-2"
        // It is inside the toolbar for React, which would keep the field from getting the focus.
        onMouseDown={(e) => e.stopPropagation()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          editor.focus();
        }}
      >
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <Input
            autoFocus
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-label="Link address"
            placeholder="Paste a link"
          />
          <Button type="submit" disabled={!url.trim()}>
            Add link
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
