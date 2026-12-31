import type { TileName } from "@/components/ui/app-tile";
import { isMacOS } from "@/lib/platform";
import { useAppTabStore, type AppTabType } from "@/stores/appTabStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { LOCAL_DEV_ENABLED_SETTING_KEY } from "@/types/localDev";

export interface NavItem {
  to: string;
  label: string;
  /** Icon of the app tab */
  iconName: string;
  tabType: AppTabType;
  /** Glass icon of the module */
  tile: TileName;
}

const LOCAL_DEV: NavItem = { to: "/local-dev", label: "Local Dev", iconName: "HardDrive", tabType: "local-dev", tile: "localdev" };

const GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "Work",
    items: [
      { to: "/home", label: "Home", iconName: "House", tabType: "home", tile: "home" },
      { to: "/shelf", label: "Shelf", iconName: "Package", tabType: "shelf", tile: "shelf" },
      { to: "/planning", label: "Planning", iconName: "CalendarDays", tabType: "planning", tile: "planning" },
      { to: "/tasks", label: "Tasks", iconName: "CheckSquare", tabType: "tasks", tile: "tasks" },
      { to: "/projects", label: "Projects", iconName: "FolderKanban", tabType: "projects", tile: "projects" },
    ],
  },
  {
    label: "Build",
    items: [
      { to: "/servers", label: "Servers", iconName: "Server", tabType: "servers", tile: "servers" },
      { to: "/database", label: "Database", iconName: "Database", tabType: "database", tile: "database" },
      { to: "/api", label: "API", iconName: "Globe", tabType: "api", tile: "api" },
      LOCAL_DEV,
    ],
  },
  {
    label: "Vault and AI",
    items: [
      { to: "/credentials", label: "Credentials", iconName: "KeyRound", tabType: "credentials", tile: "credentials" },
      { to: "/ai", label: "AI Chat", iconName: "Bot", tabType: "ai", tile: "ai" },
    ],
  },
  {
    label: "Badami",
    items: [
      { to: "/stats", label: "Statistics", iconName: "BarChart3", tabType: "stats", tile: "stats" },
      { to: "/settings", label: "Settings", iconName: "Settings", tabType: "settings", tile: "settings" },
      { to: "/about", label: "About", iconName: "Info", tabType: "about", tile: "about" },
    ],
  },
];

/** The local web stack exists only on macOS, and can be turned off. On until the setting is read. */
export const useHasLocalDev = () =>
  useSettingsStore((s) => isMacOS() && (s.settings[LOCAL_DEV_ENABLED_SETTING_KEY] ?? "true") !== "false");

/** All pages in the four groups of the sidebar. The last group is at its foot. */
export function usePageGroups() {
  const hasLocalDev = useHasLocalDev();
  return hasLocalDev
    ? GROUPS
    : GROUPS.map((g) => ({ ...g, items: g.items.filter((item) => item !== LOCAL_DEV) }));
}

export const tileOf = (type: AppTabType): TileName =>
  GROUPS.flatMap((g) => g.items).find((item) => item.tabType === type)?.tile ??
  (type === "project" ? "projects" : "servers");

export function openPage(item: NavItem, inNewTab: boolean) {
  useAppTabStore
    .getState()
    .openTab({ type: item.tabType, title: item.label, icon: item.iconName, route: item.to }, inNewTab);
}
