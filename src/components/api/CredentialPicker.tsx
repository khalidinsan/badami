import { useState, useEffect, useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArrowLeft, Search, Key, Lock, Globe, Database, Mail, Server, Smartphone, CreditCard, Settings } from "lucide-react";
import type { CredentialRow, CredentialFieldRow } from "@/types/db";
import { CREDENTIAL_FIELD_SCHEMAS } from "@/lib/credentialTypes";
import { toastError } from "@/lib/errors";
import { readCredential } from "@/lib/vaultItems";
import { useVault } from "@/hooks/useVault";
import { VaultLocked } from "@/components/credentials/VaultLocked";
import { useCredentialStore } from "@/stores/credentialStore";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import type { CredentialType } from "@/types/credential";

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  Globe,
  Smartphone,
  Key,
  Database,
  Mail,
  CreditCard,
  Lock,
  Settings,
  Server,
};

interface CredentialPickerProps {
  open: boolean;
  onClose: () => void;
  onSelect: (credential: CredentialRow, fieldKey: string, fieldLabel: string) => void;
}

export function CredentialPicker({ open, onClose, onSelect }: CredentialPickerProps) {
  const credentials = useCredentialStore((s) => s.credentials);
  const loaded = useCredentialStore((s) => s.loaded);
  const error = useCredentialStore((s) => s.error);
  const loadAllCredentials = useCredentialStore((s) => s.loadAllCredentials);
  const locked = !useVault().isOpen;
  const [search, setSearch] = useState("");
  const [selectedCredentialId, setSelectedCredentialId] = useState<string | null>(null);
  const [fields, setFields] = useState<CredentialFieldRow[]>([]);
  const latestId = useRef<string | null>(null);

  const selectCredential = async (id: string | null) => {
    latestId.current = id;
    setSelectedCredentialId(id);
    setFields([]);
    if (!id) return;
    try {
      const item = await readCredential(id);
      if (latestId.current === id) setFields(item?.fields ?? []);
    } catch (err) {
      if (latestId.current === id) toastError("Couldn't load the credential's fields", err);
    }
  };

  useEffect(() => {
    if (!open) return;
    setSearch("");
    void selectCredential(null);
    void loadAllCredentials();
  }, [open, loadAllCredentials]);

  const readable = credentials.filter((c) => !c.damaged);
  const filteredCredentials = search
    ? readable.filter(
        (c) =>
          c.name.toLowerCase().includes(search.toLowerCase()) ||
          (c.service_name ?? "").toLowerCase().includes(search.toLowerCase()),
      )
    : readable;

  const selectedCredential = credentials.find((c) => c.id === selectedCredentialId);

  // Get available fields from schema + actual fields
  const getPickableFields = () => {
    if (!selectedCredential) return [];
    const schema = CREDENTIAL_FIELD_SCHEMAS[selectedCredential.type as CredentialType] || [];
    const result: { key: string; label: string; fromSchema: boolean }[] = [];

    // Add schema-defined fields
    for (const s of schema) {
      result.push({ key: s.key, label: s.label, fromSchema: true });
    }

    // Add any actual DB fields that aren't in schema
    for (const f of fields) {
      if (!result.find((r) => r.key === f.field_key)) {
        result.push({ key: f.field_key, label: f.field_label, fromSchema: false });
      }
    }

    return result;
  };

  const getCredIcon = (iconName: string | undefined) => {
    const Icon = ICON_MAP[iconName ?? ""] ?? Key;
    return Icon;
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md gap-3 overflow-hidden p-0" aria-describedby={undefined}>
        <DialogHeader className="px-5 pt-5">
          <DialogTitle>Use a saved credential</DialogTitle>
        </DialogHeader>

        <div className="px-5">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Find a credential"
              aria-label="Search credentials"
              className="rounded-full pl-10 md:text-[13px]"
            />
          </div>
        </div>

        <div className="max-h-72 overflow-y-auto">
          <div className="space-y-0.5 px-3 pb-4">
            {locked ? (
              <VaultLocked text="Your credentials are locked." reason="Unlock the vault to choose a credential." />
            ) : !loaded && error ? (
              <ErrorState
                compact
                title="Couldn't load credentials"
                error={error}
                onRetry={() => void loadAllCredentials()}
              />
            ) : !loaded ? (
              <LoadingState compact label="Loading credentials" />
            ) : filteredCredentials.length === 0 ? (
              <EmptyState
                compact
                title={search ? `No credentials match "${search}"` : "No credentials yet"}
                description={search ? undefined : "Add one on the Credentials page first."}
              />
            ) : !selectedCredential ? (
              // Step 1: Pick a credential
              filteredCredentials.map((cred) => {
                const Icon = getCredIcon(
                  cred.type === "web_login" ? "Globe" :
                  cred.type === "api_key" ? "Key" :
                  cred.type === "database" ? "Database" :
                  cred.type === "email" ? "Mail" :
                  cred.type === "server_access" ? "Server" :
                  cred.type === "app_account" ? "Smartphone" :
                  cred.type === "license" ? "CreditCard" :
                  cred.type === "secure_note" ? "Lock" :
                  cred.type === "env_vars" ? "Settings" : "Key"
                );
                return (
                  <button
                    key={cred.id}
                    onClick={() => void selectCredential(cred.id)}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] transition-colors outline-none hover:bg-well focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{cred.name}</p>
                      {cred.service_name && (
                        <p className="truncate text-xs text-muted-foreground">{cred.service_name}</p>
                      )}
                    </div>
                    {cred.environment && cred.environment !== "none" && (
                      <Badge variant="secondary" className="capitalize">
                        {cred.environment}
                      </Badge>
                    )}
                  </button>
                );
              })
            ) : (
              // Step 2: Pick a field from selected credential
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="mb-1 text-blue-ink"
                  onClick={() => void selectCredential(null)}
                >
                  <ArrowLeft />
                  All credentials
                </Button>
                <p className="mb-1 px-3 text-xs text-muted-foreground">
                  Which part of "{selectedCredential.name}"?
                </p>
                {getPickableFields().map((field) => (
                  <button
                    key={field.key}
                    onClick={() => {
                      onSelect(selectedCredential, field.key, field.label);
                      onClose();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition-colors outline-none hover:bg-well focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Lock className="size-3.5 text-muted-foreground" />
                    <span>{field.label}</span>
                    <span className="ml-auto font-mono text-xs text-muted-foreground">{field.key}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
