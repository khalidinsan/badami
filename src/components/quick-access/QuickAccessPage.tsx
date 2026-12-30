import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Command } from "cmdk";
import {
  AppWindow,
  Asterisk,
  Check,
  CircleAlert,
  Copy,
  ExternalLink,
  KeyRound,
  Keyboard,
  Search,
  Star,
  Timer,
  TriangleAlert,
  User,
  type LucideIcon,
} from "lucide-react";
import { TYPE_META } from "@/components/credentials/credentialMeta";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Keys } from "@/components/ui/keys";
import type { MenuDef } from "@/components/ui/menu";
import { Collapse } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { errorText } from "@/lib/errors";
import { isModKey } from "@/lib/modKey";
import { isMacOS } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { PermissionSteps } from "./PermissionSteps";
import {
  actionLabel,
  actionsFor,
  enterActionFor,
  quickAccess,
  type Action,
  type Hit,
  type View,
} from "./api";
import { QuickUnlock } from "./QuickUnlock";

const LOCKED = "VAULT_LOCKED";
/** How long "Copied" shows before the window closes */
const COPIED_MS = 900;

/** The page of the small window. Every opening starts from nothing. */
export function QuickAccessPage() {
  const [opening, setOpening] = useState(0);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const shown = () => {
      setOpen(true);
      setOpening((n) => n + 1);
    };
    const listeners = [
      listen("quick-access-shown", shown),
      listen("quick-access-hidden", () => setOpen(false)),
    ];
    // Opened before this page was ready, or the page was loaded again
    void Promise.all(listeners)
      .then(() => quickAccess.view())
      .then((view) => view.visible && shown())
      .catch(() => {});
    return () => {
      for (const listener of listeners) listener.then((stop) => stop()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // An open menu closes first
      if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing) void quickAccess.hide();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <main className="h-screen bg-card overflow-hidden text-foreground">
      {/* Unmounting forgets what was typed and found */}
      {open && <Session key={opening} />}
    </main>
  );
}

interface Results {
  query: string;
  items: Hit[];
  total: number;
}

function Session() {
  const [view, setView] = useState<View | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [selected, setSelected] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [failure, setFailure] = useState("");
  const [copied, setCopied] = useState("");
  /** Types now, into the app below */
  const [isTyping, setIsTyping] = useState(false);
  /** Waits for the permission to type */
  const [asking, setAsking] = useState<Hit | null>(null);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  const latest = useRef(0);
  const pending = useRef<Promise<Results | null>>(Promise.resolve(null));
  const search = useCallback((text: string) => {
    const number = ++latest.current;
    pending.current = quickAccess.search(text).then(
      ({ items, total }) => {
        if (number !== latest.current) return null;
        const found = { query: text, items, total };
        setResults(found);
        // The best match is always the selected one
        setSelected(items[0]?.id ?? "");
        setLocked(false);
        setError(null);
        return found;
      },
      (err) => {
        if (number !== latest.current) return null;
        setResults(null);
        if (errorText(err) === LOCKED) setLocked(true);
        else setError(err);
        return null;
      },
    );
  }, []);

  const loadView = useCallback(() => {
    quickAccess.view().then(
      // The notice is only sent once
      (next) => setView((old) => ({ ...next, notice: next.notice ?? old?.notice ?? null })),
      setError,
    );
  }, []);

  useEffect(loadView, [loadView]);
  useEffect(() => search(query), [search, query]);

  // Unlocked, locked, or edited somewhere else
  const current = useRef(query);
  current.current = query;
  useEffect(() => {
    const listener = listen("vault-changed", () => search(current.current));
    return () => {
      listener.then((stop) => stop()).catch(() => {});
    };
  }, [search]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => void quickAccess.hide(), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const run = async (item: Hit, action: Action) => {
    if (busy.current) return;
    busy.current = true;
    setFailure("");
    setIsTyping(action === "fill" || action === "typePassword");
    try {
      await quickAccess.run(item.id, action);
      if (action.startsWith("copy")) setCopied(actionLabel(action, item).replace("Copy", "Copied the"));
    } catch (err) {
      const text = errorText(err);
      if (text === "NO_PERMISSION") setAsking(item);
      else if (text === LOCKED) setLocked(true);
      else setFailure(text);
    } finally {
      busy.current = false;
      setIsTyping(false);
    }
  };

  /** For Enter right after typing: act on what the query finds, not on the old list. */
  const runLatest = async (choose: (item: Hit) => Action | undefined) => {
    let item = results?.items.find((hit) => hit.id === selected);
    if (results?.query !== query) item = (await pending.current)?.items[0];
    const action = item && choose(item);
    if (item && action) await run(item, action);
  };

  if (asking) {
    return (
      <div className="motion-page flex h-full flex-col justify-center overflow-y-auto px-10 py-5">
        <h1 className="font-display text-xl font-bold">Allow Badami to type for you</h1>
        <p className="mt-1 mb-5 text-[13px] text-ink-2">
          macOS asks for this once. Without it you can still copy.
        </p>
        <PermissionSteps
          lastStep="Press the shortcut again. Badami notices the change by itself"
          onAllowed={() => {
            setAsking(null);
            loadView();
          }}
        >
          {asking.hasPassword && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setAsking(null);
                void run(asking, "copyPassword");
              }}
            >
              <Copy />
              Copy password instead
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setAsking(null)}>
            Back
          </Button>
        </PermissionSteps>
      </div>
    );
  }
  if (locked) {
    return <QuickUnlock hint={view?.passwordHint ?? null} onUnlocked={() => search(query)} />;
  }
  if (error) {
    return (
      <ErrorState
        title="Couldn't open your vault"
        error={error}
        onRetry={() => {
          loadView();
          search(query);
        }}
        action={
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void quickAccess.hide();
              void invoke("navigate_main_window", { path: "/credentials" });
            }}
          >
            Open Badami
          </Button>
        }
        className="h-full"
      />
    );
  }

  const typing = view?.typing ?? "unsupported";
  const items = results?.items ?? [];
  const item = items.find((hit) => hit.id === selected);
  const enterAction = item && view && enterActionFor(item, view.enter, typing);

  const menuFor = (hit: Hit): MenuDef => {
    const possible = actionsFor(hit, typing);
    const enter = view && enterActionFor(hit, view.enter, typing);
    const group = (names: Action[]) => ({
      items: names
        .filter((name) => possible.includes(name))
        .map((name) => ({
          label: actionLabel(name, hit),
          icon: ACTIONS[name].icon,
          keys: name === enter ? [ENTER_KEY] : ACTIONS[name].keys,
          onSelect: () => void run(hit, name),
        })),
    });
    return {
      header: {
        lead: <Plate icon={TYPE_META[hit.type]?.icon ?? KeyRound} />,
        title: hit.name,
        subtitle: hit.username ?? hit.serviceName,
      },
      groups: [
        group(["fill", "typePassword"]),
        group(["copyUsername", "copyPassword", "copyCode"]),
        group(["openWebsite", "openItem"]),
      ],
    };
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || menuOpen) return;
    if (e.key === "Enter") {
      e.preventDefault();
      // A held key must not run it again
      if (e.repeat || !view) return;
      const onlyPassword = isModKey(e.nativeEvent);
      void runLatest((hit) =>
        enterActionFor(hit, onlyPassword ? "password" : view.enter, typing),
      );
      return;
    }
    if (!isModKey(e.nativeEvent) || e.altKey || e.shiftKey) return;
    if (e.key === "k") {
      e.preventDefault();
      setMenuOpen(!!item);
      return;
    }
    const action = (Object.keys(ACTIONS) as Action[]).find((name) => ACTIONS[name].key === e.key);
    if (!action) return;
    e.preventDefault();
    if (!e.repeat) {
      void runLatest((hit) => actionsFor(hit, typing).find((possible) => possible === action));
    }
  };

  return (
    <Command
      label="Quick Access"
      shouldFilter={false}
      value={selected}
      onValueChange={setSelected}
      onKeyDown={onKeyDown}
      className="flex h-full animate-[view-state-in_160ms_ease-out] flex-col"
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-5">
        <Search className="size-5 shrink-0 text-primary" />
        <Command.Input
          ref={input}
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder="Find a login"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          className="h-14 min-w-0 flex-1 bg-transparent text-lg font-medium outline-none placeholder:font-normal placeholder:text-muted-foreground"
        />
        <Keys keys={["Esc"]} />
      </div>

      <Collapse open={!!(failure || view?.notice)} className="shrink-0">
        <p
          role="alert"
          className={cn(
            "flex items-center gap-2 px-5 py-2.5 text-xs font-medium",
            failure ? "bg-danger-soft text-danger-ink" : "bg-warning-soft text-warning-ink",
          )}
        >
          {failure ? (
            <CircleAlert className="size-3.5 shrink-0" />
          ) : (
            <TriangleAlert className="size-3.5 shrink-0" />
          )}
          {failure || `Last time: ${view?.notice}`}
        </p>
      </Collapse>

      <Command.List className="min-h-0 flex-1 scroll-py-2 overflow-auto p-2.5">
        {!results && <LoadingState compact label="Opening your vault" />}
        {results && items.length === 0 && (
          <EmptyState
            compact
            art="searchempty"
            title={results.query.trim() ? "No login found" : "No logins yet"}
            description={
              results.query.trim()
                ? "Search by name, username, address, or service."
                : "Add your first login in Badami, under Credentials."
            }
            className="[overflow-wrap:anywhere] [&_img]:size-28"
          />
        )}
        {items.map((hit, i) => {
          const heading = results?.query.trim() ? null : headingFor(hit, items[i - 1], view?.app);
          return (
            <div key={hit.id} role="presentation">
              {heading && (
                <p aria-hidden className="relative px-2.5 pt-3 pb-1 text-[11px] font-semibold text-muted-foreground">
                  {heading}
                </p>
              )}
              <Row
                item={hit}
                onSelect={() => view && void run(hit, enterActionFor(hit, view.enter, typing))}
              />
            </div>
          );
        })}
        {results && results.total > items.length && (
          <p className="px-2.5 py-2 text-xs text-muted-foreground">
            The best {items.length} of {results.total.toLocaleString("en")}. Type more to find others.
          </p>
        )}
      </Command.List>

      <div className="flex h-12 shrink-0 items-center gap-2 bg-well px-4 text-xs text-ink-2">
        {copied ? (
          <p role="status" className="flex items-center gap-1.5 font-medium text-success-ink">
            <Check className="motion-mark size-3.5" />
            {copied}. The clipboard clears in 30 seconds.
          </p>
        ) : isTyping ? (
          <p role="status" className="flex items-center gap-2 font-medium">
            <Spinner className="size-3.5 text-primary" />
            {view?.app ? `Typing in ${view.app}` : "Typing"}
          </p>
        ) : (
          item &&
          enterAction && (
            <>
              <Keys keys={[ENTER_KEY]} />
              <span className="min-w-0 truncate">
                {actionLabel(enterAction, item)}
                {(enterAction === "fill" || enterAction === "typePassword") &&
                  view?.app &&
                  ` in ${view.app}`}
              </span>
              <span className="flex-1" />
              <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="secondary" className="shrink-0">
                    Actions
                    <Keys keys={[MOD, "K"]} className="[&_kbd]:bg-transparent [&_kbd]:px-0 [&_kbd]:text-blue-ink [&_kbd]:min-w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  side="top"
                  // Solid, and never higher than the window, which can't show what is outside
                  className="max-h-[calc(100vh-24px)] w-72 bg-card"
                  collisionPadding={12}
                  menu={() => menuFor(item)}
                  // Back to the search field, not to the button
                  onCloseAutoFocus={(e) => {
                    e.preventDefault();
                    input.current?.focus();
                  }}
                />
              </DropdownMenu>
            </>
          )
        )}
      </div>
    </Command>
  );
}

const MOD = isMacOS() ? "⌘" : "Ctrl";
const ENTER_KEY = isMacOS() ? "Return" : "Enter";
const ACTIONS: Record<Action, { icon: LucideIcon; key?: string; keys?: string[] }> = {
  fill: { icon: Keyboard },
  typePassword: { icon: Asterisk, keys: [MOD, ENTER_KEY] },
  copyUsername: { icon: User, key: "u", keys: [MOD, "U"] },
  copyPassword: { icon: Copy, key: "p", keys: [MOD, "P"] },
  copyCode: { icon: Timer, key: "t", keys: [MOD, "T"] },
  openWebsite: { icon: ExternalLink, key: "o", keys: [MOD, "O"] },
  openItem: { icon: AppWindow, key: "e", keys: [MOD, "E"] },
};

/** The items come sorted by group, so a heading belongs above the first of each. */
function headingFor(item: Hit, previous: Hit | undefined, app?: string | null): string | null {
  if (item.group === previous?.group) return null;
  switch (item.group) {
    case "app":
      return app ? `For ${app}` : "For this app";
    case "favorite":
      return "Favorites";
    case "recent":
      return "Last used";
    case "other":
      return previous ? "Other items" : null;
  }
}

function Row({ item, onSelect }: { item: Hit; onSelect: () => void }) {
  const Icon = TYPE_META[item.type]?.icon ?? KeyRound;
  const address = item.url?.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  const details = [item.username, item.serviceName, address].filter(Boolean).join(", ");
  return (
    <Command.Item
      value={item.id}
      onSelect={onSelect}
      className="group flex cursor-pointer items-center gap-3 rounded-2xl px-2.5 py-2 text-sm select-none data-[selected=true]:bg-lead data-[selected=true]:elev-blue data-[selected=true]:text-white"
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-blue-soft text-blue-ink group-data-[selected=true]:bg-white/20 group-data-[selected=true]:text-white">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{item.name}</span>
        {details && (
          <span className="block truncate text-xs text-muted-foreground group-data-[selected=true]:text-white/85">
            {details}
          </span>
        )}
      </span>
      {item.hasTotp && <Timer aria-label="Has a one-time code" className="size-3.5 shrink-0 opacity-70" />}
      {item.favorite && <Star aria-label="Favorite" className="size-3.5 shrink-0 fill-current text-almond group-data-[selected=true]:text-white" />}
    </Command.Item>
  );
}
