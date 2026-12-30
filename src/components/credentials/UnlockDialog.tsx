import { useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LoadingState } from "@/components/ui/view-state";
import { useVault } from "@/hooks/useVault";
import { useUnlockStore } from "@/lib/vaultUnlock";
import { UnlockForm } from "./UnlockForm";
import { VaultProblem } from "./VaultGate";

/** Asks to unlock the vault for `askUnlock`. Mount once in each window. */
export function UnlockDialog() {
  const request = useUnlockStore((s) => s.request);
  const { vaultStatus } = useVault();

  useEffect(() => {
    useUnlockStore.setState((s) => ({ hosts: s.hosts + 1 }));
    return () => {
      useUnlockStore.setState((s) => ({ hosts: s.hosts - 1 }));
      useUnlockStore.getState().request?.answer(false);
    };
  }, []);

  useEffect(() => {
    if (request && vaultStatus === "unlocked") request.answer(true);
  }, [request, vaultStatus]);

  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && request?.answer(false)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Unlock the vault</DialogTitle>
          <DialogDescription>{request?.reason}</DialogDescription>
        </DialogHeader>
        {vaultStatus === "error" ? (
          <VaultProblem />
        ) : vaultStatus === "unknown" ? (
          <LoadingState label="Opening the vault" compact />
        ) : (
          <UnlockForm startWithTouchId disabled={vaultStatus === "unlocked"} />
        )}
      </DialogContent>
    </Dialog>
  );
}
