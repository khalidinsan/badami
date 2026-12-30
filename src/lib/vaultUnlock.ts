import { create } from "zustand";
import { useCredentialStore } from "@/stores/credentialStore";

interface UnlockRequest {
  /** What needs it, such as "Shop staging uses a password from the vault." */
  reason: string;
  answer: (opened: boolean) => void;
}

/** The question that `UnlockDialog` shows. */
export const useUnlockStore = create<{ request: UnlockRequest | null; hosts: number }>(() => ({
  request: null,
  hosts: 0,
}));

let waiting: Promise<boolean> | null = null;

/**
 * Let the user open the vault where they are. True once it is open, false when they
 * don't want to, or when this window can't ask.
 */
export function askUnlock(reason: string): Promise<boolean> {
  if (useCredentialStore.getState().vaultStatus === "unlocked") return Promise.resolve(true);
  if (useUnlockStore.getState().hosts === 0) return Promise.resolve(false);
  // Several connections can need it at once, and one answer is enough
  waiting ??= new Promise<boolean>((resolve) => {
    useUnlockStore.setState({
      request: {
        reason,
        answer: (opened) => {
          waiting = null;
          useUnlockStore.setState({ request: null });
          resolve(opened);
        },
      },
    });
  });
  return waiting;
}
