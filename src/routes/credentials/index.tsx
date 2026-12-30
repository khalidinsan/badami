import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import {
  ArrowLeftRight,
  Dices,
  Download,
  FileUp,
  Lock,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Segmented } from "@/components/ui/segmented";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CredentialRows, CredentialRowsLoading } from "@/components/credentials/CredentialRows";
import { CredentialShell, useCredentialViews } from "@/components/credentials/CredentialShell";
import { TYPE_ENTRIES, TYPE_META } from "@/components/credentials/credentialMeta";
import { openTrash, useCredentialsView } from "@/components/credentials/credentialsView";
import { EnvDiffView } from "@/components/credentials/EnvDiffView";
import { ExportDialog } from "@/components/credentials/ExportDialog";
import { HealthView, type Breaches } from "@/components/credentials/HealthView";
import { ImportDialog } from "@/components/credentials/ImportDialog";
import { filterItems, needsHealth, sortItems, STATES, type ItemState, type SortKey } from "@/components/credentials/itemFilter";
import { GeneratorDialog } from "@/components/credentials/PasswordGenerator";
import { SelectionBar } from "@/components/credentials/SelectionBar";
import { handleItemKey, useItemSelection } from "@/components/credentials/useItemSelection";
import { useVaultHealth } from "@/components/credentials/useVaultHealth";
import { openSettings } from "@/components/settings/openSettings";
import { useTabKeydown } from "@/components/layout/TabActive";
import { EmptyState, ErrorState } from "@/components/ui/view-state";
import { useCredentials } from "@/hooks/useCredentials";
import { useVault } from "@/hooks/useVault";
import { isModKey } from "@/lib/modKey";
import { isVaultLocked, readCredential } from "@/lib/vaultItems";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { useOpenIntent } from "@/lib/openIntent";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";
import { useSettingsStore } from "@/stores/settingsStore";
import * as projectQueries from "@/db/queries/projects";
import type { CredentialRow, ProjectRow } from "@/types/db";
import type { CredentialType } from "@/types/credential";
import { ENVIRONMENT_LABELS } from "@/types/credential";

export const Route = createFileRoute("/credentials/")({
  component: () => null,
});

type GroupKey = "none" | "project" | "type";
const NUDGE_KEY = "vault_password_nudge_hidden";

export function CredentialsPage() {
  const { credentials, loaded, error, reload } = useCredentials();
  const { vaultStatus, vaultConfig, hasMasterPassword, isOpen } = useVault();
  const lockVault = useCredentialStore((s) => s.lockVault);
  const views = useCredentialViews();

  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [diffOpen, setDiffOpen] = useState(false);
  const [dialog, setDialog] = useState<"import" | "generator" | null>(null);
  /** Ids to export, or null for the whole vault. Undefined while the dialog is closed. */
  const [exporting, setExporting] = useState<string[] | null | undefined>(undefined);
  const [breaches, setBreaches] = useState<Breaches>(null);
  const { page, state: filterState } = useCredentialsView();
  const setFilterState = (state: ItemState) => useCredentialsView.setState({ state });
  const trash = useCredentialStore((s) => s.trash);
  const nudgeHidden = useSettingsStore((s) => !s.loaded || s.settings[NUDGE_KEY] === "true");
  const saveSetting = useSettingsStore((s) => s.saveSetting);

  // Filters
  const [search, setSearch] = useState("");
  const [filterType, setFilterType] = useState<string>("all");
  const [filterEnvironment, setFilterEnvironment] = useState<string>("all");
  const [filterProject, setFilterProject] = useState<string>("all");
  const [sortKey, setSortKey] = useState<SortKey>("updated");
  const [groupKey, setGroupKey] = useState<GroupKey>("project");
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const loadProjects = () => {
    projectQueries
      .getProjects()
      .then(setProjects)
      .catch((err) => toastError("Couldn't load projects", err, loadProjects));
  };
  useEffect(() => {
    loadProjects();
  }, []);
  useDataChanged(["projects"], loadProjects);

  useOpenIntent("credentials", (intent) => {
    if (intent.type === "create") return views.add();
    useCredentialsView.setState({ page: "items" });
    views.view(intent.id);
    // The list may not be loaded yet. A locked vault shows the item once it is open.
    readCredential(intent.id)
      .then((item) => {
        if (!item) toast.error("This item no longer exists");
        else if (item.credential.deleted_at) setFilterState("trash");
      })
      .catch((err) => {
        if (!isVaultLocked(err)) toastError("Couldn't open the item", err);
      });
  });

  useTabKeydown((e) => {
    if (!isOpen || e.defaultPrevented) return;
    if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;

    if ((e.metaKey || e.ctrlKey) && e.key === "n") {
      e.preventDefault();
      views.add();
      return;
    }
    if (page !== "items") return;
    if (isModKey(e) && e.key === "f") {
      e.preventDefault();
      searchRef.current?.select();
      return;
    }
    if (handleItemKey(e, listRef, shown, views, selection)) {
      e.preventDefault();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const target = e.target as HTMLElement;
    const inRow = !!target.dataset?.item;
    if (e.key === "Escape" && (inRow || target === document.body) && selection.ids.size > 0) {
      return selection.clear();
    }
    if (
      !inRow &&
      (target.isContentEditable || target.closest("input, textarea, button, a, [role]:not([role=tabpanel])"))
    ) {
      return;
    }
    if (e.key === "Escape") setSearch("");
    // Typing anywhere on the page searches
    else if (e.key.length === 1 && e.key !== " ") searchRef.current?.focus();
  });

  const projectMap = useMemo(() => {
    const map = new Map<string, ProjectRow>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const projectName = (c: CredentialRow) => (c.project_id ? projectMap.get(c.project_id)?.name : undefined);
  const { health, error: healthError, retry: retryHealth } = useVaultHealth(needsHealth(filterState));
  const waitingForHealth = needsHealth(filterState) && !health;
  const inTrash = filterState === "trash";
  const source = inTrash ? trash : credentials;

  const sorted = useMemo(
    () =>
      sortItems(
        filterItems(
          source,
          { search, type: filterType, state: filterState, environment: filterEnvironment, project: filterProject },
          health ?? new Map(),
          (c) => (c.project_id ? projectMap.get(c.project_id)?.name : undefined),
        ),
        sortKey,
      ),
    [source, search, filterType, filterState, filterEnvironment, filterProject, health, sortKey, projectMap],
  );

  // Group
  const groups = useMemo(() => {
    if (groupKey === "none") {
      return [{ key: "all", label: "", credentials: sorted }];
    }

    const map = new Map<string, CredentialRow[]>();
    const order: string[] = [];

    for (const c of sorted) {
      let key: string;
      if (groupKey === "project") {
        key = c.project_id ?? "__none__";
      } else {
        key = c.type;
      }
      if (!map.has(key)) {
        map.set(key, []);
        order.push(key);
      }
      map.get(key)!.push(c);
    }

    return order.map((key) => {
      let label: string;
      if (groupKey === "project") {
        label =
          key === "__none__"
            ? "No project"
            : (projectMap.get(key)?.name ?? "Unknown project");
      } else {
        label = TYPE_META[key as CredentialType].name;
      }
      return { key, label, credentials: map.get(key)! };
    });
  }, [sorted, groupKey, projectMap]);

  // In the order of the screen, for the keys and for choosing a range
  const shown = useMemo(() => groups.flatMap((g) => g.credentials), [groups]);
  const selection = useItemSelection(shown);

  const activeFilterCount = [
    filterState !== "all",
    filterEnvironment !== "all",
    filterProject !== "all",
  ].filter(Boolean).length;

  const envCredentials = useMemo(
    () => credentials.filter((c) => c.type === "env_vars"),
    [credentials],
  );

  const clearFilters = () => {
    setFilterState("all");
    setFilterEnvironment("all");
    setFilterProject("all");
  };

  const unlocked = isOpen;
  const usedTypes = new Set(source.map((c) => c.type));
  const hasFavorites = credentials.some((c) => c.favorite === 1);
  const minutes = vaultConfig?.auto_lock_minutes ?? 15;
  const away = minutes === 60 ? "1 hour" : minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const subtitle = unlocked
    ? hasMasterPassword
      ? minutes === 0
        ? "Unlocked until you lock it or close Badami"
        : `Unlocked, locks after ${away} away`
      : "Secrets are encrypted with a key that only this computer has"
    : vaultStatus === "locked"
      ? "Locked"
      : undefined;
  const instead = !loaded ? (
    error !== null && (
      <ErrorState title="Couldn't load the items" error={error} onRetry={reload} className="h-full" />
    )
  ) : (
    credentials.length === 0 &&
    !inTrash && (
      <EmptyState
        art="vault"
        title="Your vault is empty"
        description="Keep logins, API keys, database passwords, licenses, and env variables here. Secrets are encrypted."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={views.add}>
              <Plus />
              Add item
            </Button>
            <Button variant="secondary" onClick={() => setDialog("import")}>
              <FileUp />
              Import passwords
            </Button>
            {trash.length > 0 && (
              <Button variant="ghost" onClick={() => setFilterState("trash")}>
                <Trash2 />
                Open the trash
              </Button>
            )}
          </div>
        }
        className="h-full"
      />
    )
  );

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Credentials"
        subtitle={subtitle}
        actions={
          unlocked && (
            <>
              <Segmented
                label="Page"
                value={page}
                onChange={(next) => useCredentialsView.setState({ page: next })}
                options={[
                  { value: "items", label: "Items" },
                  { value: "health", label: "Health" },
                ]}
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label="More for the vault" title="More">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => setDialog("generator")}>
                    <Dices />
                    Password generator
                  </DropdownMenuItem>
                  {envCredentials.length >= 2 && (
                    <DropdownMenuItem onClick={() => setDiffOpen(true)}>
                      <ArrowLeftRight />
                      Compare .env
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setDialog("import")}>
                    <FileUp />
                    Import
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={credentials.length === 0} onClick={() => setExporting(null)}>
                    <Download />
                    Export
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={openTrash}>
                    <Trash2 />
                    {trash.length > 0 ? `Trash (${trash.length})` : "Trash"}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => openSettings("vault")}>
                    <Settings />
                    Vault settings
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {hasMasterPassword && (
                <Button variant="ghost" onClick={lockVault} title="Lock the vault now">
                  <Lock />
                  Lock
                </Button>
              )}
              <Button onClick={views.add} title="Add item (⌘N)">
                <Plus />
                Add item
              </Button>
            </>
          )
        }
      />
      {unlocked && !hasMasterPassword && !nudgeHidden && credentials.length > 0 && (
        <div className="surface-card mx-6 mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 py-2 pr-2 pl-3.5 text-[13px]">
          <ShieldCheck className="size-4 shrink-0 text-blue-ink" />
          <p className="min-w-56 flex-1 text-ink-2">
            <strong className="font-semibold text-foreground">Add a master password.</strong> Badami then asks before
            it opens the vault, and encrypts names, usernames, and addresses too.
          </p>
          <div className="flex gap-1">
            <Button size="sm" variant="secondary" onClick={() => openSettings("vault")}>
              Set a password
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void saveSetting(NUDGE_KEY, "true")}>
              Not now
            </Button>
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1">
        <CredentialShell
          views={views}
          projectName={projectName}
          instead={
            page === "health" && loaded ? (
              <HealthView
                views={views}
                breaches={breaches}
                onBreaches={setBreaches}
                onShowItem={(id) => {
                  clearFilters();
                  useCredentialsView.setState({ page: "items" });
                  views.view(id);
                }}
              />
            ) : (
              instead || undefined
            )
          }
          extra={
            <>
              {dialog === "import" && <ImportDialog onClose={() => setDialog(null)} />}
              {dialog === "generator" && <GeneratorDialog onClose={() => setDialog(null)} />}
              {exporting !== undefined && (
                <ExportDialog ids={exporting} onClose={() => setExporting(undefined)} />
              )}
            </>
          }
        >
          <div className="space-y-2.5 px-3.5 pt-3.5 pb-2.5">
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  ref={searchRef}
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={
                    loaded
                      ? `Search ${source.length} ${source.length === 1 ? "item" : "items"}${inTrash ? " in the trash" : ""}`
                      : "Search"
                  }
                  aria-label="Search items"
                  title="Search in names, usernames, websites, services, tags, notes, and projects"
                  className="h-9 w-full rounded-full bg-well pr-9 pl-10 text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden focus-visible:ring-[3px] focus-visible:ring-ring/50"
                />
                {search && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    title="Clear search"
                    onClick={() => {
                      setSearch("");
                      searchRef.current?.focus();
                    }}
                    className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-track hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant={activeFilterCount > 0 ? "secondary" : "ghost"}
                    size={activeFilterCount > 0 ? "default" : "icon"}
                    aria-label={
                      activeFilterCount > 0
                        ? `Filter, sort, and group, ${activeFilterCount} filters on`
                        : "Filter, sort, and group"
                    }
                    title="Filter, sort, and group"
                  >
                    <SlidersHorizontal />
                    {activeFilterCount > 0 && activeFilterCount}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-72 space-y-3">
                  <ViewOption
                    label="Show"
                    value={filterState}
                    onChange={(v) => setFilterState(v as ItemState)}
                    options={Object.entries(STATES)}
                  />
                  <ViewOption
                    label="Environment"
                    value={filterEnvironment}
                    onChange={setFilterEnvironment}
                    options={[["all", "All"], ...Object.entries(ENVIRONMENT_LABELS)]}
                  />
                  <ViewOption
                    label="Project"
                    value={filterProject}
                    onChange={setFilterProject}
                    options={[
                      ["all", "All"],
                      ["none", "No project"],
                      ...projects.map((p): [string, string] => [p.id, p.name]),
                    ]}
                  />
                  <div className="border-t border-border" />
                  <ViewOption
                    label="Sort by"
                    value={sortKey}
                    onChange={(v) => setSortKey(v as SortKey)}
                    options={[
                      ["updated", "Last changed"],
                      ["name", "Name"],
                      ["used", "Last used"],
                      ["type", "Type"],
                      ["created", "Created"],
                      ["expiry", "Expiry"],
                    ]}
                  />
                  <ViewOption
                    label="Group by"
                    value={groupKey}
                    onChange={(v) => setGroupKey(v as GroupKey)}
                    options={[
                      ["none", "No grouping"],
                      ["project", "Project"],
                      ["type", "Type"],
                    ]}
                  />
                  {activeFilterCount > 0 && (
                    <Button variant="secondary" size="sm" className="w-full" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  )}
                </PopoverContent>
              </Popover>
            </div>

            {selection.items.length > 0 ? (
              <SelectionBar
                selection={selection}
                views={views}
                inTrash={inTrash}
                onExport={(items) => setExporting(items.map((c) => c.id))}
              />
            ) : (
              (usedTypes.size > 1 || filterType !== "all" || hasFavorites || filterState !== "all") && (
              <div role="group" aria-label="Type" className="flex flex-wrap gap-1.5">
                <TypeChip selected={filterType === "all"} onClick={() => setFilterType("all")}>
                  All
                </TypeChip>
                {hasFavorites && filterState !== "favorite" && (
                  <TypeChip selected={false} onClick={() => setFilterState("favorite")}>
                    Favorites
                  </TypeChip>
                )}
                {filterState !== "all" && (
                  <button
                    type="button"
                    aria-label={`Stop showing only: ${STATES[filterState]}`}
                    title="Show everything"
                    onClick={() => setFilterState("all")}
                    className="inline-flex h-6 items-center gap-1 rounded-md bg-blue-soft pr-1 pl-2 text-xs font-medium text-blue-ink outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {STATES[filterState]}
                    <X className="size-3" />
                  </button>
                )}
                {TYPE_ENTRIES.filter(([type]) => usedTypes.has(type) || filterType === type).map(
                  ([type, { plural }]) => (
                    <TypeChip
                      key={type}
                      selected={filterType === type}
                      onClick={() => setFilterType(type)}
                    >
                      {plural}
                    </TypeChip>
                  ),
                )}
              </div>
              )
            )}
          </div>

          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-24">
            {healthError !== null && waitingForHealth ? (
              <ErrorState title="Couldn't check your passwords" error={healthError} onRetry={retryHealth} compact />
            ) : !loaded || waitingForHealth ? (
              <CredentialRowsLoading />
            ) : inTrash && trash.length === 0 ? (
              <EmptyState
                icon={Trash2}
                title="The trash is empty"
                description="Items you throw away stay here for 30 days."
                action={
                  <Button variant="secondary" onClick={() => setFilterState("all")}>
                    Back to all items
                  </Button>
                }
              />
            ) : sorted.length === 0 ? (
              <EmptyState
                art="searchempty"
                title="Nothing found"
                description="Try another word or fewer filters."
                action={
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setSearch("");
                      setFilterType("all");
                      clearFilters();
                    }}
                  >
                    Clear search and filters
                  </Button>
                }
              />
            ) : (
              <div className="space-y-4">
                {groups.map((group) => (
                  <div key={group.key}>
                    {group.label && (
                      <h3 className="flex items-center gap-1.5 px-2.5 pb-1 text-[11px] font-semibold text-muted-foreground">
                        <span className="truncate">{group.label}</span>
                        <span className="font-normal tabular-nums">{group.credentials.length}</span>
                      </h3>
                    )}
                    <CredentialRows
                      credentials={group.credentials}
                      views={views}
                      selection={selection}
                      projectName={groupKey === "project" ? undefined : projectName}
                      animate={sorted.length < 100}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Inside the gate, so locking the vault closes it with its values */}
          <EnvDiffView open={diffOpen} onOpenChange={setDiffOpen} envCredentials={envCredentials} />
        </CredentialShell>
      </div>
    </div>
  );
}

function TypeChip({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "h-6 rounded-md px-2 text-xs font-medium outline-none transition-[color,background-color,transform] duration-150 focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97]",
        selected ? "bg-blue-soft text-blue-ink" : "bg-track text-ink-2 hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function ViewOption({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: [value: string, label: string][];
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="flex-1 text-[13px] text-ink-2">{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} size="sm" className="w-40 text-[13px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([option, text]) => (
            <SelectItem key={option} value={option}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
