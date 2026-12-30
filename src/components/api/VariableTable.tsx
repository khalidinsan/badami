import { useEffect, useRef } from "react";
import { AnimatePresence } from "framer-motion";
import { Braces, Check, Eye, KeyRound, Lock, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogFoot } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PasswordInput } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { MenuDef } from "@/components/ui/menu";
import { ListRow, showFirstError } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Switch } from "@/components/ui/switch";
import { EmptyState, LoadingState } from "@/components/ui/view-state";
import type { ApiVariable } from "@/db/queries/api";
import type { useVariableDraft } from "@/hooks/useVariableDraft";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { LinkedCredential } from "./LinkedCredential";

type Draft = ReturnType<typeof useVariableDraft>;

const GRID = "grid grid-cols-[44px_minmax(0,1fr)_minmax(0,1.6fr)_32px] items-center gap-2";

/** The variables of an environment or collection. */
export function VariableTable({
  title,
  draft,
  onLink,
}: {
  title: string;
  draft: Draft;
  /** Choose a credential for this variable */
  onLink: (variable: ApiVariable) => void;
}) {
  const { rows, loadError, saving } = draft;
  const root = useRef<HTMLDivElement>(null);
  const unnamed = draft.checked && !!rows?.some((row) => !row.var_key.trim());
  useEffect(() => {
    if (unnamed) showFirstError(root.current);
  }, [draft.checked]); // eslint-disable-line react-hooks/exhaustive-deps

  const menu = (v: ApiVariable) => (): MenuDef => ({
    groups: [
      {
        items: [
          v.is_secret
            ? {
                label: "Mark as plain",
                icon: Eye,
                sub: "Shows the value on screen",
                onSelect: () => draft.update(v.id, { is_secret: 0 }),
              }
            : {
                label: "Mark as secret",
                icon: Lock,
                sub: "Hides the value on screen",
                onSelect: () => draft.update(v.id, { is_secret: 1 }),
              },
          {
            label: "Use a credential",
            icon: KeyRound,
            sub: "Reads it from Credentials",
            onSelect: () => onLink(v),
          },
        ],
      },
    ],
    danger: [{ label: "Remove", icon: Trash2, onSelect: () => draft.remove(v.id) }],
  });

  const addButton = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="text-blue-ink hover:text-blue-ink"
      onClick={draft.add}
      disabled={!rows || saving}
    >
      <Plus />
      Add variable
    </Button>
  );

  return (
    <div ref={root} className="min-w-0">
      <div className="flex h-8 items-center justify-between gap-3">
        <p className="truncate text-[13px] font-semibold">{title}</p>
        {addButton}
      </div>
      <NoticeSlot className="pb-2">
        {draft.saveError !== null && (
          <Notice title="Couldn't save the variables">{errorText(draft.saveError)}</Notice>
        )}
      </NoticeSlot>
      {loadError ? (
        <Notice
          title="Couldn't load the variables"
          action={
            <Button size="sm" variant="outline" onClick={() => void draft.reload()}>
              Try again
            </Button>
          }
        >
          {errorText(loadError)}
        </Notice>
      ) : !rows ? (
        <LoadingState compact label="Loading variables" />
      ) : (
        <fieldset disabled={saving}>
          {rows.length > 0 && (
            <div className={cn(GRID, "pt-1 pb-1.5 text-xs font-medium text-muted-foreground")}>
              <span>Use</span>
              <span>Name</span>
              <span>Value</span>
            </div>
          )}
          <AnimatePresence initial={false}>
            {rows.map((v, index) => {
              const name = v.var_key || `variable ${index + 1}`;
              const missing = draft.checked && !v.var_key.trim();
              const value = {
                value: v.plain_value ?? "",
                onChange: (e: { target: { value: string } }) => draft.update(v.id, { plain_value: e.target.value }),
                placeholder: "Value",
                "aria-label": `Value of ${name}`,
                spellCheck: false,
              };
              return (
                <ListRow key={v.id}>
                  <div className={cn(GRID, "py-1")}>
                    <Switch
                      checked={v.enabled === 1}
                      onCheckedChange={(c) => draft.update(v.id, { enabled: c ? 1 : 0 })}
                      aria-label={`Use ${name}`}
                    />
                    <Input
                      value={v.var_key}
                      onChange={(e) => draft.update(v.id, { var_key: e.target.value })}
                      placeholder={missing ? "Name it, or remove it" : "name"}
                      aria-label={`Name of ${name}`}
                      aria-invalid={missing || undefined}
                      spellCheck={false}
                      autoComplete="off"
                      className="font-mono text-xs"
                    />
                    {v.credential_field ? (
                      <LinkedCredential
                        credentialId={v.credential_id}
                        field={v.credential_field}
                        onUnlink={() => draft.update(v.id, { credential_id: null, credential_field: null })}
                      />
                    ) : v.is_secret ? (
                      <PasswordInput {...value} className="font-mono text-xs" />
                    ) : (
                      <Input {...value} autoComplete="off" className="font-mono text-xs" />
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="text-muted-foreground data-[state=open]:bg-track"
                          aria-label={`More actions for ${name}`}
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" menu={menu(v)} />
                    </DropdownMenu>
                  </div>
                </ListRow>
              );
            })}
          </AnimatePresence>
          {rows.length === 0 && <EmptyState compact icon={Braces} title="No variables yet" action={addButton} />}
        </fieldset>
      )}
    </div>
  );
}

/** Only Close while nothing changed. */
export function VariableFoot({ draft, onLeave, onSaved }: { draft: Draft; onLeave: () => void; onSaved: () => void }) {
  return (
    <DialogFoot
      left={
        <span role="status" className="flex items-center gap-1.5 pl-2 text-xs text-ink-2">
          {draft.dirty ? (
            <>
              <span className="size-2 rounded-full bg-almond" />
              Not saved yet
            </>
          ) : (
            draft.rows && (
              <>
                <Check className="size-3.5 text-success-ink" />
                All saved
              </>
            )
          )}
        </span>
      }
    >
      {draft.dirty ? (
        <>
          <Button type="button" variant="ghost" onClick={onLeave} disabled={draft.saving}>
            Cancel
          </Button>
          <Button
            type="button"
            loading={draft.saving}
            onClick={async () => {
              if (await draft.save()) onSaved();
            }}
          >
            {draft.saving ? "Saving" : "Save changes"}
          </Button>
        </>
      ) : (
        <Button type="button" variant="secondary" onClick={onLeave}>
          Close
        </Button>
      )}
    </DialogFoot>
  );
}
