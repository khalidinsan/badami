import { useEffect, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  fetchModels,
  getAiConfig,
  modelRef,
  parseModelRef,
  setDefaultModel,
  setModelActive,
  type AiModel,
  type AiProvider,
} from "@/lib/aiProviders";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settingsStore";

/** Rows shown per provider before asking to search; OpenRouter alone has hundreds. */
const MAX_ROWS = 50;

interface ProviderModels {
  /** The provider these models were fetched with, to notice edits */
  source: string;
  loading: boolean;
  models: AiModel[];
  error?: string;
}

function activateModel(ref: string, active: boolean): Promise<void> {
  return setModelActive(ref, active).catch((err) =>
    toastError("Couldn't update the active models", err, () => void activateModel(ref, active)),
  );
}

function makeDefault(ref: string): Promise<void> {
  return setDefaultModel(ref).catch((err) =>
    toastError("Couldn't change the default model", err, () => void makeDefault(ref)),
  );
}

/** Models of every provider together: tick to offer them in the pickers, choose a default. */
export function AiModels() {
  const { getSetting } = useSettingsStore();
  const { providers, activeModels, defaultModel } = getAiConfig(getSetting);
  const [lists, setLists] = useState<Record<string, ProviderModels>>({});
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");

  const load = async (provider: AiProvider, force: boolean) => {
    const source = JSON.stringify(provider);
    const update = (next: Omit<ProviderModels, "source">) =>
      setLists((prev) => {
        // The provider was edited while this ran: a newer request owns the list.
        if (!next.loading && prev[provider.id]?.source !== source) return prev;
        return { ...prev, [provider.id]: { source, ...next } };
      });
    // A refresh keeps showing the current list, also when it fails.
    const current = lists[provider.id];
    const models = current?.source === source ? current.models : [];
    update({ loading: true, models });
    try {
      update({ loading: false, models: await fetchModels(provider, force) });
    } catch (err) {
      update({ loading: false, models, error: errorText(err) });
    }
  };

  // Fetch new and edited providers
  const providersKey = JSON.stringify(providers);
  useEffect(() => {
    for (const provider of providers) {
      if (lists[provider.id]?.source !== JSON.stringify(provider)) load(provider, false);
    }
  }, [providersKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (providers.length === 0) {
    return (
      <p className="py-4 text-center text-xs text-muted-foreground">
        Add a provider above to see its models.
      </p>
    );
  }

  const activeOnly = filter === "active";
  // The chosen provider may have been deleted
  const selected = providers.filter((p) => p.id === filter);
  const shown = selected.length > 0 ? selected : providers;
  const query = search.trim();

  const groups = shown.map((provider) => {
    const list = lists[provider.id];
    const fetched = list?.models ?? [];
    // Active models typed by hand, or whose list failed to load
    const known = new Set(fetched.map((m) => m.id));
    const extra = activeModels
      .map(parseModelRef)
      .filter((ref) => ref.providerId === provider.id && !known.has(ref.model))
      .map((ref): AiModel => ({ id: ref.model, name: ref.model }));
    const all = [...extra, ...fetched];
    const matches = all.filter(
      (m) =>
        (!activeOnly || activeModels.includes(modelRef(provider.id, m.id))) &&
        `${m.name} ${m.id}`.toLowerCase().includes(query.toLowerCase()),
    );
    return { provider, list, matches, exists: all.some((m) => m.id === query) };
  });
  const noMatches = groups.every((g) => g.matches.length === 0);

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Tick a model to use it in AI Chat and the IDE agent. New chats start with the default.
      </p>
      <div className="flex items-center gap-2">
        <Input
          placeholder="Search models, or type a model ID"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-8 min-w-0 flex-1 text-xs"
        />
        <Select value={selected.length > 0 || activeOnly ? filter : "all"} onValueChange={setFilter}>
          <SelectTrigger size="sm" className="w-[150px] text-xs" aria-label="Filter models">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All providers</SelectItem>
            <SelectItem value="active">Active ({activeModels.length})</SelectItem>
            {providers.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="max-h-[420px] overflow-y-auto rounded-lg border border-border/60">
        {groups.map(({ provider, list, matches, exists }) => {
          // Typing an ID offers to add it where it is not listed
          const canAdd =
            query !== "" && !query.includes(",") && !exists && (noMatches || shown.length === 1);
          if ((query || activeOnly) && matches.length === 0 && !canAdd) return null;
          return (
            <section key={provider.id} aria-label={provider.name}>
              <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border/40 bg-muted px-3 py-1.5">
                <h3 className="min-w-0 truncate text-xs font-semibold">{provider.name}</h3>
                <span className="flex-1 text-[11px] text-muted-foreground">{matches.length}</span>
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 text-[11px]"
                  onClick={() => load(provider, true)}
                  disabled={list?.loading}
                  aria-label={`Fetch models from ${provider.name}`}
                >
                  <RefreshCw className={cn(list?.loading && "animate-spin")} />
                  Fetch
                </Button>
              </div>
              {list?.error && (
                <p className="break-words px-3 py-2 text-xs text-destructive">{list.error}</p>
              )}
              {matches.length === 0 && !canAdd && !list?.error && (
                <p className="px-3 py-3 text-xs text-muted-foreground">
                  {list?.loading ? "Loading..." : "No models found. Type a model ID above to add one."}
                </p>
              )}
              {matches.slice(0, MAX_ROWS).map((model) => {
                const ref = modelRef(provider.id, model.id);
                return (
                  <ModelRow
                    key={model.id}
                    model={model}
                    modelRef={ref}
                    isActive={activeModels.includes(ref)}
                    isDefault={ref === defaultModel}
                  />
                );
              })}
              {matches.length > MAX_ROWS && (
                <p className="px-3 py-2 text-[11px] text-muted-foreground">
                  {matches.length - MAX_ROWS} more. Search to narrow the list.
                </p>
              )}
              {canAdd && (
                <button
                  onClick={() => {
                    void activateModel(modelRef(provider.id, query), true);
                    setSearch("");
                  }}
                  className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs text-primary hover:bg-muted/40"
                >
                  <Plus className="h-3 w-3 shrink-0" />
                  <span className="truncate">Add &quot;{query}&quot;</span>
                </button>
              )}
            </section>
          );
        })}
        {activeOnly && noMatches && !query && (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">No active models yet.</p>
        )}
      </div>
    </>
  );
}

function formatPrice(perToken: number): string {
  const perMillion = perToken * 1_000_000;
  if (perMillion === 0) return "Free";
  if (perMillion < 0.01) return "<$0.01";
  return `$${perMillion.toFixed(2)}`;
}

function formatTokens(count: number): string {
  return count >= 1_000_000
    ? `${+(count / 1_000_000).toFixed(1)}M`
    : `${Math.round(count / 1000)}k`;
}

function ModelRow({
  model,
  modelRef: ref,
  isActive,
  isDefault,
}: {
  model: AiModel;
  modelRef: string;
  isActive: boolean;
  isDefault: boolean;
}) {
  const details = [
    model.name !== model.id && model.id,
    model.pricing &&
      `${formatPrice(model.pricing.prompt)} / ${formatPrice(model.pricing.completion)}`,
    model.contextLength && formatTokens(model.contextLength),
  ].filter(Boolean);

  return (
    <div className="group flex items-center gap-2.5 border-b border-border/20 px-3 py-1.5 last:border-0 hover:bg-muted/30">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
        <Checkbox
          checked={isActive}
          onCheckedChange={(checked) => activateModel(ref, checked === true)}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium">{model.name}</span>
          {details.length > 0 && (
            <span className="block truncate text-[10px] text-muted-foreground">
              {details.join(" · ")}
            </span>
          )}
        </span>
      </label>
      {isDefault ? (
        <Badge className="text-[10px]">Default</Badge>
      ) : (
        <Button
          variant="ghost"
          size="xs"
          className={cn(
            "h-6 text-[11px] text-muted-foreground",
            !isActive && "opacity-0 focus-visible:opacity-100 group-hover:opacity-100",
          )}
          onClick={() => makeDefault(ref)}
        >
          Set default
        </Button>
      )}
    </div>
  );
}
