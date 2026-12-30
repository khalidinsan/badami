import { motion } from "framer-motion";
import { useCredentialStore } from "@/stores/credentialStore";
import { UnlockForm } from "./UnlockForm";
import { VaultFrame } from "./VaultFrame";

/** `opened` shows that the password was right, before the gate shows the vault. */
export function VaultLockScreen({ opened }: { opened: boolean }) {
  const count = useCredentialStore((s) => s.itemCount ?? 0);

  return (
    <div className="flex h-full overflow-y-auto p-6">
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 34 }}
        className="m-auto w-full max-w-[340px]"
      >
        <VaultFrame
          open={opened}
          title={opened ? "Welcome back" : "Your vault is locked"}
          description={
            opened
              ? "Opening your vault"
              : count > 0
                ? `${count} ${count === 1 ? "item" : "items"}, encrypted until you unlock`
                : "Enter your master password to open it"
          }
        >
          <motion.div
            animate={{ opacity: opened ? 0 : 1 }}
            transition={{ duration: 0.16 }}
            className="mt-6 w-full [@media(max-height:600px)]:mt-3"
          >
            <UnlockForm disabled={opened} />
          </motion.div>
        </VaultFrame>
      </motion.div>
    </div>
  );
}
