import { ExternalLink, FolderPlus, Link2, NotebookPen, SquareCheckBig, Trash2 } from "lucide-react";
import { createElement, useRef } from "react";
import type { MenuDef } from "@/components/ui/menu";
import type { ShelfItem } from "@/db/queries/shelf";
import { toastError } from "@/lib/errors";
import { openInOS } from "@/lib/osOpen";
import { ItemLead } from "./FileParts";
import { describeItem } from "./shelfText";

export interface ItemActions {
  makeTask: (item: ShelfItem) => void;
  saveToProject: (item: ShelfItem) => void;
  addNote: (item: ShelfItem) => void;
  remove: (item: ShelfItem) => void;
}

/**
 * One list for the three dots and the right click. What opens a field waits until the menu is gone,
 * or the closing menu would take the focus away again.
 */
export function useItemMenu(actions: ItemActions) {
  const next = useRef<(() => void) | null>(null);
  return {
    menuOf: (item: ShelfItem) => itemMenu(item, actions, (run) => (next.current = run)),
    onCloseAutoFocus: (e: Event) => {
      const run = next.current;
      if (!run) return;
      next.current = null;
      e.preventDefault();
      run();
    },
  };
}

function itemMenu(item: ShelfItem, actions: ItemActions, afterClose: (run: () => void) => void): MenuDef {
  const { url } = item;
  return {
    header: { lead: createElement(ItemLead, { item }), title: item.title, subtitle: describeItem(item) },
    groups: [
      {
        items: [
          { label: "Make a task", icon: SquareCheckBig, keys: "T", onSelect: () => afterClose(() => actions.makeTask(item)) },
          { label: "Save to a project", icon: FolderPlus, keys: "P", onSelect: () => afterClose(() => actions.saveToProject(item)) },
          !item.content && { label: "Add a note", icon: NotebookPen, onSelect: () => afterClose(() => actions.addNote(item)) },
        ],
      },
      {
        items: [
          url !== null && {
            label: "Open link",
            icon: ExternalLink,
            onSelect: () => void openInOS(url).catch((err) => toastError("Couldn't open the link", err)),
          },
          url !== null && {
            label: "Copy link",
            icon: Link2,
            onSelect: () => void navigator.clipboard.writeText(url).catch((err) => toastError("Couldn't copy the link", err)),
          },
        ],
      },
    ],
    danger: [{ label: "Delete", icon: Trash2, keys: "⌫", onSelect: () => actions.remove(item) }],
  };
}
