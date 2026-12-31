import { Heading, Image, Link as LinkIcon, Sparkles } from "lucide-react";
import { BarButton, BarLine, watchSideEdges } from "@/components/editor/BarButton";
import { LinkPopover } from "@/components/editor/LinkMenus";
import type { NotesEditor } from "@/components/editor/schema";
import { useFormatting } from "@/components/editor/useFormatting";
import { cn } from "@/lib/utils";

/** The formatting that is always there, under the note */
export function NoteBar({
  editor,
  onPickFile,
  onTidy,
  disabled,
  className,
}: {
  editor: NotesEditor;
  onPickFile: () => void;
  /** Leave it out when there is nothing to tidy up, or no model to do it */
  onTidy?: () => void;
  /** While the text can't be changed */
  disabled: boolean;
  className?: string;
}) {
  const { block, style } = useFormatting(editor);
  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      // Keeps the text selected
      onMouseDown={(e) => e.preventDefault()}
      className={cn("flex h-[46px] shrink-0 items-center gap-2 border-t border-border px-3", className)}
    >
      <div
        ref={watchSideEdges}
        inert={disabled}
        className={cn(
          "note-fade-x flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto transition-opacity [scrollbar-width:none] [&_svg]:size-4!",
          disabled && "opacity-40",
        )}
      >
        <BarButton {...block("heading")} icon={Heading} />
        <BarButton {...style("bold")} />
        <BarButton {...style("italic")} />
        <BarLine />
        <BarButton {...block("bulletListItem")} />
        <BarButton {...block("checkListItem")} />
        <BarLine />
        <LinkPopover editor={editor}>
          <BarButton label="Link" icon={LinkIcon} />
        </LinkPopover>
        <BarButton label="Add a picture or file" icon={Image} onClick={onPickFile} />
      </div>
      {onTidy && (
        <button
          type="button"
          onClick={onTidy}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-almond-soft px-3 text-xs font-semibold text-almond-ink outline-none press hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring dark:hover:brightness-125"
        >
          <Sparkles className="size-3.5" />
          Tidy up
        </button>
      )}
    </div>
  );
}
