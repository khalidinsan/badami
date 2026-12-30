import { copyText } from "@/lib/credentialSecret";
import { toastError } from "@/lib/errors";
import { useActivityStore } from "@/stores/activityStore";

/**
 * Copy a value and tell the user when the clipboard is cleared. `label` names
 * the value and is shown, so never pass the value itself. False when it failed.
 */
export async function copySecret(
  value: string | (() => Promise<string>),
  label: string,
  /** The button itself says that it worked */
  { quiet = false } = {},
): Promise<boolean> {
  try {
    await copyText(typeof value === "string" ? value : await value());
  } catch (err) {
    toastError(`Couldn't copy ${label}`, err);
    return false;
  }
  if (!quiet) {
    useActivityStore.getState().finishActivity("vault", {
      title: `Copied ${label}`,
      detail: "The clipboard clears in 30 seconds",
    });
  }
  return true;
}
