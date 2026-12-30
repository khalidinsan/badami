import { useEffect, useState, type FormEvent, type ReactElement } from "react";
import { LinkToolbarExtension, ShowSelectionExtension } from "@blocknote/core/extensions";
import { useBlockNoteEditor, useExtension, type LinkToolbarProps } from "@blocknote/react";
import { ExternalLink, Link as LinkIcon, Pencil, Unlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { popupSurface } from "@/components/ui/menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toastError } from "@/lib/errors";
import { openInOS } from "@/lib/osOpen";
import { cn } from "@/lib/utils";
import { BarButton, BarLine } from "./BarButton";
import { FloatingBox } from "./FloatingBox";

/** "example.com" is a link too, but the app would open it as a path. */
export const withScheme = (url: string) =>
  /^([a-z][a-z\d+.-]*:\/\/|mailto:|tel:)/i.test(url) ? url : `https://${url}`;

/** Adds a link to the selected text. The child opens it. */
export function LinkPopover({ editor, children }: { editor: any; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");

  // The selection stays visible while the address is typed.
  useEffect(() => {
    if (!open) return;
    const selection = editor.getExtension(ShowSelectionExtension);
    selection?.showSelection(true, "toolbarLink");
    return () => selection?.showSelection(false, "toolbarLink");
  }, [open, editor]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const address = url.trim();
    if (!address) return;
    // Without selected text, the address itself becomes the text.
    editor.createLink(withScheme(address), editor.getSelectedText() ? undefined : address);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setUrl(editor.getSelectedLinkUrl() ?? "");
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        side="top"
        sideOffset={12}
        className="w-80 rounded-full p-1.5"
        // It is inside the toolbar for React, which would keep the field from getting the focus.
        onMouseDown={(e) => e.stopPropagation()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          editor.focus();
        }}
      >
        <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <LinkIcon aria-hidden className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              aria-label="Link address"
              placeholder="Paste a link"
              className="rounded-full pl-9"
            />
          </div>
          <Button type="submit" disabled={!url.trim()}>
            Add link
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** Beside a link that is pointed at, or that has the cursor in it */
export function LinkBar({ url, text, range, setToolbarOpen, setToolbarPositionFrozen }: LinkToolbarProps) {
  const editor = useBlockNoteEditor<any, any, any>();
  const { editLink, deleteLink, getLinkElementAtPos } = useExtension(LinkToolbarExtension);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ text, url });

  const close = () => {
    setEditing(false);
    setToolbarPositionFrozen?.(false);
    setToolbarOpen?.(false);
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const address = draft.url.trim();
    if (!address) return;
    editLink(withScheme(address), draft.text.trim() || address, range.from);
    close();
  };
  const remove = () => {
    deleteLink(range.from);
    close();
  };

  if (editing) {
    return (
      <FloatingBox
        rect={() => getLinkElementAtPos(range.from)?.getBoundingClientRect()}
        width={288}
        room={240}
        role="dialog"
        aria-label="Edit link"
        // For React it is inside the editor
        onMouseDown={(e) => e.stopPropagation()}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && document.hasFocus() && close()}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          close();
          editor.focus();
        }}
      >
        <form onSubmit={save} className="space-y-3 p-2.5">
          <Field label="Text">
            {(control) => (
              <Input {...control} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
            )}
          </Field>
          <Field label="Address">
            {(control) => (
              <Input
                {...control}
                autoFocus
                value={draft.url}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setDraft({ ...draft, url: e.target.value })}
              />
            )}
          </Field>
          <div className="flex items-center justify-between pt-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="-ml-2 text-danger-ink hover:bg-danger-soft hover:text-danger-ink"
              onClick={remove}
            >
              <Unlink />
              Remove link
            </Button>
            <Button type="submit" size="sm" disabled={!draft.url.trim()}>
              Save
            </Button>
          </div>
        </form>
      </FloatingBox>
    );
  }

  return (
    <div
      role="toolbar"
      aria-label="Link"
      className={cn(popupSurface(), "flex items-center gap-0.5 rounded-full p-1 pl-3")}
    >
      <span className="max-w-52 truncate text-xs text-ink-2">{url.replace(/^https?:\/\//, "")}</span>
      <BarLine />
      <BarButton
        label="Open link"
        icon={ExternalLink}
        onClick={() => void openInOS(withScheme(url)).catch((err) => toastError("Couldn't open the link", err))}
      />
      <BarButton
        label="Edit link"
        icon={Pencil}
        onClick={() => {
          setDraft({ text, url });
          setToolbarPositionFrozen?.(true);
          setEditing(true);
        }}
      />
      <BarButton label="Remove link" icon={Unlink} onClick={remove} />
    </div>
  );
}
