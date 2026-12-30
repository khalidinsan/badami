import { useEffect, type ReactNode } from "react";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { LoadingState } from "@/components/ui/view-state";
import { useVault } from "@/hooks/useVault";
import { useUnlockStore } from "@/lib/vaultUnlock";
import { UnlockForm } from "./UnlockForm";
import { VaultFrame } from "./VaultFrame";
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
    request && (
      <UnlockQuestion
        title={request.reason.replace(/\.$/, "")}
        description="The vault is locked. Unlock it to go on."
        onClose={() => request.answer(false)}
        startWithTouchId
      />
    )
  );
}

/** The unlock form in a dialog. What needs the vault is the title. */
export function UnlockQuestion({
  title,
  description,
  onClose,
  startWithTouchId,
  notice,
}: {
  title: string;
  description: string;
  onClose: () => void;
  startWithTouchId?: boolean;
  notice?: ReactNode;
}) {
  const { vaultStatus } = useVault();
  const opened = vaultStatus === "unlocked";
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm" stay>
        <DialogBody className="px-7 pt-7 pb-4">
          <VaultFrame
            small
            open={opened}
            title={title}
            description={description}
            titleAs={DialogTitle}
            descriptionAs={DialogDescription}
          >
            <div className="mt-5 w-full">
              {vaultStatus === "error" ? (
                <VaultProblem />
              ) : vaultStatus === "unknown" ? (
                <LoadingState label="Opening the vault" compact />
              ) : (
                <UnlockForm startWithTouchId={startWithTouchId} disabled={opened} />
              )}
              {notice}
            </div>
          </VaultFrame>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
