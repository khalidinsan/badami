import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVault } from "@/hooks/useVault";
import { askUnlock } from "@/lib/vaultUnlock";
import { openTarget } from "@/lib/openTarget";
import { cn } from "@/lib/utils";
import { useCredentialStore } from "@/stores/credentialStore";

/** Stands in for something from the vault while it is locked. Null when it is open. */
export function VaultLocked({
  text,
  reason = text,
  className,
}: {
  /** What is hidden, such as "Unlock the vault to choose a credential." */
  text: string;
  /** Said in the question itself */
  reason?: string;
  className?: string;
}) {
  const { vaultStatus } = useVault();
  const pending = useCredentialStore((s) => !!s.pendingChange && s.pendingChange.state !== "needs_password");
  if (!pending && (vaultStatus === "unlocked" || vaultStatus === "unknown")) return null;
  return (
    <div
      role="status"
      className={cn("flex items-center gap-2 rounded-xl bg-well py-1.5 pr-1.5 pl-3 text-[13px] text-ink-2", className)}
    >
      <Lock className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        {pending ? "The vault is closed until its last change is checked." : text}
      </span>
      <Button type="button" size="sm" variant="secondary" onClick={() => (pending ? openTarget("/credentials") : void askUnlock(reason))}>
        {pending ? "Check" : "Unlock"}
      </Button>
    </div>
  );
}
