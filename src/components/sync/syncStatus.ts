import {
  Cloud,
  CloudAlert,
  CloudCheck,
  CloudOff,
  Loader2,
  Lock,
  type LucideIcon,
} from "lucide-react";
import { useSyncStore, type SyncStatus } from "@/stores/syncStore";

interface StatusLook {
  label: string;
  icon: LucideIcon;
  dot: string;
  /** Colour of the icon */
  ink: string;
}

const LOOKS: Record<SyncStatus, StatusLook> = {
  disabled: { label: "Off", icon: CloudOff, dot: "bg-muted-foreground", ink: "text-muted-foreground" },
  pending: { label: "Not synced yet", icon: Cloud, dot: "bg-warning", ink: "text-warning-ink" },
  syncing: { label: "Syncing...", icon: Loader2, dot: "bg-primary", ink: "text-blue-ink" },
  synced: { label: "Synced", icon: CloudCheck, dot: "bg-success", ink: "text-success-ink" },
  offline: { label: "Offline", icon: CloudOff, dot: "bg-muted-foreground", ink: "text-muted-foreground" },
  error: { label: "Sync needs attention", icon: CloudAlert, dot: "bg-danger", ink: "text-danger-ink" },
};
const READ_ONLY: StatusLook = {
  label: "Old copy, read-only",
  icon: Lock,
  dot: "bg-danger",
  ink: "text-danger-ink",
};

export function useSyncLook(): StatusLook {
  const status = useSyncStore((s) => (s.enabled ? s.status : "disabled"));
  const readOnly = useSyncStore((s) => s.read_only);
  return readOnly && status !== "syncing" ? READ_ONLY : LOOKS[status];
}
