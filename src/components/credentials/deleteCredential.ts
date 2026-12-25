import { confirmAction } from "@/lib/confirm";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialRow } from "@/types/db";

export async function confirmDeleteCredential({ id, name }: CredentialRow): Promise<void> {
  const confirmed = await confirmAction({
    title: `Delete "${name}"?`,
    description:
      "This deletes the credential with all its secrets. Servers, databases, and API requests linked to it will stop working. You can't undo this.",
    confirmLabel: "Delete credential",
    destructive: true,
  });
  if (confirmed) await useCredentialStore.getState().deleteCredential(id);
}
