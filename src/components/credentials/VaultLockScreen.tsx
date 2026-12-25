import { useState } from "react";
import { Lock, AlertCircle } from "lucide-react";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useVault, vaultErrorText } from "@/hooks/useVault";
import { useCredentialStore } from "@/stores/credentialStore";

export function VaultLockScreen() {
  const { vaultConfig } = useVault();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleUnlock = async () => {
    if (!password || loading) return;
    setError("");
    setLoading(true);
    try {
      // On success the gate replaces this screen
      await useCredentialStore.getState().unlockVault(password);
    } catch (err) {
      setError(vaultErrorText(err));
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full items-center justify-center p-6">
      <motion.form
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
        className="mx-auto w-full max-w-xs space-y-6 text-center"
        onSubmit={(e) => {
          e.preventDefault();
          handleUnlock();
        }}
      >
        <motion.div
          animate={error ? { x: [0, -6, 6, -4, 4, 0] } : { x: 0 }}
          transition={{ duration: 0.2 }}
          className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10"
        >
          <Lock className="h-7 w-7 text-primary" />
        </motion.div>
        <div>
          <h2 className="text-lg font-semibold">Vault locked</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Enter your master password to see your credentials
          </p>
        </div>
        <div className="space-y-3">
          <Input
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setError("");
            }}
            aria-label="Master password"
            aria-invalid={!!error}
            placeholder="Master password"
            className="h-9 text-sm"
            readOnly={loading}
            autoFocus
          />
          {vaultConfig?.password_hint && (
            <p className="text-[11px] text-muted-foreground">Hint: {vaultConfig.password_hint}</p>
          )}
          {error && (
            <p
              role="alert"
              className="flex items-center justify-center gap-1.5 text-xs text-destructive"
            >
              <AlertCircle className="h-3 w-3 shrink-0" />
              {error}
            </p>
          )}
          <Button type="submit" disabled={!password || loading} className="w-full" size="sm">
            {loading ? "Unlocking..." : "Unlock vault"}
          </Button>
        </div>
      </motion.form>
    </div>
  );
}
