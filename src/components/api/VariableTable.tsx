import { useState } from "react";
import { Eye, EyeOff, Link2, Lock, Plus, Trash2, Variable } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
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
      variant="outline"
      size="sm"
      className="h-6 gap-1 text-[11px]"
      onClick={draft.add}
      disabled={!rows || saving}
    >
      <Plus className="h-3 w-3" />
      Add Variable
    </Button>
  );

  return (
    <>
      <div className="flex items-center justify-between border-b border-border/30 px-4 py-2">
        <p className="truncate text-xs font-medium">{title}</p>
        {addButton}
      </div>

      <ScrollArea className="h-[320px] flex-1">
        {loadError ? (
          <ErrorState
            compact
            title="Couldn't load the variables"
            error={loadError}
            onRetry={() => void draft.reload()}
          />
        ) : !rows ? (
          <LoadingState compact label="Loading variables..." />
        ) : rows.length === 0 ? (
          <EmptyState compact icon={Variable} title="No variables yet" action={addButton} />
        ) : (
          <fieldset disabled={saving} className="p-3">
            <div className="mb-1 grid grid-cols-[auto_1fr_1.5fr_auto] items-center gap-2 px-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              <span className="w-4" />
              <span>Key</span>
              <span>Value</span>
              <span className="w-[76px]" />
            </div>
            <div className="space-y-1">
              {rows.map((v, index) => {
                const name = v.var_key || `variable ${index + 1}`;
                return (
                  <div
                    key={v.id}
                    className="grid grid-cols-[auto_1fr_1.5fr_auto] items-center gap-2 rounded-md px-1 py-1 hover:bg-muted/30"
                  >
                    <Checkbox
                      checked={v.enabled === 1}
                      onCheckedChange={(c) => draft.update(v.id, { enabled: c ? 1 : 0 })}
                      aria-label={`Use ${name}`}
                      className="h-3.5 w-3.5"
                    />
                    <Input
                      value={v.var_key}
                      onChange={(e) => draft.update(v.id, { var_key: e.target.value })}
                      placeholder="VARIABLE_NAME"
                      aria-label={`Name of ${name}`}
                      className="h-7 font-mono text-[11px]"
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
                          className="h-7 flex-1 text-[11px]"
                        />
                        {v.is_secret === 1 && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            aria-label={`${revealed[v.id] ? "Hide" : "Show"} value of ${name}`}
                            onClick={() =>
                              setRevealed((r) => ({ ...r, [v.id]: !r[v.id] }))
                            }
                          >
                            {revealed[v.id] ? (
                              <EyeOff className="h-3 w-3" />
                            ) : (
                              <Eye className="h-3 w-3" />
                            )}
                          </Button>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-0.5">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        title={v.is_secret ? "Mark as plain" : "Mark as secret"}
                        aria-label={`Mark ${name} as ${v.is_secret ? "plain" : "secret"}`}
                        onClick={() => draft.update(v.id, { is_secret: v.is_secret ? 0 : 1 })}
                      >
                        {v.is_secret ? (
                          <Lock className="h-3 w-3 text-yellow-500" />
                        ) : (
                          <Eye className="h-3 w-3 text-muted-foreground" />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        title="Link from Credentials"
                        aria-label={`Link ${name} to a credential`}
                        onClick={() => setLinkingId(v.id)}
                      >
                        <Link2 className="h-3 w-3 text-muted-foreground" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-destructive"
                        title="Remove"
                        aria-label={`Remove ${name}`}
                        onClick={() => draft.remove(v.id)}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </fieldset>
        )}
      </ScrollArea>

      <div className="flex justify-end gap-2 border-t border-border/30 px-4 py-2">
        <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
          {dirty ? "Discard" : "Close"}
        </Button>
        <Button
          size="sm"
          disabled={!dirty || saving}
          onClick={async () => {
            if (await draft.save()) onClose();
          }}
        >
          {saving ? "Saving..." : "Save Changes"}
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
