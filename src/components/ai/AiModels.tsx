import { useEffect, useState } from "react";
import { Boxes, Plus, RefreshCw } from "lucide-react";
import { SaveMark, SettingsSection } from "@/components/settings/SettingsSection";
import { useSaved } from "@/components/settings/useSaved";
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
import { Spinner } from "@/components/ui/spinner";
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

/** Resolves to whether it was saved. */
function activateModel(ref: string, active: boolean): Promise<boolean> {
  return setModelActive(ref, active).then(
    () => true,
    (err) => {
      toastError("Couldn't update the active models", err, () => void activateModel(ref, active));
      return false;
    },
  );
}

/** Resolves to whether it was saved. */
function makeDefault(ref: string): Promise<boolean> {
  return setDefaultModel(ref).then(
    () => true,
    (err) => {
      toastError("Couldn't change the default model", err, () => void makeDefault(ref));
      return false;
    },
  );
}

/** Models of every provider together: tick to offer them in the pickers, choose a default. */
export function AiModels() {
  const { getSetting } = useSettingsStore();
  const { providers, activeModels, defaultModel } = getAiConfig(getSetting);
  const [lists, setLists] = useState<Record<string, ProviderModels>>({});
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const { saved, markSaved } = useSaved();
  const confirmSaved = async (saving: Promise<boolean>) => {
    if (await saving) markSaved();
  };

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
      <SettingsSection title="Models" icon={Boxes}>
        <p className="text-[13px] text-muted-foreground">Add a provider above to see its models.</p>
      </SettingsSection>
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
    <SettingsSection
      title="Models"
      icon={Boxes}
      desc="Tick a model to use it in AI Chat and the IDE agent. New chats start with the default."
      actions={<SaveMark saved={saved} />}
    >
      <div className="flex items-center gap-2">
        <Input
          placeholder="Search models, or type a model ID"
          aria-label="Search models, or type a model ID"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-8 min-w-0 flex-1 rounded-full text-[13px] md:text-[13px]"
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

      <div className="max-h-[420px] overflow-y-auto rounded-2xl bg-well">
        {groups.map(({ provider, list, matches, exists }) => {
          // Typing an ID offers to add it where it is not listed
          const canAdd =
            query !== "" && !query.includes(",") && !exists && (noMatches || shown.length === 1);
          if ((query || activeOnly) && matches.length === 0 && !canAdd) return null;
          return (
            <section key={provider.id} aria-label={provider.name}>
              <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-well px-4 py-1.5">
                <h3 className="min-w-0 truncate text-xs font-semibold">{provider.name}</h3>
                <span className="flex-1 text-[11px] text-muted-foreground">{matches.length}</span>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => load(provider, true)}
                  loading={list?.loading}
                  aria-label={`Fetch models from ${provider.name}`}
                >
                  <RefreshCw />
                  {list?.loading ? "Fetching" : "Fetch"}
                </Button>
              </div>
              {list?.error && (
                <p role="alert" className="px-4 py-2 text-xs break-words text-danger-ink">
                  Couldn't fetch the models. {list.error}
                </p>
              )}
              {matches.length === 0 && !canAdd && !list?.error && (
                <p className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
                  {list?.loading ? (
                    <>
                      <Spinner className="size-3.5" />
                      Loading models
                    </>
                  ) : (
                    "No models found. Type a model ID above to add one."
                  )}
                </p>
              )}
              {matches.slice(0, MAX_ROWS).map((model) => {
                const ref = modelRef(provider.id, model.id);
                return (
                  <ModelRow
                    key={model.id}
                    model={model}
                    isActive={activeModels.includes(ref)}
                    isDefault={ref === defaultModel}
                    onToggle={(active) => void confirmSaved(activateModel(ref, active))}
                    onMakeDefault={() => void confirmSaved(makeDefault(ref))}
                  />
                );
              })}
              {matches.length > MAX_ROWS && (
                <p className="px-4 py-2 text-[11px] text-muted-foreground">
                  {matches.length - MAX_ROWS} more. Search to narrow the list.
                </p>
              )}
              {canAdd && (
                <button
                  type="button"
                  onClick={() => {
                    void confirmSaved(activateModel(modelRef(provider.id, query), true));
                    setSearch("");
                  }}
                  className="flex w-full items-center gap-1.5 px-4 py-2 text-left text-xs font-semibold text-blue-ink hover:bg-track"
                >
                  <Plus className="size-3 shrink-0" />
                  <span className="truncate">Add "{query}"</span>
                </button>
              )}
            </section>
          );
        })}
        {activeOnly && noMatches && !query && (
          <p className="px-4 py-4 text-center text-xs text-muted-foreground">No active models yet.</p>
        )}
      </div>
    </SettingsSection>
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
  isActive,
  isDefault,
  onToggle,
  onMakeDefault,
}: {
  model: AiModel;
  isActive: boolean;
  isDefault: boolean;
  onToggle: (active: boolean) => void;
  onMakeDefault: () => void;
}) {
  const details = [
    model.name !== model.id && model.id,
    model.pricing &&
      `${formatPrice(model.pricing.prompt)} / ${formatPrice(model.pricing.completion)}`,
    model.contextLength && formatTokens(model.contextLength),
  ].filter(Boolean);

  return (
    <div className="group flex items-center gap-2.5 px-4 py-1.5 transition-colors hover:bg-track">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
        <Checkbox checked={isActive} onCheckedChange={(checked) => onToggle(checked === true)} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{model.name}</span>
          {details.length > 0 && (
            <span className="block truncate text-[11px] text-muted-foreground">
              {details.join(" · ")}
            </span>
          )}
        </span>
      </label>
      {isDefault ? (
        <Badge>Default</Badge>
      ) : (
        <Button
          variant="ghost"
          size="xs"
          className={cn(
            !isActive && "opacity-0 focus-visible:opacity-100 group-hover:opacity-100",
          )}
          onClick={onMakeDefault}
        >
          Set default
        </Button>
      )}
    </div>
  );
}
