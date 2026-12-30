import {
  Asterisk,
  Copy,
  ExternalLink,
  Eye,
  FolderInput,
  History,
  Link,
  Pencil,
  Star,
  Timer,
  Trash2,
  Undo2,
  User,
  Wrench,
} from "lucide-react";
import dayjs from "dayjs";
import type { MenuDef } from "@/components/ui/menu";
import { Plate } from "@/components/ui/plate";
import { openWebsite, websiteUrl } from "@/lib/openWebsite";
import { isMacOS } from "@/lib/platform";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialType } from "@/types/credential";
import type { CredentialRow } from "@/types/db";
import { copySecret } from "./copySecret";
import { TYPE_META } from "./credentialMeta";
import type { CredentialViews } from "./CredentialShell";
import { openVaultDialog } from "./credentialsView";
import { confirmPurge, confirmRepair, copyFromItem, mainSecretOf } from "./itemActions";
import { itemName } from "./itemFilter";

const mod = (key: string) => (isMacOS() ? `⌘${key}` : `Ctrl+${key}`);

/** One menu for an item: its row, its three dots, and the open item. Only what the item has. */
export function credentialMenu(credential: CredentialRow, views: CredentialViews, isOpen = false): MenuDef {
  const { id, username, urls, damaged, deleted_at, has_totp } = credential;
  const type = TYPE_META[credential.type as CredentialType];
  const { trashCredentials, restoreCredentials, setFavorite } = useCredentialStore.getState();
  const website = urls.find((u) => websiteUrl(u.url))?.url;
  const secret = credential.type === "env_vars" ? ".env" : mainSecretOf(credential.type)?.label.toLowerCase();
  const favorite = credential.favorite === 1;

  const header = {
    lead: <Plate icon={type.icon} tone={damaged ? "danger" : deleted_at ? "neutral" : "blue"} />,
    title: itemName(credential),
    subtitle: damaged
      ? "Damaged"
      : deleted_at
        ? `In the trash since ${dayjs(deleted_at).format("MMMM D")}`
        : [type.name, username].filter(Boolean).join(", "),
  };
  const details = !isOpen && {
    label: "View details",
    icon: Eye,
    keys: [isMacOS() ? "Return" : "Enter"],
    onSelect: () => views.view(id),
  };
  const history = { label: "Earlier passwords", icon: History, onSelect: () => views.history(credential) };
  const move = { label: "Move to a project", icon: FolderInput, onSelect: () => views.move([credential]) };
  const trash = {
    label: "Move to the trash",
    icon: Trash2,
    // The key is for the row in the list
    keys: isOpen ? undefined : "⌫",
    onSelect: () => void trashCredentials([id]),
  };

  if (deleted_at) {
    return {
      header,
      groups: [
        { items: [{ label: "Restore", icon: Undo2, onSelect: () => void restoreCredentials([id]) }, details, history] },
      ],
      danger: [{ label: "Delete for good", icon: Trash2, onSelect: () => void confirmPurge([credential]) }],
    };
  }
  if (damaged) {
    return {
      header,
      groups: [
        {
          items: [
            details,
            { label: "Recovery copies", icon: History, onSelect: () => openVaultDialog("backups") },
            { label: "Keep readable parts", icon: Wrench, onSelect: () => void confirmRepair(credential) },
          ],
        },
      ],
      danger: [trash],
    };
  }
  return {
    header,
    tiles: [
      { label: "Favorite", icon: Star, checked: favorite, onSelect: () => void setFavorite([id], !favorite) },
      { label: "Edit", icon: Pencil, onSelect: () => views.edit(credential) },
      !!website && { label: "Open site", icon: ExternalLink, onSelect: () => void openWebsite(website) },
    ],
    groups: [
      {
        items: [
          !!secret && {
            label: `Copy ${secret}`,
            icon: secret.includes("password") ? Asterisk : Copy,
            keys: mod("C"),
            onSelect: () => void copyFromItem(credential, "password"),
          },
          !!username && {
            label: "Copy username",
            icon: User,
            keys: mod("U"),
            onSelect: () => void copySecret(username, "username"),
          },
          has_totp === 1 && {
            label: "Copy one-time code",
            icon: Timer,
            keys: mod("T"),
            onSelect: () => void copyFromItem(credential, "code"),
          },
          !!website && { label: "Copy website", icon: Link, onSelect: () => void copySecret(website, "website") },
        ],
      },
      { items: [details, history, move] },
    ],
    danger: [trash],
  };
}
