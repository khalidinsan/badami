import { invoke } from "@tauri-apps/api/core";
import { ShieldAlert } from "lucide-react";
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
      "The damaged parts go for good. That can be the password or the addresses. What stays can be from an older version of the item, so its addresses can be set to Never until you checked them. Look at the recovery copies first.",
    icon: ShieldAlert,
    confirmLabel: "Remove damaged parts",
    destructive: true,
  });
  if (!confirmed) return;
  try {
    const blocked = await invoke<boolean>("credential_repair", { id: item.id });
    emitDataChanged("credentials", item.id);
    if (blocked) {
      toast.warning("Item repaired, and its addresses are set to Never", {
        description: "They can be from an older version of the item. Edit it, and allow the ones that are right.",
      });
    } else toast.success("Item repaired", { description: "Check its password and addresses." });
  } catch (err) {
    toastError("Couldn't repair the item", err);
  }
}

export async function confirmPurge(items: CredentialRow[]): Promise<boolean> {
  const one = items.length === 1;
  return confirmAction({
    title: one ? `Delete “${itemName(items[0])}” for good?` : `Delete ${items.length} items for good?`,
    description: `All secrets and earlier passwords go too. Servers, databases, and requests that use ${one ? "it" : "them"} stop working. This can't be undone.`,
    confirmLabel: "Delete for good",
    cancelLabel: "Keep in the trash",
    destructive: true,
    run: () => useCredentialStore.getState().purgeCredentials(items.map((c) => c.id)),
    runningLabel: "Deleting",
    failedTitle: one ? "Couldn't delete the item" : "Couldn't delete the items",
  });
}

