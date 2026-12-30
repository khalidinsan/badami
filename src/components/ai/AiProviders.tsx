import { useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Bot, Pencil, Plus, Trash2, Wifi } from "lucide-react";
import { Notice } from "@/components/settings/Notice";
import { IconPlate, SaveMark, SettingsSection } from "@/components/settings/SettingsSection";
import { useSaved } from "@/components/settings/useSaved";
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
import { EmptyState } from "@/components/ui/view-state";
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
import { useSettingsStore } from "@/stores/settingsStore";

/** Add, edit, and delete AI providers. */
export function AiProviders() {
  const { getSetting } = useSettingsStore();
  const { providers, activeModels } = getAiConfig(getSetting);
  const [editing, setEditing] = useState<AiProvider | "new" | null>(null);
  const { saved, markSaved } = useSaved();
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
    <SettingsSection
      title="AI providers"
      icon={Bot}
      desc="Services Badami can chat with. Keys stay on this device."
      actions={
        <>
          <SaveMark saved={saved} />
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus />
            Add provider
          </Button>
        </>
      }
    >
      {providers.length === 0 ? (
        <EmptyState
          compact
          icon={Bot}
          title="No providers yet"
          description="Add one to start using AI."
        />
      ) : (
        <ul className="space-y-1">
          <AnimatePresence initial={false}>
            {providers.map((provider) => {
              const problem = providerProblem(provider);
              const count = activeCount(provider.id);
              return (
                <motion.li
                  key={provider.id}
                  layout
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  className="flex items-center gap-3 py-1.5"
                >
                  <IconPlate icon={Bot} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{provider.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {problem ? (
                        <span className="text-danger-ink">{problem}</span>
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
                    size="icon-sm"
                    onClick={() => setEditing(provider)}
                    aria-label={`Edit ${provider.name}`}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="hover:bg-danger-soft hover:text-danger-ink"
                    onClick={() => handleDelete(provider)}
                    aria-label={`Delete ${provider.name}`}
                  >
                    <Trash2 />
                  </Button>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}

      {editing && (
        <ProviderDialog
          provider={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={markSaved}
        />
      )}
    </SettingsSection>
  );
}

function ProviderDialog({
  provider,
  onClose,
  onSaved,
}: {
  provider: AiProvider | null;
  onClose: () => void;
  onSaved: () => void;
}) {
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
  const [result, setResult] = useState<{ ok: boolean; title: string; message: string } | null>(null);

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
      setResult({
        ok: true,
        title: "It works",
        message: `${length} model${length !== 1 ? "s" : ""} found.`,
      });
    } catch (err) {
      if (tested !== version.current) return;
      setResult({ ok: false, title: "The connection didn't work", message: errorText(err) });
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
      onSaved();
      onClose();
    } catch (err) {
      setResult({ ok: false, title: "Couldn't save the provider", message: errorText(err) });
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{provider ? "Edit provider" : "Add provider"}</DialogTitle>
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
            <Label htmlFor="ai-api-key">API key{type === "custom" && " (optional)"}</Label>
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
                <a
                  href={keyUrl}
                  className="font-semibold text-blue-ink hover:underline"
                  target="_blank"
                  rel="noreferrer"
                >
                  {keyUrl.replace("https://", "")}
                </a>
              </p>
            )}
          </div>

          {result && (
            <Notice tone={result.ok ? "success" : "danger"} title={result.title}>
              {result.message}
            </Notice>
          )}
          {problem && <p className="text-xs text-muted-foreground">{problem}</p>}

          <DialogFooter className="sm:justify-between">
            <Button
              type="button"
              variant="outline"
              onClick={handleTest}
              loading={testing}
              disabled={saving || !!problem}
            >
              <Wifi />
              {testing ? "Testing" : "Test connection"}
            </Button>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
                Cancel
              </Button>
              <Button type="submit" loading={saving} disabled={!!problem}>
                {saving ? "Saving" : provider ? "Save" : "Add provider"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
