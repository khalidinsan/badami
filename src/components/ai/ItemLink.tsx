import type { ReactNode } from "react";
import {
  CheckSquare,
  Database,
  FileText,
  FolderKanban,
  Globe,
  HardDrive,
  KeyRound,
  Server,
  type LucideIcon,
} from "lucide-react";
import { openApproval, openItem } from "@/lib/aiTools/items";
import type { ItemKind, ItemRef } from "@/lib/aiTools/types";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";

const ICONS: Record<ItemKind, LucideIcon> = {
  project: FolderKanban,
  page: FileText,
  task: CheckSquare,
  server: Server,
  credential: KeyRound,
  api_request: Globe,
  db_connection: Database,
  local_site: HardDrive,
};

type ItemTarget = Pick<ItemRef, "kind" | "id">;

export async function showItem(item: ItemTarget) {
  try {
    const approval = await openApproval(item.kind, item.id);
    if (approval) {
      const { title, description, confirmLabel } = approval;
      if (!(await confirmAction({ title, description, confirmLabel }))) return;
    }
    await openItem(item);
  } catch (err) {
    toastError("Couldn't open this item", err);
  }
}

/** A link to an item in Badami, inside the text of an answer. */
export function ItemLink({ item, children }: { item: ItemTarget; children: ReactNode }) {
  const Icon = ICONS[item.kind];
  return (
    <button
      type="button"
      onClick={() => void showItem(item)}
      className="not-prose inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-background px-1.5 py-px align-middle text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/10"
    >
      <Icon className="h-3 w-3 shrink-0 text-primary" aria-hidden />
      <span className="truncate">{children}</span>
    </button>
  );
}
