import { useState, useEffect, useRef } from "react";
import {
  Globe,
  Smartphone,
  Key,
  Database,
  Mail,
  CreditCard,
  Lock,
  Settings,
  Server,
  ArrowLeft,
  Pencil,
  Trash2,
  ExternalLink,
  Download,
  Copy,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { SensitiveField } from "./SensitiveField";
import { CopyButton } from "./CopyButton";
import { ExpiryBadge } from "./ExpiryBadge";
import { TotpDisplay } from "./TotpDisplay";
import { confirmDeleteCredential } from "./deleteCredential";
import { ErrorState, LoadingState } from "@/components/ui/view-state";
import { copyText, decryptStored } from "@/lib/credentialSecret";
import { CREDENTIAL_FIELD_SCHEMAS } from "@/lib/credentialTypes";
import { useDataChanged } from "@/lib/dataEvents";
import { formatEnvFile } from "@/lib/envFile";
import { toastError } from "@/lib/errors";
import type { CredentialRow, CredentialFieldRow, CredentialTotpRow, CredentialEnvVarRow } from "@/types/db";
import type { CredentialType, CredentialEnvironment } from "@/types/credential";
import {
  CREDENTIAL_TYPE_LABELS,
  ENVIRONMENT_LABELS,
  ENVIRONMENT_COLORS,
} from "@/types/credential";
import * as credentialQueries from "@/db/queries/credentials";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { openInOS } from "@/lib/osOpen";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { toast } from "sonner";

dayjs.extend(relativeTime);

const ICON_MAP: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  Globe, Smartphone, Key, Database, Mail, CreditCard, Lock, Settings, Server,
};

const TYPE_ICON_NAMES: Record<CredentialType, string> = {
  web_login: "Globe",
  app_account: "Smartphone",
  api_key: "Key",
  database: "Database",
  email: "Mail",
  license: "CreditCard",
  secure_note: "Lock",
  env_vars: "Settings",
  server_access: "Server",
};

interface CredentialDetailProps {
  credential: CredentialRow;
  onBack: () => void;
  onEdit: (credential: CredentialRow) => void;
}

interface Details {
  fields: CredentialFieldRow[];
  envVars: CredentialEnvVarRow[];
  totp: CredentialTotpRow | undefined;
  /** Decrypted values by row id. Null when a value can't be decrypted. */
  secrets: Map<string, string | null>;
}

async function loadDetails(credentialId: string): Promise<Details> {
  const [fields, totp, envVars] = await Promise.all([
    credentialQueries.getFieldsByCredential(credentialId),
    credentialQueries.getTotpByCredential(credentialId),
    credentialQueries.getEnvVarsByCredential(credentialId),
  ]);
  const encrypted = [...fields.filter((f) => f.encrypted_value && f.iv), ...envVars];
  const secrets = await Promise.all(
    encrypted.map(
      async (row) => [row.id, await decryptStored(row.encrypted_value, row.iv)] as const,
    ),
  );
  return { fields, totp, envVars, secrets: new Map(secrets) };
}

/** Throws when a value can't be decrypted, so no file ends up with blanks. */
function envFileText({ envVars, secrets }: Details): string {
  const variables = envVars.map((v) => ({ key: v.var_key, value: secrets.get(v.id) ?? null }));
  const broken = variables.filter((v) => v.value === null).map((v) => v.key);
  if (broken.length > 0) throw new Error(`These values can't be decrypted: ${broken.join(", ")}`);
  return formatEnvFile(variables as { key: string; value: string }[]);
}

export function CredentialDetail({
  credential,
  onBack,
  onEdit,
}: CredentialDetailProps) {
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latestLoad = useRef(0);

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
      if (details) toastError("Couldn't refresh this credential", err, load);
    }
  };
  useEffect(() => {
    load();
    return () => {
      latestLoad.current++;
    };
  }, [credential.id]);
  useDataChanged(["credentials"], load);

  const copyEnv = async () => {
    try {
      await copyText(envFileText(details!));
      toast.success("Copied as .env", { description: "The clipboard is cleared in 30 seconds." });
    } catch (err) {
      toastError("Couldn't copy the variables", err);
    }
  };

  const exportEnv = async () => {
    try {
      const content = envFileText(details!);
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

  const type = credential.type as CredentialType;
  const env = (credential.environment ?? "none") as CredentialEnvironment;
  const envColor = ENVIRONMENT_COLORS[env];
  const iconName = TYPE_ICON_NAMES[type] ?? "Key";
  const Icon = ICON_MAP[iconName] ?? Key;

  const tags = credential.tags ? JSON.parse(credential.tags) as string[] : [];

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/40 px-6 py-4">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label="Back to the list"
            onClick={onBack}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div
            className="flex h-9 w-9 items-center justify-center rounded-lg"
            style={{ backgroundColor: `${envColor}15` }}
          >
            <Icon className="h-4.5 w-4.5" style={{ color: envColor }} />
          </div>
          <div>
            <h2 className="text-base font-semibold">{credential.name}</h2>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {CREDENTIAL_TYPE_LABELS[type]}
              </span>
              {env !== "none" && (
                <Badge
                  variant="outline"
                  className="text-[10px] px-1.5 py-0"
                  style={{ borderColor: `${envColor}40`, color: envColor }}
                >
                  {ENVIRONMENT_LABELS[env]}
                </Badge>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs"
            onClick={() => onEdit(credential)}
          >
            <Pencil className="h-3.5 w-3.5" />
            Edit
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-destructive"
            onClick={() => confirmDeleteCredential(credential)}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </Button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto px-6 py-4 space-y-4">
        {!details ? (
          error !== null ? (
            <ErrorState title="Couldn't load this credential" error={error} onRetry={load} />
          ) : (
            <LoadingState label="Decrypting..." />
          )
        ) : (
        <>
        {/* Fields */}
        {details.fields.map((field) => {
          const encrypted = details.secrets.has(field.id);
          const value = encrypted ? (details.secrets.get(field.id) ?? null) : (field.plain_value ?? "");
          return (
            <div key={field.id} className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                  {field.field_label}
                </span>
                <div className="flex items-center gap-0.5">
                  {field.field_key === "url" && value && (
                    <button
                      type="button"
                      aria-label="Open URL"
                      title="Open URL"
                      onClick={() =>
                        openInOS(value).catch((err) => toastError("Couldn't open the URL", err))
                      }
                      className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {value && (
                    <CopyButton onCopy={() => copyText(value)} label={field.field_label} />
                  )}
                </div>
              </div>
              {value === null ? (
                <p className="text-sm text-yellow-600">Can't decrypt this value</p>
              ) : !value ? (
                <p className="text-sm text-muted-foreground">Empty</p>
              ) : encrypted ? (
                <SensitiveField
                  name={field.field_label}
                  value={value}
                  multiline={
                    CREDENTIAL_FIELD_SCHEMAS[type].find((f) => f.key === field.field_key)
                      ?.inputType === "textarea"
                  }
                />
              ) : (
                <p className="break-all text-sm font-mono">{value}</p>
              )}
            </div>
          );
        })}

        {/* Env vars */}
        {credential.type === "env_vars" && details.envVars.length > 0 && (
          <>
            <Separator />
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Variables
                </h3>
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 text-[10px]"
                    onClick={copyEnv}
                  >
                    <Copy className="h-3 w-3" />
                    Copy .env
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 text-[10px]"
                    onClick={exportEnv}
                  >
                    <Download className="h-3 w-3" />
                    Export
                  </Button>
                </div>
              </div>
              {details.envVars.map((v) => {
                const value = details.secrets.get(v.id) ?? null;
                return (
                  <div
                    key={v.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border/40 px-3 py-2"
                  >
                    <span className="shrink-0 text-xs font-mono font-semibold text-primary">
                      {v.var_key}
                    </span>
                    {value === null ? (
                      <span className="text-xs text-yellow-600">Can't decrypt this value</span>
                    ) : value ? (
                      <>
                        <SensitiveField name={v.var_key} value={value} className="flex-1" />
                        <CopyButton onCopy={() => copyText(value)} label={v.var_key} />
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground">Empty</span>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* TOTP */}
        {details.totp && (
          <>
            <Separator />
            <TotpDisplay totp={details.totp} />
          </>
        )}

        {/* Tags */}
        {tags.length > 0 && (
          <>
            <Separator />
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag: string) => (
                <Badge key={tag} variant="secondary" className="text-[10px]">
                  {tag}
                </Badge>
              ))}
            </div>
          </>
        )}

        {/* Expiry */}
        {credential.expires_at && (
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground">Expires:</span>
            <ExpiryBadge expiresAt={credential.expires_at} />
            <span className="text-xs text-muted-foreground">
              {dayjs(credential.expires_at).format("MMM D, YYYY")}
            </span>
          </div>
        )}

        {/* Notes */}
        {credential.notes && (
          <>
            <Separator />
            <div className="space-y-1">
              <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                Notes
              </span>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                {credential.notes}
              </p>
            </div>
          </>
        )}

        {/* Meta */}
        <Separator />
        <div className="text-[11px] text-muted-foreground space-y-0.5">
          <p>Created {dayjs(credential.created_at).fromNow()}</p>
          <p>Updated {dayjs(credential.updated_at).fromNow()}</p>
        </div>
        </>
        )}
      </div>
    </div>
  );
}
