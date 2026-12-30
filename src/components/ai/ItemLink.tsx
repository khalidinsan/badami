import type { ReactNode } from "react";
import {
  CheckSquare,
  Database,
  FileText,
  FolderKanban,
  Globe,
  HardDrive,
  KeyRound,
  PlugZap,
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
      if (!(await confirmAction({ title, description, confirmLabel, icon: PlugZap }))) return;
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
      className="not-prose inline-flex max-w-full items-center gap-1 rounded-md bg-primary/10 px-1.5 py-px align-middle text-xs font-medium text-blue-ink outline-none transition-colors hover:bg-primary/20 focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{children}</span>
    </button>
  );
}
