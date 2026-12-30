import {
  CalendarDays,
  CheckSquare,
  Database,
  FileText,
  FolderKanban,
  Globe,
  HardDrive,
  KeyRound,
  Server,
  Settings,
  Table2,
  type LucideIcon,
} from "lucide-react";
import { getCurrentView, useCurrentViewLabel, type ShownItem } from "@/lib/currentView";
import { formatDate } from "@/lib/dateUtils";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";

type Kind = ShownItem["kind"];

const KINDS: Record<Kind, { icon: LucideIcon; noun: string }> = {
  settings_section: { icon: Settings, noun: "which settings" },
  local_dev_tab: { icon: HardDrive, noun: "which part of Local Dev" },
  day: { icon: CalendarDays, noun: "which day" },
  task_list: { icon: CheckSquare, noun: "which task list" },
  project: { icon: FolderKanban, noun: "which project" },
  page: { icon: FileText, noun: "which page" },
  server: { icon: Server, noun: "which server" },
  remote_file: { icon: FileText, noun: "which file" },
  db_connection: { icon: Database, noun: "which database" },
  table: { icon: Table2, noun: "which table" },
  sql_query: { icon: Database, noun: "which query" },
  api_request: { icon: Globe, noun: "which request" },
  credential: { icon: KeyRound, noun: "which credential" },
  selected_tasks: { icon: CheckSquare, noun: "which tasks" },
  task: { icon: CheckSquare, noun: "which task" },
};

export interface OpenView {
  shared: boolean;
  /** The innermost kind that is open, or the type of the page */
  kind: string;
  icon: LucideIcon;
  /** Such as "invoices" */
  name: string;
  /** Such as "invoices in klinik_db" */
  place: string;
  /** What the assistant is told, such as "which table" */
  noun: string;
}

function nameOf({ kind, title }: ShownItem) {
  switch (kind) {
    case "day":
      return formatDate(title);
    case "local_dev_tab":
      return "Local Dev";
    case "settings_section":
      return `${title} settings`;
    case "selected_tasks":
      return title === "1" ? "1 selected task" : `${title} selected tasks`;
    case "remote_file":
      return title.slice(title.lastIndexOf("/") + 1);
    default:
      return title;
  }
}

/** The item that the last one is in, when that helps to tell them apart */
const PARENT: Partial<Record<Kind, Kind>> = {
  table: "db_connection",
  sql_query: "db_connection",
  page: "project",
  remote_file: "server",
};

/** What the user has open next to the chat. Null on the AI page. */
export function useOpenView(): OpenView | null {
  // Also renders this again whenever something else is open.
  const label = useCurrentViewLabel();
  const shared = useAiWidgetStore((s) => s.shareView);
  const view = label === null ? null : getCurrentView();
  if (!view || label === null) return null;
  const item = view.items[view.items.length - 1] as ShownItem | undefined;
  if (!item) {
    return { shared, kind: view.page, icon: FileText, name: label, place: label, noun: "which page" };
  }
  const name = nameOf(item);
  const parent = view.items.find((i) => i.kind === PARENT[item.kind]);
  return {
    shared,
    kind: item.kind,
    ...KINDS[item.kind],
    name,
    place: parent ? `${name} in ${nameOf(parent)}` : name,
  };
}
