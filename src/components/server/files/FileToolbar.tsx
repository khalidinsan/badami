import {
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Plus,
  Search,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { RefreshIcon } from "@/components/ui/motion";
import { Tip } from "@/components/ui/tooltip";
import { FavoritesButton } from "./FavoritesButton";
import { MenuButton } from "./FileMenu";
import { moreMenu, newMenu, uploadMenu, type FileCommands, type MenuContext } from "./fileMenus";
import { PathBar } from "./PathBar";
import { KEYS } from "./shortcuts";
import type { FileBrowser } from "./useFileBrowser";

interface FileToolbarProps {
  browser: FileBrowser;
  serverId: string;
  /** Home folder on the server, when it is known */
  home: string | null;
  commands: FileCommands;
  context: MenuContext;
  dropTarget: string | null;
  searchOpen: boolean;
  onToggleSearch: () => void;
  showHidden: boolean;
  onToggleHidden: () => void;
  historyOpen: boolean;
  onToggleHistory: () => void;
  onNavigate: (path: string) => void;
  onTravel: (by: -1 | 1) => void;
  onUp: () => void;
  onMenuClosed: () => void;
}

export function FileToolbar({
  browser,
  serverId,
  home,
  commands,
  context,
  dropTarget,
  searchOpen,
  onToggleSearch,
  showHidden,
  onToggleHidden,
  historyOpen,
  onToggleHistory,
  onNavigate,
  onTravel,
  onUp,
  onMenuClosed,
}: FileToolbarProps) {
  const { connected, ssh } = context;
  const loading = browser.refreshing || browser.opening !== null;
  const tool = (label: string, keys: string, Icon: LucideIcon, onClick: () => void, disabled: boolean) => (
    <Tip label={label} keys={keys}>
      <Button variant="ghost" size="icon-sm" onClick={onClick} disabled={disabled} aria-label={label}>
        <Icon />
      </Button>
    </Tip>
  );

  return (
    <div className="flex shrink-0 items-center gap-x-1 px-3 py-2.5">
      <div className="flex items-center">
        {tool("Back", KEYS.back, ChevronLeft, () => onTravel(-1), !connected || !browser.canGoBack)}
        {tool("Forward", KEYS.forward, ChevronRight, () => onTravel(1), !connected || !browser.canGoForward)}
        {tool("Parent folder", KEYS.up, ArrowUp, onUp, !connected || browser.path === "/")}
      </div>

      <PathBar path={browser.path} disabled={!connected} dropTarget={dropTarget} onNavigate={onNavigate} />

      <div className="flex items-center gap-0.5">
        <FavoritesButton serverId={serverId} path={browser.path} disabled={!connected} onOpen={onNavigate} />
        <Tip label={loading ? "Loading" : "Refresh"}>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={commands.refresh}
            disabled={!connected}
            aria-label={loading ? "Loading" : "Refresh"}
          >
            <RefreshIcon busy={loading} />
          </Button>
        </Tip>
        {ssh && (
          <Tip label="Search files" keys={KEYS.find}>
            <Button
              variant={searchOpen ? "secondary" : "ghost"}
              size="icon-sm"
              onClick={onToggleSearch}
              disabled={!connected}
              aria-pressed={searchOpen}
              aria-label="Search files"
            >
              <Search />
            </Button>
          </Tip>
        )}
        <MenuButton
          tip="More"
          menu={() =>
            moreMenu(commands, context, { home, onNavigate, showHidden, onToggleHidden, historyOpen, onToggleHistory })
          }
          onClosed={onMenuClosed}
        >
          <Button variant="ghost" size="icon-sm" aria-label="More">
            <Ellipsis />
          </Button>
        </MenuButton>
        <MenuButton menu={() => newMenu(commands, context)} onClosed={onMenuClosed}>
          <Button variant="outline" size="sm" className="ml-1" disabled={!connected} aria-label="New">
            <Plus />
            <span className="hidden @2xl:inline">New</span>
            <ChevronDown className="size-3!" />
          </Button>
        </MenuButton>
        <MenuButton menu={() => uploadMenu(commands, context)} onClosed={onMenuClosed}>
          <Button variant="secondary" size="sm" className="ml-1" disabled={!connected} aria-label="Upload">
            <Upload />
            <span className="hidden @2xl:inline">Upload</span>
            <ChevronDown className="size-3!" />
          </Button>
        </MenuButton>
      </div>
    </div>
  );
}
