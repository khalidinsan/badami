import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import {
  Plus,
  Search,
  X,
  Key,
  SlidersHorizontal,
  ArrowUpDown,
  Group,
  FolderKanban,
  Lock,
  ArrowLeftRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { CredentialCard } from "@/components/credentials/CredentialCard";
import { CredentialShell, useCredentialViews } from "@/components/credentials/CredentialShell";
import { confirmDeleteCredential } from "@/components/credentials/deleteCredential";
import { EnvDiffView } from "@/components/credentials/EnvDiffView";
import { useTabKeydown } from "@/components/layout/TabActive";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { useCredentials } from "@/hooks/useCredentials";
import { useVault } from "@/hooks/useVault";
import { useDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { useOpenIntent } from "@/lib/openIntent";
import { useCredentialStore } from "@/stores/credentialStore";
import * as credentialQueries from "@/db/queries/credentials";
import * as projectQueries from "@/db/queries/projects";
import type { CredentialRow, ProjectRow } from "@/types/db";
import type { CredentialType, CredentialEnvironment } from "@/types/credential";
import {
  CREDENTIAL_TYPE_LABELS,
  ENVIRONMENT_LABELS,
} from "@/types/credential";

export const Route = createFileRoute("/credentials/")({
  component: () => null,
});

type SortKey = "name" | "type" | "created" | "updated" | "expiry";
type GroupKey = "none" | "project" | "type";

export function CredentialsPage() {
  const { credentials, loaded, error, reload } = useCredentials();
  const { vaultStatus, hasMasterPassword } = useVault();
  const lockVault = useCredentialStore((s) => s.lockVault);
  const views = useCredentialViews();

  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [diffOpen, setDiffOpen] = useState(false);

  // Filters
  const [search, setSearch] = useState("");
  const [filterType, setFilterType] = useState<string>("all");
  const [filterEnvironment, setFilterEnvironment] = useState<string>("all");
  const [filterProject, setFilterProject] = useState<string>("all");
  const [sortKey, setSortKey] = useState<SortKey>("updated");
  const [groupKey, setGroupKey] = useState<GroupKey>("project");
  const searchRef = useRef<HTMLInputElement>(null);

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
    views.view(intent.id);
    // The list may not be loaded yet, so ask the database
    credentialQueries
      .getCredentialById(intent.id)
      .then((row) => {
        if (!row) toast.error("This credential no longer exists");
      })
      .catch((err) => toastError("Couldn't open the credential", err));
  });

  useTabKeydown((e) => {
    if (vaultStatus !== "unlocked" || e.defaultPrevented) return;
    if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;

    if ((e.metaKey || e.ctrlKey) && e.key === "n") {
      e.preventDefault();
      views.add();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const target = e.target as HTMLElement;
    if (target.isContentEditable || target.closest("input, textarea, button, a, [role]:not([role=tabpanel])")) return;
    if (e.key === "Escape") setSearch("");
    // Typing anywhere on the page searches
    else if (e.key.length === 1 && e.key !== " ") searchRef.current?.focus();
  });

  const projectMap = useMemo(() => {
    const map = new Map<string, ProjectRow>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  // Filter
  const filtered = useMemo(() => {
    let list = [...credentials];

    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          (c.username && c.username.toLowerCase().includes(q)) ||
          (c.url && c.url.toLowerCase().includes(q)) ||
          (c.service_name && c.service_name.toLowerCase().includes(q)),
      );
    }

    if (filterType !== "all") {
      list = list.filter((c) => c.type === filterType);
    }

    if (filterEnvironment !== "all") {
      list = list.filter((c) => c.environment === filterEnvironment);
    }

    if (filterProject === "none") {
      list = list.filter((c) => !c.project_id);
    } else if (filterProject !== "all") {
      list = list.filter((c) => c.project_id === filterProject);
    }

    return list;
  }, [credentials, search, filterType, filterEnvironment, filterProject]);

  // Sort
  const sorted = useMemo(() => {
    const list = [...filtered];
    list.sort((a, b) => {
      switch (sortKey) {
        case "name":
          return a.name.localeCompare(b.name);
        case "type":
          return a.type.localeCompare(b.type);
        case "created":
          return b.created_at.localeCompare(a.created_at);
        case "updated":
          return b.updated_at.localeCompare(a.updated_at);
        case "expiry": {
          const aExp = a.expires_at ?? "9999";
          const bExp = b.expires_at ?? "9999";
          return aExp.localeCompare(bExp);
        }
        default:
          return 0;
      }
    });
    return list;
  }, [filtered, sortKey]);

  // Group
  const groups = useMemo(() => {
    if (groupKey === "none") {
      return [{ label: "", credentials: sorted }];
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
            ? "Global"
            : (projectMap.get(key)?.name ?? "Unknown Project");
      } else {
        label = CREDENTIAL_TYPE_LABELS[key as CredentialType] ?? key;
      }
      return { label, credentials: map.get(key)! };
    });
  }, [sorted, groupKey, projectMap]);

  const activeFilterCount = [
    filterType !== "all",
    filterEnvironment !== "all",
    filterProject !== "all",
  ].filter(Boolean).length;

  const envCredentials = useMemo(
    () => credentials.filter((c) => c.type === "env_vars"),
    [credentials],
  );

  const clearFilters = () => {
    setFilterType("all");
    setFilterEnvironment("all");
    setFilterProject("all");
  };

  return (
    <CredentialShell views={views}>
      <div className="flex h-full flex-col">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border/40 px-6 py-4">
          <div>
            <h1 className="text-lg font-semibold">Credentials</h1>
            <p className="text-xs text-muted-foreground">
              {loaded && `${credentials.length} credential${credentials.length !== 1 ? "s" : ""} total`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {hasMasterPassword && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={lockVault}
              >
                <Lock className="h-3.5 w-3.5" />
                Lock
              </Button>
            )}
            <Button
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={views.add}
              title="Add credential (⌘N)"
            >
              <Plus className="h-3.5 w-3.5" />
              Add credential
            </Button>
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border/40 px-6 py-2">
          {/* Search */}
          <div className="relative min-w-[200px] max-w-sm flex-1">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, username, URL..."
              aria-label="Search credentials"
              className="h-8 pl-8 pr-8 text-xs"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Filter popover */}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs">
                <SlidersHorizontal className="h-3 w-3" />
                Filter
                {activeFilterCount > 0 && (
                  <Badge variant="secondary" className="ml-1 h-4 px-1 text-[10px]">
                    {activeFilterCount}
                  </Badge>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-64 space-y-3 p-3">
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-muted-foreground">Type</p>
                <Select value={filterType} onValueChange={setFilterType}>
                  <SelectTrigger aria-label="Type" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    {(
                      Object.entries(CREDENTIAL_TYPE_LABELS) as [CredentialType, string][]
                    ).map(([val, label]) => (
                      <SelectItem key={val} value={val}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-muted-foreground">Environment</p>
                <Select value={filterEnvironment} onValueChange={setFilterEnvironment}>
                  <SelectTrigger aria-label="Environment" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    {(
                      Object.entries(ENVIRONMENT_LABELS) as [CredentialEnvironment, string][]
                    ).map(([val, label]) => (
                      <SelectItem key={val} value={val}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-muted-foreground">Project</p>
                <Select value={filterProject} onValueChange={setFilterProject}>
                  <SelectTrigger aria-label="Project" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="none">Global (no project)</SelectItem>
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {activeFilterCount > 0 && (
                <>
                  <Separator />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-full text-xs"
                    onClick={clearFilters}
                  >
                    Clear filters
                  </Button>
                </>
              )}
            </PopoverContent>
          </Popover>

          {/* Sort */}
          <Select value={sortKey} onValueChange={(v) => setSortKey(v as SortKey)}>
            <SelectTrigger aria-label="Sort by" className="h-8 w-[140px] gap-1 text-xs">
              <ArrowUpDown className="h-3 w-3 shrink-0" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="updated">Updated</SelectItem>
              <SelectItem value="name">Name</SelectItem>
              <SelectItem value="type">Type</SelectItem>
              <SelectItem value="created">Created</SelectItem>
              <SelectItem value="expiry">Expiry</SelectItem>
            </SelectContent>
          </Select>

          {/* Group */}
          <Select value={groupKey} onValueChange={(v) => setGroupKey(v as GroupKey)}>
            <SelectTrigger aria-label="Group by" className="h-8 w-[140px] gap-1 text-xs">
              <Group className="h-3 w-3 shrink-0" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No grouping</SelectItem>
              <SelectItem value="project">By project</SelectItem>
              <SelectItem value="type">By type</SelectItem>
            </SelectContent>
          </Select>

          {/* Compare .env */}
          {envCredentials.length >= 2 && (
            <Button
              variant="outline"
              size="sm"
              className="ml-auto h-8 gap-1.5 text-xs"
              onClick={() => setDiffOpen(true)}
              title="Compare env variables side-by-side"
            >
              <ArrowLeftRight className="h-3 w-3" />
              Compare .env
            </Button>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-auto">
          {!loaded ? (
            error !== null ? (
              <ErrorState title="Couldn't load credentials" error={error} onRetry={reload} />
            ) : (
              <LoadingState label="Loading credentials..." />
            )
          ) : credentials.length === 0 ? (
            <EmptyState
              icon={Key}
              title="No credentials yet"
              description="Store web logins, API keys, database passwords, licenses, env vars, and more. Secrets are encrypted."
              action={
                <Button size="sm" variant="outline" className="gap-1.5" onClick={views.add}>
                  <Plus className="h-3.5 w-3.5" />
                  Add credential
                </Button>
              }
            />
          ) : sorted.length === 0 ? (
            <EmptyState
              icon={Search}
              title="No matching credentials"
              description="Try another search or other filters"
              action={
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs"
                  onClick={() => {
                    setSearch("");
                    clearFilters();
                  }}
                >
                  Clear search and filters
                </Button>
              }
            />
          ) : (
            <div className="space-y-6 p-6">
              {groups.map((group) => (
                <div key={group.label || "__all__"}>
                  {group.label && (
                    <div className="mb-3 flex items-center gap-2">
                      {groupKey === "project" ? (
                        <FolderKanban className="h-3.5 w-3.5 text-muted-foreground" />
                      ) : (
                        <Key className="h-3.5 w-3.5 text-muted-foreground" />
                      )}
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        {group.label}
                      </h3>
                      <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                        {group.credentials.length}
                      </Badge>
                    </div>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {group.credentials.map((cred) => (
                      <CredentialCard
                        key={cred.id}
                        credential={cred}
                        projectName={
                          cred.project_id
                            ? projectMap.get(cred.project_id)?.name
                            : null
                        }
                        onEdit={views.edit}
                        onDelete={confirmDeleteCredential}
                        onOpen={(c) => views.view(c.id)}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Env Diff Dialog */}
        <EnvDiffView
          open={diffOpen}
          onOpenChange={setDiffOpen}
          envCredentials={envCredentials}
        />
      </div>
    </CredentialShell>
  );
}
