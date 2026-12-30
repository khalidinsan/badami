import { useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { Bot, CircleAlert, Pencil, PlugZap, Plus, Trash2 } from "lucide-react";
import { IconPlate, SettingsSection } from "@/components/settings/SettingsSection";
import { useSaved } from "@/components/settings/useSaved";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Field, PasswordInput } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Collapse, ListRow, SavedMark, showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tip } from "@/components/ui/tooltip";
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
import { errorText } from "@/lib/errors";
import { useSettingsStore } from "@/stores/settingsStore";

/** Add, edit, and delete AI providers. */
export function AiProviders() {
  const { getSetting } = useSettingsStore();
  const { providers, activeModels } = getAiConfig(getSetting);
  const [editing, setEditing] = useState<AiProvider | "new" | null>(null);
  const { saved, markSaved } = useSaved();
  const activeCount = (id: string) =>
    activeModels.filter((ref) => parseModelRef(ref).providerId === id).length;

  const handleDelete = (provider: AiProvider) =>
    void confirmAction({
      title: `Delete “${provider.name}”?`,
      description: "Its API key goes too, and its models leave the model menu. Your chats stay.",
      icon: Bot,
      confirmLabel: "Delete provider",
      destructive: true,
      run: () => deleteProvider(provider.id),
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the provider",
    });

  return (
    <SettingsSection
      title="AI providers"
      desc="Keys stay on this computer"
      actions={
        <>
          <SavedMark saved={saved} />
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
        <ul>
          <AnimatePresence initial={false}>
            {providers.map((provider) => {
              const problem = providerProblem(provider);
              const count = activeCount(provider.id);
              return (
                <ListRow key={provider.id}>
                <li className="flex items-center gap-3 py-2">
                  <IconPlate icon={problem ? CircleAlert : Bot} tone={problem ? "danger" : "blue"} />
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
                          .join(", ")
                      )}
                    </p>
                  </div>
                  <Tip label="Edit">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setEditing(provider)}
                      aria-label={`Edit ${provider.name}`}
                    >
                      <Pencil />
                    </Button>
                  </Tip>
                  <Tip label="Delete">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="hover:bg-danger-soft hover:text-danger-ink"
                      onClick={() => handleDelete(provider)}
                      aria-label={`Delete ${provider.name}`}
                    >
                      <Trash2 />
                    </Button>
                  </Tip>
                </li>
                </ListRow>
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
  const form = useRef<HTMLFormElement>(null);
  /** Sent once too early: from then on the fields say what is missing */
  const [tried, setTried] = useState(false);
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

  /** False, with the reason at its field, while something is missing */
  const isComplete = () => {
    if (!problem) return true;
    setTried(true);
    requestAnimationFrame(() => showFirstError(form.current));
    return false;
  };

  const handleTest = async () => {
    if (!isComplete()) return;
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

  const handleSave = async () => {
    if (saving || !isComplete()) return;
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
      <DialogContent size="lg" stay>
        <DialogForm ref={form} onSubmit={() => void handleSave()} onChange={handleEdit}>
          <DialogHead
            lead={<AppTile name="ai" className="size-10" />}
            title={provider ? `Edit “${provider.name}”` : "Add a provider"}
            description="Keys stay on this computer and never sync."
          />
          <DialogBody className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Provider">
                {(c) => (
                  <Select
                    value={type}
                    onValueChange={(v) => {
                      setType(v as AiProviderType);
                      handleEdit();
                    }}
                  >
                    <SelectTrigger id={c.id} className="w-full">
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
                )}
              </Field>
              <Field label="Name" optional>
                {(c) => <Input {...c} value={name} onChange={(e) => setName(e.target.value)} placeholder={label} />}
              </Field>
            </div>

            <Collapse open={type === "custom"}>
              <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
                <Field
                  label="Address"
                  error={tried && type === "custom" ? problem : undefined}
                  hint={
                    problem ? undefined : (
                      <span className="break-all">
                        Requests go to {getConnection(draft).baseUrl}
                        {compatibility === "anthropic" ? "/messages" : "/chat/completions"}
                      </span>
                    )
                  }
                >
                  {(c) => (
                    <Input
                      {...c}
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder="http://localhost:11434/v1"
                      className="font-mono text-[13px]"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  )}
                </Field>
                <Field label="Works like">
                  {(c) => (
                    <Select
                      value={compatibility}
                      onValueChange={(v) => {
                        setCompatibility(v as AiCompatibility);
                        handleEdit();
                      }}
                    >
                      <SelectTrigger id={c.id} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="openai">OpenAI</SelectItem>
                        <SelectItem value="anthropic">Anthropic</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                </Field>
              </div>
            </Collapse>

            <Field
              label="API key"
              optional={type === "custom"}
              error={tried && type !== "custom" ? problem : undefined}
              hint={
                keyUrl && (
                  <>
                    Get your key from{" "}
                    <a href={keyUrl} className="font-semibold text-blue-ink hover:underline" target="_blank" rel="noreferrer">
                      {keyUrl.replace("https://", "")}
                    </a>
                  </>
                )
              }
            >
              {(c) => (
                <PasswordInput
                  {...c}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={type === "custom" ? "Leave empty if the server needs none" : keyPlaceholder}
                />
              )}
            </Field>

            <NoticeSlot>
              {result && (
                <Notice tone={result.ok ? "success" : "danger"} title={result.title}>
                  {result.message}
                </Notice>
              )}
            </NoticeSlot>
          </DialogBody>
          <DialogFoot
            left={
              <Button
                type="button"
                variant="ghost"
                className="text-blue-ink"
                onClick={() => void handleTest()}
                loading={testing}
                disabled={saving}
              >
                <PlugZap />
                {testing ? "Testing" : "Test connection"}
              </Button>
            }
          >
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {saving ? "Saving" : provider ? "Save changes" : "Add provider"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
