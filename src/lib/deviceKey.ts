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
      "The key that this computer used for saved secrets is gone from its keychain. A new key will be made. Secrets saved with the old key stay stored, but can't be read any more.",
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
