import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Download,
  ExternalLink,
  FolderInput,
  History,
  MoreHorizontal,
  Pencil,
  Star,
  Trash2,
  Undo2,
} from "lucide-react";
import { motion } from "framer-motion";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/ui/view-state";
import { decryptStored, envFileText, passwordStrength, type PasswordStrength } from "@/lib/credentialSecret";
import { CREDENTIAL_FIELD_SCHEMAS } from "@/lib/credentialTypes";
import { useShowing } from "@/lib/currentView";
import { toastError } from "@/lib/errors";
import { openWebsite, websiteUrl } from "@/lib/openWebsite";
import { readCredential, type StoredCredential } from "@/lib/vaultItems";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialEnvironment, CredentialType } from "@/types/credential";
import { ENVIRONMENT_LABELS } from "@/types/credential";
import type { CredentialRow } from "@/types/db";
import { CopyButton } from "./CopyButton";
import { ExpiryBadge } from "./ExpiryBadge";
import { SecretRow } from "./SecretRow";
import { TotpDisplay } from "./TotpDisplay";
import { MATCH_META, TYPE_META } from "./credentialMeta";
import { HistoryDialog } from "./HistoryDialog";
import { openVaultDialog } from "./credentialsView";
import { StrengthMeter } from "./StrengthMeter";
import { confirmPurge, confirmRepair, mainSecretOf, markUsed } from "./itemActions";
import { itemName, itemTags } from "./itemFilter";

dayjs.extend(relativeTime);

interface CredentialDetailProps {
  credential: CredentialRow;
  projectName?: string;
  /** For narrow pages, where the details replace the list */
  onBack: () => void;
  onEdit: (credential: CredentialRow) => void;
  onMove: (credentials: CredentialRow[]) => void;
}

interface Details extends StoredCredential {
  /** Decrypted values by row id. Null when a value can't be decrypted. */
  secrets: Map<string, string | null>;
}

async function loadDetails(credentialId: string): Promise<Details> {
  const stored = await readCredential(credentialId);
  if (!stored) throw new Error("The item no longer exists.");
  const { fields, envVars } = stored;
  const encrypted = [...fields.filter((f) => f.secret !== null), ...envVars];
  const secrets = await Promise.all(
    encrypted.map(
      async (row) => [row.id, await decryptStored(row.secret)] as const,
    ),
  );
  return { ...stored, secrets: new Map(secrets) };
}

export function CredentialDetail({
  credential,
  projectName,
  onBack,
  onEdit,
  onMove,
}: CredentialDetailProps) {
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latestLoad = useRef(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { trashCredentials, restoreCredentials, setFavorite } = useCredentialStore.getState();
  const name = itemName(credential);
  const inTrash = !!credential.deleted_at;
  useShowing({ kind: "credential", id: credential.id, title: name });

  const load = async () => {
    const current = ++latestLoad.current;
    try {
      const loaded = await loadDetails(credential.id);
      if (current !== latestLoad.current) return;
      setDetails(loaded);
      setError(null);
    } catch (err) {
      if (current !== latestLoad.current) return;
      setError(err);
      if (details) toastError("Couldn't refresh this item", err, load);
    }
  };
  useEffect(() => {
    load();
    return () => {
      latestLoad.current++;
    };
    // The store gives a new row after every change, also one from the browser
  }, [credential]);

  const exportEnv = async () => {
    try {
      const content = await envFileText(details!.envVars);
      const filePath = await save({
        defaultPath: env === "none" ? ".env" : `.env.${env}`,
        filters: [{ name: "Env", extensions: ["env", "txt"] }],
      });
      if (!filePath) return;
      await writeTextFile(filePath, content);
      toast.success("Exported the .env file", {
        description: "Its values are not encrypted. Delete it when you're done.",
      });
    } catch (err) {
      toastError("Couldn't export the .env file", err);
    }
  };

  const type = TYPE_META[credential.type as CredentialType];
  const env = (credential.environment ?? "none") as CredentialEnvironment;
  const Icon = type.icon;
  const tags = itemTags(credential);
  const favorite = credential.favorite === 1;
  const urlKey = CREDENTIAL_FIELD_SCHEMAS[credential.type as CredentialType].find((f) => f.mapTo === "url")?.key;
  const mainKey = mainSecretOf(credential.type)?.key;

  return (
    <>
      <div className="flex items-center gap-3 px-5 pt-5 pb-3">
        <Button
          variant="ghost"
          size="icon-sm"
          className="-ml-2 @3xl/vault:hidden"
          aria-label="Back to the list"
          title="Back to the list"
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue-soft text-blue-ink">
          <Icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-display text-xl leading-7 font-bold" title={name}>
            {name}
          </h2>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {type.name}
            {env !== "none" && (
              <Badge variant={env === "production" ? "almond" : "secondary"}>
                {ENVIRONMENT_LABELS[env]}
              </Badge>
            )}
          </div>
        </div>
        {!inTrash && (
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Favorite"
              aria-pressed={favorite}
              title={favorite ? "Take out of the favorites" : "Add to the favorites"}
              onClick={() => void setFavorite([credential.id], !favorite)}
            >
              <Star className={cn(favorite && "fill-almond text-almond-ink")} />
            </Button>
            {!credential.damaged && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Edit"
                title="Edit"
                onClick={() => onEdit(credential)}
              >
                <Pencil />
              </Button>
            )}
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="More actions" title="More actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setHistoryOpen(true)}>
              <History />
              Earlier passwords
            </DropdownMenuItem>
            {inTrash ? (
              <>
                <DropdownMenuItem onClick={() => void restoreCredentials([credential.id])}>
                  <Undo2 />
                  Restore
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onClick={() => void confirmPurge([credential])}>
                  <Trash2 />
                  Delete for good
                </DropdownMenuItem>
              </>
            ) : (
              <>
                <DropdownMenuItem onClick={() => onMove([credential])}>
                  <FolderInput />
                  Move to a project
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => void trashCredentials([credential.id])}
                >
                  <Trash2 />
                  Move to the trash
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {inTrash && (
        <div className="mx-5 mb-3 flex flex-wrap items-center gap-2 rounded-2xl bg-warning-soft py-2 pr-2 pl-3.5 text-[13px] text-warning-ink">
          <p className="min-w-40 flex-1">
            In the trash since {dayjs(credential.deleted_at).format("MMM D")}. It is deleted for good after 30
            days, unless something in Badami still uses it.
          </p>
          <Button size="sm" variant="outline" onClick={() => void restoreCredentials([credential.id])}>
            <Undo2 />
            Restore
          </Button>
        </div>
      )}
      {credential.damaged && (
        <div role="alert" className="mx-5 mb-3 space-y-2.5 rounded-2xl bg-danger-soft px-3.5 py-3 text-[13px] text-danger-ink">
          <p>
            <strong className="font-semibold">This item is damaged.</strong> Something other than Badami changed
            its stored data, so it isn't shown, filled, or used anywhere. Nothing of it was overwritten. A
            recovery copy from before can bring it back.
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="outline" onClick={() => openVaultDialog("backups")}>
              <History />
              Recovery copies
            </Button>
            {!inTrash && (
              <Button size="sm" variant="outline" onClick={() => void confirmRepair(credential)}>
                Keep the readable parts
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-24">
        {credential.damaged ? null : !details ? (
          error !== null ? (
            <ErrorState title="Couldn't load this item" error={error} onRetry={load} />
          ) : (
            <div role="status" className="view-state-delayed space-y-2.5">
              <span className="sr-only">Decrypting</span>
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-14 rounded-2xl" />
              ))}
            </div>
          )
        ) : (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="space-y-2.5"
          >
            {credential.urls.map(({ url, match }) => (
              <div key={url} className="flex min-h-14 items-center gap-2 rounded-2xl bg-well py-2 pr-2 pl-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">Website</p>
                  <p className="text-sm break-all select-text">{url}</p>
                  <p className="text-xs text-muted-foreground">
                    {MATCH_META[match].text}
                    {/^http:\/\//i.test(url) && (
                      <span className="font-medium text-warning-ink">. Not encrypted (http)</span>
                    )}
                  </p>
                </div>
                {websiteUrl(url) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Open ${url}`}
                    title="Open website"
                    onClick={() => void openWebsite(url)}
                  >
                    <ExternalLink />
                  </Button>
                )}
                <CopyButton value={url} label="website" />
              </div>
            ))}

            {details.fields.map((field) => {
              if (field.field_key === urlKey && credential.urls.length > 0) return null;
              const secret = details.secrets.has(field.id);
              const value = secret
                ? (details.secrets.get(field.id) ?? null)
                : (field.plain_value ?? "");
              return (
                <SecretRow
                  key={field.id}
                  label={field.field_label}
                  value={value}
                  secret={secret}
                  onCopied={field.field_key === mainKey ? () => markUsed(credential.id) : undefined}
                  note={
                    secret && value && field.field_key.includes("password") && <Strength password={value} />
                  }
                />
              );
            })}

            {credential.type === "env_vars" && details.envVars.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1">
                  <h3 className="min-w-0 flex-1 font-display text-[17px] font-semibold">Variables</h3>
                  <CopyButton
                    value={() => envFileText(details.envVars)}
                    label=".env"
                    text="Copy .env"
                  />
                  <Button variant="ghost" size="sm" onClick={exportEnv}>
                    <Download />
                    Export
                  </Button>
                </div>
                {details.envVars.map((v) => (
                  <SecretRow
                    key={v.id}
                    label={v.var_key}
                    value={details.secrets.get(v.id) ?? null}
                    secret
                    mono
                  />
                ))}
              </div>
            )}

            {details.totp && <TotpDisplay totp={details.totp} />}

            {credential.expires_at && (
              <div className="flex min-h-14 items-center gap-2 rounded-2xl bg-well px-3.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">Expires on</p>
                  <p className="text-sm">{dayjs(credential.expires_at).format("MMM D, YYYY")}</p>
                </div>
                <ExpiryBadge expiresAt={credential.expires_at} />
              </div>
            )}

            {credential.notes && (
              <div className="rounded-2xl bg-well px-3.5 py-2.5">
                <p className="text-xs text-muted-foreground">Notes</p>
                <p className="text-sm break-words whitespace-pre-wrap select-text">{credential.notes}</p>
              </div>
            )}

            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {tags.map((tag) => (
                  <Badge key={tag} variant="secondary">
                    {tag}
                  </Badge>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
              {projectName && (
                <span className="flex items-center gap-2">
                  Project <Badge>{projectName}</Badge>
                </span>
              )}
              <span>
                Added {dayjs(credential.created_at).fromNow()}, edited{" "}
                {dayjs(credential.updated_at).fromNow()},{" "}
                {credential.last_used_at ? `used ${dayjs(credential.last_used_at).fromNow()}` : "not used yet"}
              </span>
            </div>
          </motion.div>
        )}
      </div>
      {historyOpen && <HistoryDialog credential={credential} onClose={() => setHistoryOpen(false)} />}
    </>
  );
}

function Strength({ password }: { password: string }) {
  const [strength, setStrength] = useState<PasswordStrength | null>(null);
  useEffect(() => {
    let cancelled = false;
    setStrength(null);
    passwordStrength(password).then(
      (result) => {
        if (!cancelled) setStrength(result);
      },
      (err) => console.error("Couldn't check the strength", err),
    );
    return () => {
      cancelled = true;
    };
  }, [password]);
  return (
    <div className="mt-1 min-h-4">
      {strength && <StrengthMeter score={strength.score} />}
    </div>
  );
}
