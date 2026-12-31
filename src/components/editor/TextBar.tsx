import { useState, type FormEvent } from "react";
import { blockHasType, defaultProps, editorHasBlockWithType, mapTableCell } from "@blocknote/core";
import { TableHandlesExtension } from "@blocknote/core/extensions";
import { useBlockNoteEditor, useEditorState } from "@blocknote/react";
import {
  Bold,
  Captions,
  ChevronDown,
  CircleChevronRight,
  Code,
  Download,
  Ellipsis,
  Eye,
  FolderOpen,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link as LinkIcon,
  List,
  ListChecks,
  ListOrdered,
  Palette,
  Pencil,
  Pilcrow,
  Quote,
  Replace,
  Strikethrough,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Trash2,
  Underline,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { popupSurface, type MenuDef } from "@/components/ui/menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toastError } from "@/lib/errors";
import { openInOS } from "@/lib/osOpen";
import { isMacOS } from "@/lib/platform";
import { parseStoredFileUrl, revealStoredFile } from "@/lib/storedFiles";
import { cn } from "@/lib/utils";
import { BarButton, BarLine, watchSideEdges } from "./BarButton";
import { ColorGrid } from "./ColorGrid";
import { FilePanel } from "./FilePanel";
import { LinkPopover } from "./LinkMenus";
import { useMenuRoom } from "./menuRoom";

interface BlockKind {
  label: string;
  icon: LucideIcon;
  type: string;
  props?: Record<string, string | number | boolean>;
}
const heading = (level: number, icon: LucideIcon, isToggleable = false): BlockKind => ({
  label: `${isToggleable ? "Toggle heading" : "Heading"} ${level}`,
  icon,
  type: "heading",
  props: { level, isToggleable },
});
const COMMON: BlockKind[] = [
  { label: "Text", icon: Pilcrow, type: "paragraph" },
  heading(1, Heading1),
  heading(2, Heading2),
  heading(3, Heading3),
  { label: "Bulleted list", icon: List, type: "bulletListItem" },
  { label: "Numbered list", icon: ListOrdered, type: "numberedListItem" },
  { label: "To-do list", icon: ListChecks, type: "checkListItem" },
  { label: "Quote", icon: Quote, type: "quote" },
];
const RARE: BlockKind[] = [
  heading(4, Heading4),
  heading(5, Heading5),
  heading(6, Heading6),
  heading(1, CircleChevronRight, true),
  heading(2, CircleChevronRight, true),
  heading(3, CircleChevronRight, true),
  { label: "Toggle list", icon: CircleChevronRight, type: "toggleListItem" },
  { label: "Code", icon: Code, type: "codeBlock" },
];

const ALIGNMENTS = [
  { value: "left", label: "Left", icon: TextAlignStart },
  { value: "center", label: "Center", icon: TextAlignCenter },
  { value: "right", label: "Right", icon: TextAlignEnd },
] as const;
type Alignment = (typeof ALIGNMENTS)[number]["value"];
const ALIGNABLE = { textAlignment: defaultProps.textAlignment };

const STYLES = [
  { style: "bold", label: "Bold", icon: Bold, mac: "⌘B", other: "Ctrl+B" },
  { style: "italic", label: "Italic", icon: Italic, mac: "⌘I", other: "Ctrl+I" },
  { style: "underline", label: "Underline", icon: Underline, mac: "⌘U", other: "Ctrl+U" },
  { style: "strike", label: "Strikethrough", icon: Strikethrough, mac: "⇧⌘S", other: "Ctrl+Shift+S" },
] as const;

/** What can be done with the selected text, image, or cells */
export function TextBar() {
  const editor = useBlockNoteEditor<any, any, any>();
  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      const blocks: any[] = editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
      const first = blocks[0];
      const cells =
        blocks.length === 1 && first.type === "table"
          ? editor.getExtension(TableHandlesExtension)?.getCellSelection()?.cells
          : undefined;
      return {
        blocks,
        styles: editor.getActiveStyles() as Record<string, boolean | string>,
        hasText: blocks.some((b) => b.content !== undefined),
        alignment: (blockHasType(first, editor, first.type, ALIGNABLE)
          ? first.props.textAlignment
          : cells
            ? mapTableCell(first.content.rows[cells[0].row].cells[cells[0].col]).props.textAlignment
            : null) as Alignment | null,
        canNest: editor.canNestBlock(),
        canUnnest: editor.canUnnestBlock(),
      };
    },
  });
  if (!editor.isEditable) return null;

  const { blocks, styles, alignment } = state;
  const file =
    blocks.length === 1 && blockHasType(blocks[0], editor, blocks[0].type, { url: "string" }) ? blocks[0] : null;

  const align = (textAlignment: Alignment) => {
    editor.focus();
    for (const block of blocks) {
      const canAlign: boolean = editorHasBlockWithType(editor, block.type, ALIGNABLE);
      if (canAlign) {
        editor.updateBlock(block, { props: { textAlignment } });
        continue;
      }
      const selection = block.type === "table" && editor.getExtension(TableHandlesExtension)?.getCellSelection();
      if (!selection) continue;
      const rows = block.content.rows.map((row: any) => ({
        ...row,
        cells: row.cells.map((cell: any) => mapTableCell(cell)),
      }));
      for (const { row, col } of selection.cells) rows[row].cells[col].props.textAlignment = textAlignment;
      editor.updateBlock(block, { type: "table", content: { ...block.content, type: "tableContent", rows } });
      // Changing the block moves the cursor out of it
      editor.setTextCursorPosition(block);
    }
  };
  const alignMenu = alignment !== null && (
    <BarMenu
      label="Align"
      icon={ALIGNMENTS.find((a) => a.value === alignment)?.icon ?? TextAlignStart}
      menu={() => ({
        groups: [
          {
            items: ALIGNMENTS.map(({ value, ...item }) => ({
              ...item,
              checked: value === alignment,
              onSelect: () => align(value),
            })),
          },
        ],
      })}
    />
  );

  return (
    <div
      role="toolbar"
      aria-label={file ? "Selected file" : "Selected text"}
      // Keeps the text selected
      onMouseDown={(e) => e.preventDefault()}
      // Never wider than the notes, which would cut it off
      style={{ maxWidth: editor.domElement?.clientWidth }}
      className={cn(popupSurface(), "rounded-full p-1")}
    >
      <div
        ref={watchSideEdges}
        className="note-fade-x flex items-center gap-0.5 overflow-x-auto rounded-full [scrollbar-width:none]"
      >
        {file ? (
          <FileTools block={file}>{alignMenu}</FileTools>
        ) : (
          <>
            <KindMenu blocks={blocks} />
            {state.hasText &&
              STYLES.filter(({ style }) => style in editor.schema.styleSchema).map(
                ({ style, label, icon, mac, other }) => (
                  <BarButton
                    key={style}
                    label={label}
                    icon={icon}
                    keys={isMacOS() ? mac : other}
                    active={!!styles[style]}
                    onClick={() => {
                      editor.focus();
                      editor.toggleStyles({ [style]: true });
                    }}
                  />
                ),
              )}
            {state.hasText && (
              <>
                <BarLine />
                <LinkPopover editor={editor}>
                  <BarButton label="Link" icon={LinkIcon} />
                </LinkPopover>
                <BarMenu label="Color" icon={Palette} width="w-auto">
                  <ColorGrid
                    text={colorOf("textColor", styles, editor)}
                    background={colorOf("backgroundColor", styles, editor)}
                  />
                </BarMenu>
              </>
            )}
            {alignMenu}
            {state.hasText && (
              <BarMenu
                label="More"
                icon={Ellipsis}
                menu={() => ({
                  groups: [
                    {
                      items: [
                        {
                          label: "Move in",
                          icon: IndentIncrease,
                          keys: ["⇥"],
                          disabled: !state.canNest,
                          onSelect: () => editor.nestBlock(),
                        },
                        {
                          label: "Move out",
                          icon: IndentDecrease,
                          keys: ["⇧", "⇥"],
                          disabled: !state.canUnnest,
                          onSelect: () => editor.unnestBlock(),
                        },
                      ],
                    },
                  ],
                })}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

const colorOf = (style: "textColor" | "backgroundColor", styles: Record<string, boolean | string>, editor: any) => ({
  value: (styles[style] as string) || "default",
  onChange: (color: string) => {
    if (color === "default") editor.removeStyles({ [style]: color });
    else editor.addStyles({ [style]: color });
  },
});

/** A button of the bar that opens a menu. The selected text stays selected. */
function BarMenu({
  label,
  icon,
  menu,
  width = "w-48",
  children,
}: {
  label: string;
  icon: LucideIcon;
  menu?: () => MenuDef;
  width?: string;
  children?: React.ReactNode;
}) {
  const editor = useBlockNoteEditor<any, any, any>();
  const askRoom = useMenuRoom();
  return (
    <DropdownMenu onOpenChange={askRoom}>
      <DropdownMenuTrigger asChild>
        <BarButton label={label} icon={icon} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={10}
        className={width}
        menu={menu}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          editor.focus();
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What the selected lines are, and what they can become */
function KindMenu({ blocks }: { blocks: any[] }) {
  const editor = useBlockNoteEditor<any, any, any>();
  const askRoom = useMenuRoom();
  const [first] = blocks;
  const isKind = ({ type, props }: BlockKind) =>
    first.type === type && Object.entries(props ?? {}).every(([key, value]) => (first.props[key] ?? false) === value);
  const current = [...COMMON, ...RARE].find(isKind);
  // A table can't become text
  if (!current) return null;

  const items = (kinds: BlockKind[]) =>
    kinds
      .filter(({ type, props }) =>
        editorHasBlockWithType(
          editor,
          type,
          Object.fromEntries(Object.entries(props ?? {}).map(([key, value]) => [key, typeof value])) as Record<
            string,
            "string" | "number" | "boolean"
          >,
        ),
      )
      .map((kind) => ({
        label: kind.label,
        icon: kind.icon,
        checked: kind === current,
        onSelect: () => {
          editor.focus();
          editor.transact(() => {
            for (const block of blocks) editor.updateBlock(block, { type: kind.type, props: kind.props });
          });
        },
      }));

  return (
    <>
      <DropdownMenu onOpenChange={askRoom}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Kind of text: ${current.label}`}
            className="press flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-blue-soft px-3 text-xs font-semibold text-blue-ink outline-none focus-visible:ring-2 focus-visible:ring-ring [&>svg]:size-3.5 [&>svg]:transition-transform [&>svg]:duration-200 [&>svg]:aria-expanded:rotate-180"
          >
            {current.label}
            <ChevronDown />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          sideOffset={10}
          className="w-64"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            editor.focus();
          }}
          menu={() => ({
            groups: [
              { items: items(COMMON) },
              { items: [{ label: "More headings and toggles", icon: Ellipsis, groups: [{ items: items(RARE) }] }] },
            ],
          })}
        />
      </DropdownMenu>
      <BarLine />
    </>
  );
}

/* ---------- Image, video, audio, file ---------- */

function FileTools({ block, children }: { block: any; children: React.ReactNode }) {
  const editor = useBlockNoteEditor<any, any, any>();
  const what = block.type === "audio" ? "sound" : ["image", "video"].includes(block.type) ? block.type : "file";
  const has = (prop: string, kind: "string" | "boolean") => blockHasType(block, editor, block.type, { [prop]: kind });
  const { url } = block.props;
  const stored = parseStoredFileUrl(url);
  const askRoom = useMenuRoom();

  const download = () => {
    if (stored) void revealStoredFile(stored.id).catch((err) => toastError(`Couldn't show the ${what}`, err));
    else if (/^https?:/i.test(url)) void openInOS(url).catch((err) => toastError(`Couldn't open the ${what}`, err));
    else window.open(url);
  };

  return (
    <>
      {children}
      {has("caption", "string") && <TextPopover block={block} prop="caption" label="Caption" icon={Captions} />}
      <Popover onOpenChange={askRoom}>
        <PopoverTrigger asChild>
          <BarButton label={`Replace the ${what}`} icon={Replace} />
        </PopoverTrigger>
        <PopoverContent className="w-80 p-1.5" sideOffset={10} onMouseDown={(e) => e.stopPropagation()}>
          <FilePanel blockId={block.id} />
        </PopoverContent>
      </Popover>
      {has("name", "string") && <TextPopover block={block} prop="name" label="Name" icon={Pencil} />}
      {url && (
        <BarButton
          label={stored ? `Show the ${what} in its folder` : `Download the ${what}`}
          icon={stored ? FolderOpen : Download}
          onClick={download}
        />
      )}
      {has("showPreview", "boolean") && (
        <BarButton
          label="Preview"
          icon={Eye}
          active={!!block.props.showPreview}
          onClick={() => editor.updateBlock(block.id, { props: { showPreview: !block.props.showPreview } })}
        />
      )}
      <BarLine />
      <BarButton
        label={`Delete the ${what}`}
        icon={Trash2}
        danger
        onClick={() => {
          editor.focus();
          editor.removeBlocks([block.id]);
        }}
      />
    </>
  );
}

function TextPopover({
  block,
  prop,
  label,
  icon,
}: {
  block: any;
  prop: "caption" | "name";
  label: string;
  icon: LucideIcon;
}) {
  const editor = useBlockNoteEditor<any, any, any>();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const save = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    editor.updateBlock(block.id, { props: { [prop]: text.trim() } });
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setText(block.props[prop]);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <BarButton label={label} icon={icon} />
      </PopoverTrigger>
      <PopoverContent className="w-72 p-4" sideOffset={10} onMouseDown={(e) => e.stopPropagation()}>
        <form onSubmit={save} className="flex items-end gap-2">
          <Field label={label} className="flex-1">
            {(control) => <Input {...control} autoFocus value={text} onChange={(e) => setText(e.target.value)} />}
          </Field>
          <Button type="submit">Save</Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
