import { KeyRound } from "lucide-react";
import { confirmAction } from "@/lib/confirm";
import { errorText } from "@/lib/errors";
import { useCredentialStore } from "@/stores/credentialStore";

export function isDeviceKeyMissing(err: unknown): boolean {
  return errorText(err) === "DEVICE_KEY_MISSING";
}

/** Ask to go on without the secrets that need the lost key. False when cancelled. */
export async function confirmNewDeviceKey(): Promise<boolean> {
  const confirmed = await confirmAction({
    title: "Continue without the old secrets?",
    description:
      "Their key is gone from the keychain of this computer. They stay stored, but can't be read any more.",
    icon: KeyRound,
    confirmLabel: "Make a new key",
    destructive: true,
  });
  if (confirmed) await useCredentialStore.getState().replaceDeviceKey();
  return confirmed;
}

/** Run something that needs the device key. False when the user stopped at a lost key. */
export async function withDeviceKey(action: () => Promise<void>): Promise<boolean> {
  try {
    await action();
  } catch (err) {
    if (!isDeviceKeyMissing(err)) throw err;
    if (!(await confirmNewDeviceKey())) return false;
    await action();
  }
  return true;
}
