import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import {
  ArrowDownAZ,
  ArrowLeftRight,
  CalendarPlus,
  Clock,
  Copy,
  Dices,
  Download,
  FileUp,
  Folder,
  Hourglass,
  Layers,
  Lock,
  Minus,
  MoreHorizontal,
  Pencil,
  Plus,
  Server,
  Settings,
  Shapes,
  ShieldAlert,
  SlidersHorizontal,
  Star,
  Timer,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { SearchField } from "@/components/ui/field";
import { Tip } from "@/components/ui/tooltip";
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
import { isMacOS } from "@/lib/platform";
import { isModKey } from "@/lib/modKey";
import { isVaultLocked, readCredential } from "@/lib/vaultItems";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { useOpenIntent } from "@/lib/openIntent";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";
import * as projectQueries from "@/db/queries/projects";
import type { CredentialRow, ProjectRow } from "@/types/db";
import type { CredentialType } from "@/types/credential";
import { ENVIRONMENT_LABELS } from "@/types/credential";

export const Route = createFileRoute("/credentials/")({
  component: () => null,
});

type GroupKey = "none" | "project" | "type";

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
    if (intent.type === "import") return setDialog("import");
    useCredentialsView.setState({ page: "items" });
    views.view(intent.id);
    // The list may not be loaded yet. A locked vault shows the item once it is open.
    readCredential(intent.id)
      .then((item) => {
        if (!item) toast.info("This item no longer exists");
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
                  <Button variant="ghost" size="icon" aria-label="More for the vault">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-60"
                  menu={() => ({
                    groups: [
                      {
                        items: [
                          { label: "Password generator", icon: Dices, onSelect: () => setDialog("generator") },
                          envCredentials.length >= 2 && {
                            label: "Compare .env sets",
                            icon: ArrowLeftRight,
                            onSelect: () => setDiffOpen(true),
                          },
                        ],
                      },
                      {
                        items: [
                          { label: "Import", icon: FileUp, onSelect: () => setDialog("import") },
                          {
                            label: "Export",
                            icon: Download,
                            disabled: credentials.length === 0,
                            onSelect: () => setExporting(null),
                          },
                          {
                            label: "Trash",
                            icon: Trash2,
                            value: trash.length > 0 ? trash.length : undefined,
                            onSelect: openTrash,
                          },
                        ],
                      },
                      { items: [{ label: "Vault settings", icon: Settings, onSelect: () => openSettings("vault") }] },
                    ],
                  })}
                />
              </DropdownMenu>
              {hasMasterPassword && (
                <Button variant="ghost" onClick={lockVault}>
                  <Lock />
                  Lock
                </Button>
              )}
              <Tip label="Add item" keys={isMacOS() ? "⌘N" : ["Ctrl", "N"]}>
                <Button onClick={views.add}>
                  <Plus />
                  Add item
                </Button>
              </Tip>
            </>
          )
        }
      />
      <div className="min-h-0 flex-1">
        <CredentialShell
          views={views}
          projectName={projectName}
          onGenerate={() => setDialog("generator")}
          onImport={() => setDialog("import")}
          nudge={credentials.length > 0}
          instead={
            page === "health" && loaded ? (
              <HealthView
                views={views}
                breaches={breaches}
                onImport={() => setDialog("import")}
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
              <SearchField
                ref={searchRef}
                value={search}
                onChange={setSearch}
                placeholder={
                  loaded
                    ? `Search ${source.length} ${source.length === 1 ? "item" : "items"}${inTrash ? " in the trash" : ""}`
                    : "Search"
                }
                label="Search items"
                className="min-w-0 flex-1"
              />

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
                  >
                    <SlidersHorizontal />
                    {activeFilterCount > 0 && activeFilterCount}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 space-y-2 p-4">
                  <div className="flex h-8 items-center justify-between pb-1">
                    <h3 className="font-display text-[17px] font-semibold">View</h3>
                    <Button variant="ghost" size="sm" disabled={activeFilterCount === 0} onClick={clearFilters}>
                      Clear filters
                    </Button>
                  </div>
                  <ViewOption
                    label="Show"
                    value={filterState}
                    onChange={(v) => setFilterState(v as ItemState)}
                    active={filterState !== "all"}
                    options={Object.entries(STATES).map(([value, text]) => ({
                      value,
                      text,
                      icon: STATE_ICONS[value as ItemState],
                    }))}
                  />
                  <ViewOption
                    label="Environment"
                    value={filterEnvironment}
                    onChange={setFilterEnvironment}
                    active={filterEnvironment !== "all"}
                    options={[
                      { value: "all", text: "All", icon: Layers },
                      ...Object.entries(ENVIRONMENT_LABELS).map(([value, text]) => ({ value, text, icon: Server })),
                    ]}
                  />
                  <ViewOption
                    label="Project"
                    value={filterProject}
                    onChange={setFilterProject}
                    active={filterProject !== "all"}
                    options={[
                      { value: "all", text: "All", icon: Layers },
                      { value: "none", text: "No project", icon: Minus },
                      ...projects.map((p) => ({ value: p.id, text: p.name, icon: Folder })),
                    ]}
                  />
                  <div className="my-3 border-t border-border" />
                  <ViewOption
                    label="Sort by"
                    value={sortKey}
                    onChange={(v) => setSortKey(v as SortKey)}
                    options={[
                      { value: "updated", text: "Last changed", icon: Pencil },
                      { value: "name", text: "Name", icon: ArrowDownAZ },
                      { value: "used", text: "Last used", icon: Clock },
                      { value: "type", text: "Type", icon: Shapes },
                      { value: "created", text: "Created", icon: CalendarPlus },
                      { value: "expiry", text: "Expiry", icon: Hourglass },
                    ]}
                  />
                  <ViewOption
                    label="Group by"
                    value={groupKey}
                    onChange={(v) => setGroupKey(v as GroupKey)}
                    options={[
                      { value: "none", text: "No grouping", icon: Minus },
                      { value: "project", text: "Project", icon: Folder },
                      { value: "type", text: "Type", icon: Shapes },
                    ]}
                  />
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

const STATE_ICONS: Record<ItemState, LucideIcon> = {
  all: Layers,
  favorite: Star,
  weak: ShieldAlert,
  reused: Copy,
  old: Hourglass,
  no_totp: Timer,
  trash: Trash2,
};

function ViewOption({
  label,
  value,
  onChange,
  active,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** This filter hides something */
  active?: boolean;
  options: { value: string; text: string; icon: LucideIcon }[];
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="flex-1 text-[13px] text-ink-2">{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          aria-label={label}
          size="sm"
          className={cn("w-44 text-[13px]", active && "border-transparent bg-blue-soft font-medium text-blue-ink")}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="bg-card">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} icon={option.icon}>
              {option.text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
