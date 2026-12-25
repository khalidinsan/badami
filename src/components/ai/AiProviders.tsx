import { useRef, useState } from "react";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AI_PROVIDER_TYPES,
  deleteProvider,
  getAiConfig,
  getConnection,
  parseModelRef,
  providerProblem,
  requestModels,
  saveProvider,
  type AiCompatibility,
  type AiProvider,
  type AiProviderType,
} from "@/lib/aiProviders";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settingsStore";

/** Add, edit, and delete AI providers. */
export function AiProviders() {
  const { getSetting } = useSettingsStore();
  const { providers, activeModels } = getAiConfig(getSetting);
  const [editing, setEditing] = useState<AiProvider | "new" | null>(null);
  const activeCount = (id: string) =>
    activeModels.filter((ref) => parseModelRef(ref).providerId === id).length;

  // The provider leaves the list at once, and comes back if deleting fails.
  const remove = async (provider: AiProvider) => {
    try {
      await deleteProvider(provider.id);
    } catch (err) {
      toastError(`Couldn't delete ${provider.name}`, err, () => void remove(provider));
    }
  };

  const handleDelete = async (provider: AiProvider) => {
    const confirmed = await confirmAction({
      title: `Delete ${provider.name}?`,
      description:
        "This removes its API key and takes its models out of the model picker. Your chats are kept.",
      confirmLabel: "Delete provider",
      destructive: true,
    });
    if (confirmed) await remove(provider);
  };

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          Services Badami can chat with. Keys stay on this device.
        </p>
        <Button size="sm" className="h-8 shrink-0 gap-1.5 text-xs" onClick={() => setEditing("new")}>
          <Plus className="h-3.5 w-3.5" />
          Add Provider
        </Button>
      </div>

      {providers.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/60 px-3 py-6 text-center text-xs text-muted-foreground">
          No providers yet. Add one to start using AI.
        </p>
      ) : (
        <ul className="divide-y divide-border/40 rounded-lg border border-border/60">
          {providers.map((provider) => {
            const problem = providerProblem(provider);
            const count = activeCount(provider.id);
            return (
              <li key={provider.id} className="flex items-center gap-2 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{provider.name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {problem ? (
                      <span className="text-destructive">{problem}</span>
                    ) : (
                      [
                        provider.type === "custom"
                          ? getConnection(provider).baseUrl
                          : AI_PROVIDER_TYPES[provider.type].label,
                        `${count} active model${count !== 1 ? "s" : ""}`,
                      ]
                        .filter((part) => part !== provider.name)
                        .join(" · ")
                    )}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => setEditing(provider)}
                  aria-label={`Edit ${provider.name}`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 hover:text-destructive"
                  onClick={() => handleDelete(provider)}
                  aria-label={`Delete ${provider.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {editing && (
        <ProviderDialog
          provider={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function ProviderDialog({ provider, onClose }: { provider: AiProvider | null; onClose: () => void }) {
  const [type, setType] = useState<AiProviderType>(provider?.type ?? "openai");
  const [name, setName] = useState(provider?.name ?? "");
  const [apiKey, setApiKey] = useState(provider?.apiKey ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [compatibility, setCompatibility] = useState<AiCompatibility>(
    provider?.compatibility ?? "openai",
  );
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  // Changes with every edit, so a test never reports on values that are gone.
  const version = useRef(0);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const { label, keyPlaceholder, keyUrl } = AI_PROVIDER_TYPES[type];
  const draft = {
    type,
    name: name.trim() || label,
    apiKey: apiKey.trim(),
    baseUrl: type === "custom" ? baseUrl.trim() : "",
    compatibility,
  };
  const problem = providerProblem(draft);

  const handleEdit = () => {
    version.current++;
    setTesting(false);
    setResult(null);
  };

  const handleTest = async () => {
    const tested = ++version.current;
    setTesting(true);
    setResult(null);
    try {
      const { length } = await requestModels(draft);
      if (tested !== version.current) return;
      setResult({ ok: true, message: `Connected. ${length} model${length !== 1 ? "s" : ""} found.` });
    } catch (err) {
      if (tested !== version.current) return;
      setResult({ ok: false, message: errorText(err) });
    } finally {
      if (tested === version.current) setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problem || saving) return;
    handleEdit(); // a running test no longer matters
    setSaving(true);
    try {
      await saveProvider({ ...draft, id: provider?.id });
      onClose();
    } catch (err) {
      setResult({ ok: false, message: `Couldn't save the provider: ${errorText(err)}` });
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{provider ? "Edit Provider" : "Add Provider"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSave} onChange={handleEdit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ai-type">Provider</Label>
            <Select
              value={type}
              onValueChange={(v) => {
                setType(v as AiProviderType);
                handleEdit();
              }}
            >
              <SelectTrigger id="ai-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(AI_PROVIDER_TYPES).map(([value, info]) => (
                  <SelectItem key={value} value={value}>
                    {info.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ai-name">Name</Label>
            <Input
              id="ai-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={label}
            />
          </div>

          {type === "custom" && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="ai-base-url">Base URL</Label>
                <Input
                  id="ai-base-url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="http://localhost:11434/v1"
                  className="font-mono text-xs"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                />
                {!problem && (
                  <p className="break-all text-xs text-muted-foreground">
                    Requests go to {getConnection(draft).baseUrl}
                    {compatibility === "anthropic" ? "/messages" : "/chat/completions"}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ai-compatibility">Compatibility</Label>
                <Select
                  value={compatibility}
                  onValueChange={(v) => {
                    setCompatibility(v as AiCompatibility);
                    handleEdit();
                  }}
                >
                  <SelectTrigger id="ai-compatibility" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="openai">OpenAI compatible</SelectItem>
                    <SelectItem value="anthropic">Anthropic compatible</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="ai-api-key">API Key{type === "custom" && " (optional)"}</Label>
            <Input
              id="ai-api-key"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={keyPlaceholder}
              className="font-mono text-xs"
              autoComplete="off"
            />
            {keyUrl && (
              <p className="text-xs text-muted-foreground">
                Get your key from{" "}
                <a href={keyUrl} className="text-primary underline" target="_blank" rel="noreferrer">
                  {keyUrl.replace("https://", "")}
                </a>
              </p>
            )}
          </div>

          {result && (
            <p
              role="status"
              className={cn(
                "break-words text-xs",
                result.ok ? "text-green-600 dark:text-green-400" : "text-destructive",
              )}
            >
              {result.message}
            </p>
          )}

          <DialogFooter className="sm:justify-between">
            <Button
              type="button"
              variant="outline"
              onClick={handleTest}
              disabled={testing || saving || !!problem}
              title={problem ?? undefined}
            >
              {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Test Connection
            </Button>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving || !!problem} title={problem ?? undefined}>
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {provider ? "Save" : "Add Provider"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
