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
    <div
      className={cn(
        "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl pr-1 pl-3 text-[13px]",
        missing ? "bg-danger-soft" : "bg-blue-soft",
      )}
    >
      <Lock className={cn("size-4 shrink-0", missing ? "text-danger-ink" : "text-blue-ink")} aria-hidden />
      <span className={cn("min-w-0 flex-1 truncate text-ink-2", missing && "text-danger-ink")}>
        {missing ? (
          "Linked credential not found"
        ) : locked ? (
          "Linked to a credential in the locked vault"
        ) : (
          <>
            <strong className="font-semibold text-blue-ink">{credential?.name ?? "Credential"}</strong>
            <span className="pl-2">
              {fieldLabel}, from Credentials{credential?.deleted_at && ", in the trash"}
            </span>
          </>
        )}
      </span>
      {locked && !missing && (
        <button
          type="button"
          className="shrink-0 rounded-md px-1.5 text-xs font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => void askUnlock("Unlock the vault to see which credential is linked.")}
        >
          Unlock
        </button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 rounded-lg text-xs"
        aria-label="Unlink credential"
        onClick={onUnlink}
      >
        <Unlink />
        Unlink
      </Button>
    </div>
  );
}
