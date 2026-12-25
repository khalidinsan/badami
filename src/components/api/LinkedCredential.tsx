import { useEffect } from "react";
import { Lock, Unlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CREDENTIAL_FIELD_SCHEMAS } from "@/lib/credentialTypes";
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
  const credential = useCredentialStore((s) => s.credentials.find((c) => c.id === credentialId));
  const loaded = useCredentialStore((s) => s.loaded);

  useEffect(() => {
    if (!loaded) void useCredentialStore.getState().loadAllCredentials();
  }, [loaded]);

  const missing = !credentialId || (loaded && !credential);
  const schema = credential && CREDENTIAL_FIELD_SCHEMAS[credential.type as CredentialType];
  const fieldLabel = schema?.find((f) => f.key === field)?.label ?? field;

  return (
    <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border/50 bg-muted/30 px-2">
      <Lock
        className={`h-3 w-3 shrink-0 ${missing ? "text-destructive" : "text-[#007AFF]"}`}
        aria-hidden
      />
      <span className={`truncate text-[11px] ${missing ? "text-destructive" : ""}`}>
        {missing ? (
          "Linked credential not found"
        ) : (
          <>
            Linked: <strong>{credential?.name ?? "credential"}</strong> → {fieldLabel}
          </>
        )}
      </span>
      <Button
        variant="ghost"
        size="icon"
        className="ml-auto h-5 w-5 shrink-0 text-muted-foreground"
        title="Unlink"
        aria-label="Unlink credential"
        onClick={onUnlink}
      >
        <Unlink className="h-3 w-3" />
      </Button>
    </div>
  );
}
