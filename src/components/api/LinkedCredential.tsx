import { useEffect } from "react";
import { Lock, Unlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CREDENTIAL_FIELD_SCHEMAS } from "@/lib/credentialTypes";
import { useVault } from "@/hooks/useVault";
import { askUnlock } from "@/lib/vaultUnlock";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialType } from "@/types/credential";

interface LinkedCredentialProps {
  /** Null when the credential was deleted */
  credentialId: string | null;
  field: string;
  onUnlink: () => void;
}

/** Shown in place of an input whose value comes from a saved credential. */
export function LinkedCredential({ credentialId, field, onUnlink }: LinkedCredentialProps) {
  const locked = useVault().vaultStatus === "locked";
  // An item in the trash still works
  const credential = useCredentialStore((s) =>
    [...s.credentials, ...s.trash].find((c) => c.id === credentialId),
  );
  const loaded = useCredentialStore((s) => s.loaded);

  useEffect(() => {
    if (!loaded && !locked) void useCredentialStore.getState().loadAllCredentials();
  }, [loaded, locked]);

  const missing = !credentialId || (loaded && !credential);
  const schema = credential && CREDENTIAL_FIELD_SCHEMAS[credential.type as CredentialType];
  const fieldLabel = schema?.find((f) => f.key === field)?.label ?? field;

  return (
    <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-xl bg-track pr-1 pl-3">
      <Lock
        className={cn("size-3.5 shrink-0", missing ? "text-danger-ink" : "text-blue-ink")}
        aria-hidden
      />
      <span className={cn("truncate text-xs", missing && "text-danger-ink")}>
        {missing ? (
          "Linked credential not found"
        ) : locked ? (
          "Linked to a credential in the locked vault"
        ) : (
          <>
            Linked: <strong className="font-semibold">{credential?.name ?? "credential"}</strong>,{" "}
            {fieldLabel}
            {credential?.deleted_at && ", in the trash"}
          </>
        )}
      </span>
      {locked && !missing && (
        <button
          type="button"
          className="ml-auto shrink-0 rounded px-1 text-xs font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => void askUnlock("Unlock the vault to see which credential is linked.")}
        >
          Unlock
        </button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className="ml-auto text-muted-foreground"
        title="Unlink"
        aria-label="Unlink credential"
        onClick={onUnlink}
      >
        <Unlink />
      </Button>
    </div>
  );
}
