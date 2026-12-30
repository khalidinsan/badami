import { create } from "zustand";
import { openTarget } from "@/lib/openTarget";
import type { ItemState } from "./itemFilter";

/** What the Credentials page shows. Outside the page, so that Settings can open the trash. */
export const useCredentialsView = create<{ page: "items" | "health"; state: ItemState }>(() => ({
  page: "items",
  state: "all",
}));

/** Shown by `VaultDialogs`, over any page. Locking the vault doesn't close them. */
export const useVaultDialog = create<{ open: "upgrade" | "backups" | null }>(() => ({ open: null }));

export const openVaultDialog = (open: "upgrade" | "backups") => useVaultDialog.setState({ open });

export function openTrash() {
  useCredentialsView.setState({ page: "items", state: "trash" });
  openTarget("/credentials");
}
