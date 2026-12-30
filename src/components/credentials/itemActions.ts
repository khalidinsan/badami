import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { confirmAction } from "@/lib/confirm";
import { envFileText, generateTotpCode } from "@/lib/credentialSecret";
import { readField } from "@/lib/credentialPatch";
import { CREDENTIAL_FIELD_SCHEMAS } from "@/lib/credentialTypes";
import { emitDataChanged } from "@/lib/dataEvents";
import { toastError } from "@/lib/errors";
import { readCredential } from "@/lib/vaultItems";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialType } from "@/types/credential";
import type { CredentialRow } from "@/types/db";
import { copySecret } from "./copySecret";
import { itemName } from "./itemFilter";

/** The date only orders the list and is shown in the details, so a failure isn't worth a message. */
export const markUsed = (id: string) =>
  void invoke("credential_mark_used", { id }).catch((err) => console.error("Couldn't note the use", err));

/** The secret that an item is for: its password, key, or note. */
export const mainSecretOf = (type: string) =>
  CREDENTIAL_FIELD_SCHEMAS[type as CredentialType].find((f) => f.sensitive);

/** Copy one thing of an item from its row or with a shortcut. Tells when there is nothing to copy. */
export async function copyFromItem(item: CredentialRow, what: "password" | "username" | "code") {
  if (item.damaged) {
    toast.error("This item can't be read, so nothing was copied");
    return;
  }
  const nothing = (name: string) => toast.info(`"${itemName(item)}" has no ${name}`);
  if (what === "username") {
    if (item.username) await copySecret(item.username, "username");
    else nothing("username");
    return;
  }
  if (what === "code" && item.has_totp !== 1) return nothing("one-time code");
  const secret = mainSecretOf(item.type);
  const label = what === "code" ? "one-time code" : item.type === "env_vars" ? ".env" : (secret?.label ?? "Password").toLowerCase();

  const copied = await copySecret(async () => {
    const stored = await readCredential(item.id);
    if (!stored) throw new Error("The item no longer exists.");
    if (what === "code") {
      if (!stored.totp) throw new Error("The item has no one-time code any more.");
      return (await generateTotpCode(stored.totp)).code;
    }
    if (item.type === "env_vars") return envFileText(stored.envVars);
    const row = stored.fields.find((f) => f.field_key === secret?.key);
    const value = row ? await readField(row) : "";
    if (value === null) throw new Error("It can't be decrypted on this computer.");
    if (!value) throw new Error("It is empty.");
    return value;
  }, label);
  if (copied) markUsed(item.id);
}

/** Go on with what can be trusted of a damaged item. */
export async function confirmRepair(item: CredentialRow): Promise<void> {
  const confirmed = await confirmAction({
    title: "Keep only the readable parts?",
    description:
      "Everything of this item that was changed from outside, or can't be decrypted, is removed for good. That can be its password or its addresses. Look at the recovery copies first if you need them.",
    confirmLabel: "Remove the damaged parts",
    destructive: true,
  });
  if (!confirmed) return;
  try {
    await invoke("credential_repair", { id: item.id });
    emitDataChanged("credentials", item.id);
    toast.success("Item repaired", { description: "Check its password and addresses." });
  } catch (err) {
    toastError("Couldn't repair the item", err);
  }
}

export async function confirmPurge(items: CredentialRow[]): Promise<boolean> {
  const one = items.length === 1;
  const confirmed = await confirmAction({
    title: one ? `Delete "${itemName(items[0])}" for good?` : `Delete ${items.length} items for good?`,
    description: `This deletes ${one ? "it" : "them"} with all secrets and old passwords. Servers, databases, and API requests linked to ${one ? "it" : "them"} stop working. You can't undo this.`,
    confirmLabel: "Delete for good",
    cancelLabel: "Keep in the trash",
    destructive: true,
  });
  if (confirmed) await useCredentialStore.getState().purgeCredentials(items.map((c) => c.id));
  return confirmed;
}

