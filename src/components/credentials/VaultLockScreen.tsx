import { motion } from "framer-motion";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCredentialStore } from "@/stores/credentialStore";
import { openVaultDialog } from "./credentialsView";
import { UnlockForm } from "./UnlockForm";
import { VaultFrame } from "./VaultFrame";

/** `closing`: it was locked just now, so the padlock closes. `opened` shows that the password was right, before the gate shows the vault. */
export function VaultLockScreen({
  opened,
  closing,
}: {
  opened: boolean;
  closing?: boolean;
}) {
  const count = useCredentialStore((s) => s.itemCount ?? 0);
  const pending = useCredentialStore((s) => s.pendingChange);
  const checks = pending?.state === "needs_password";

  return (
    <div className="flex h-full overflow-y-auto p-6">
      <div className="motion-page m-auto w-full max-w-[340px]">
        <VaultFrame
          open={opened}
          closing={closing}
          title={opened ? "Welcome back" : "Your vault is locked"}
          description={
            opened
              ? "Opening your vault"
              : checks
                ? "The last change of your vault is there. Enter the master password it has now, and Badami checks every item."
                : count > 0
                  ? `${count} ${count === 1 ? "item" : "items"}, locked until you enter your password`
                  : "Enter your master password to open it"
          }
        >
          <motion.div
            animate={{ opacity: opened ? 0 : 1 }}
            transition={{ duration: 0.16 }}
            className="mt-6 w-full [@media(max-height:600px)]:mt-3"
          >
            <UnlockForm disabled={opened} />
            {checks && !opened && (
              <div className="space-y-2 text-center text-xs text-muted-foreground">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openVaultDialog("backups")}
                >
                  <History />
                  Restore the copy from before
                </Button>
                <p>
                  Without the new password, you can go back. The copy opens with
                  the master password of that time.
                  {pending.backup?.password_hint &&
                    ` Its hint: ${pending.backup.password_hint}`}
                </p>
              </div>
            )}
          </motion.div>
        </VaultFrame>
      </div>
    </div>
  );
}
