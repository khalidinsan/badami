import { useState } from "react";
import { Eye, EyeOff, Link2, Lock, Plus, Trash2, Variable } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import type { useVariableDraft } from "@/hooks/useVariableDraft";
import { CredentialPicker } from "./CredentialPicker";
import { LinkedCredential } from "./LinkedCredential";

interface VariableTableProps {
  title: string;
  draft: ReturnType<typeof useVariableDraft>;
  onClose: () => void;
}

/** The variables of an environment or collection, with Add, Save, and Cancel. */
export function VariableTable({ title, draft, onClose }: VariableTableProps) {
  const { rows, loadError, saving, dirty } = draft;
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  /** The variable that gets a credential */
  const [linkingId, setLinkingId] = useState<string | null>(null);

  const addButton = (
    <Button
      variant="secondary"
      size="sm"
      onClick={draft.add}
      disabled={!rows || saving}
    >
      <Plus />
      Add variable
    </Button>
  );

  return (
    <>
      <div className="flex items-center justify-between gap-3 px-5 pt-1 pb-3">
        <p className="truncate text-sm font-semibold">{title}</p>
        {addButton}
      </div>

      <ScrollArea className="h-[320px] flex-1 border-y border-border">
        {loadError ? (
          <ErrorState
            compact
            title="Couldn't load the variables"
            error={loadError}
            onRetry={() => void draft.reload()}
          />
        ) : !rows ? (
          <LoadingState compact label="Loading variables" />
        ) : rows.length === 0 ? (
          <EmptyState compact icon={Variable} title="No variables yet" action={addButton} />
        ) : (
          <fieldset disabled={saving} className="px-3 py-3">
            <div className="mb-1 grid grid-cols-[32px_1fr_1.5fr_auto] items-center gap-2 px-2 text-xs font-medium text-muted-foreground">
              <span>Use</span>
              <span className="px-1">Name</span>
              <span className="px-1">Value</span>
              <span className="w-[100px]" />
            </div>
            <div className="space-y-1">
              {rows.map((v, index) => {
                const name = v.var_key || `variable ${index + 1}`;
                return (
                  <div
                    key={v.id}
                    className="grid grid-cols-[32px_1fr_1.5fr_auto] items-center gap-2 rounded-xl px-2 py-1 transition-colors hover:bg-well"
                  >
                    <Switch
                      checked={v.enabled === 1}
                      onCheckedChange={(c) => draft.update(v.id, { enabled: c ? 1 : 0 })}
                      aria-label={`Use ${name}`}
                    />
                    <Input
                      value={v.var_key}
                      onChange={(e) => draft.update(v.id, { var_key: e.target.value })}
                      placeholder="VARIABLE_NAME"
                      aria-label={`Name of ${name}`}
                      className="h-8 font-mono md:text-xs"
                    />
                    {v.credential_field ? (
                      <LinkedCredential
                        credentialId={v.credential_id}
                        field={v.credential_field}
                        onUnlink={() =>
                          draft.update(v.id, { credential_id: null, credential_field: null })
                        }
                      />
                    ) : (
                      <div className="flex min-w-0 gap-1">
                        <Input
                          type={v.is_secret && !revealed[v.id] ? "password" : "text"}
                          value={v.plain_value ?? ""}
                          onChange={(e) => draft.update(v.id, { plain_value: e.target.value })}
                          placeholder="Value"
                          aria-label={`Value of ${name}`}
                          className="h-8 flex-1 md:text-xs"
                        />
                        {v.is_secret === 1 && (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${revealed[v.id] ? "Hide" : "Show"} value of ${name}`}
                            onClick={() =>
                              setRevealed((r) => ({ ...r, [v.id]: !r[v.id] }))
                            }
                          >
                            {revealed[v.id] ? (
                              <EyeOff className="size-3.5" />
                            ) : (
                              <Eye className="size-3.5" />
                            )}
                          </Button>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-0.5">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        title={v.is_secret ? "Mark as plain" : "Mark as secret"}
                        aria-label={`Mark ${name} as ${v.is_secret ? "plain" : "secret"}`}
                        onClick={() => draft.update(v.id, { is_secret: v.is_secret ? 0 : 1 })}
                      >
                        {v.is_secret ? (
                          <Lock className="size-3.5 text-almond-ink" />
                        ) : (
                          <Eye className="size-3.5 text-muted-foreground" />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        title="Use a saved credential"
                        aria-label={`Link ${name} to a credential`}
                        onClick={() => setLinkingId(v.id)}
                      >
                        <Link2 className="size-3.5 text-muted-foreground" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground hover:bg-danger-soft hover:text-danger-ink"
                        title="Remove"
                        aria-label={`Remove ${name}`}
                        onClick={() => draft.remove(v.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </fieldset>
        )}
      </ScrollArea>

      <div className="flex justify-end gap-2 px-5 py-3.5">
        <Button variant="ghost" onClick={onClose} disabled={saving}>
          {dirty ? "Discard" : "Close"}
        </Button>
        <Button
          loading={saving}
          disabled={!dirty}
          onClick={async () => {
            if (await draft.save()) onClose();
          }}
        >
          {saving ? "Saving" : dirty ? "Save changes" : "Nothing to save"}
        </Button>
      </div>

      <CredentialPicker
        open={linkingId !== null}
        onClose={() => setLinkingId(null)}
        onSelect={(credential, fieldKey) => {
          if (!linkingId) return;
          draft.update(linkingId, {
            credential_id: credential.id,
            credential_field: fieldKey,
            plain_value: null,
          });
        }}
      />
    </>
  );
}
