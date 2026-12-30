import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { UnlockFields } from "@/components/credentials/UnlockFields";
import { VaultFrame } from "@/components/credentials/VaultFrame";
import { errorText } from "@/lib/errors";
import { quickAccess } from "./api";

interface BiometricStatus {
  available: boolean;
  enabled: boolean;
}

/** Unlock the vault right in the small window. */
export function QuickUnlock({ hint, onUnlocked }: { hint: string | null; onUnlocked: () => void }) {
  /** Null until it is known: the form puts the focus where it belongs only once */
  const [touchId, setTouchId] = useState<boolean | null>(null);

  useEffect(() => {
    invoke<BiometricStatus>("vault_biometric_status").then(
      (status) => setTouchId(status.available && status.enabled),
      () => setTouchId(false),
    );
  }, []);

  const unlockWithTouchId = async () => {
    try {
      // The question of macOS takes the keyboard, which would close this window
      await quickAccess.hold(true);
      await invoke("vault_biometric_unlock");
      onUnlocked();
    } catch (err) {
      const text = errorText(err);
      if (text === "TOUCH_ID_OFF") setTouchId(false);
      throw text === "CANCELLED" ? "CANCELLED" : err;
    } finally {
      await quickAccess.hold(false).catch(() => {});
    }
  };

  const describe = (err: unknown) => {
    const text = errorText(err);
    if (text === "WRONG_PASSWORD") return "Wrong password. Try again.";
    if (text === "TOUCH_ID_OFF") return "Touch ID was turned off after a change. Enter your master password.";
    return text;
  };

  return (
    <div className="motion-page flex h-full items-center justify-center overflow-y-auto px-8 py-4">
      <VaultFrame small title="Your vault is locked" description="Unlock it to find your logins" className="w-full max-w-[340px]">
        <div className="mt-5 min-h-32 w-full">
          {touchId !== null && (
            <UnlockFields
              hint={hint}
              touchId={touchId}
              unlock={async (password) => {
                await invoke("vault_unlock", { password });
                onUnlocked();
              }}
              unlockWithTouchId={unlockWithTouchId}
              describe={describe}
            />
          )}
        </div>
      </VaultFrame>
    </div>
  );
}
