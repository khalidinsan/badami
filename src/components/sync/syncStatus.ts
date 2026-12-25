import {
  AlertCircle,
  Check,
  CloudOff,
  Loader2,
  Lock,
  RefreshCw,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { useSyncStore, type SyncStatus } from "@/stores/syncStore";

interface StatusLook {
  label: string;
  icon: LucideIcon;
  dot: string;
}

const LOOKS: Record<SyncStatus, StatusLook> = {
  disabled: { label: "Off", icon: CloudOff, dot: "bg-gray-400" },
  pending: { label: "Not synced yet", icon: RefreshCw, dot: "bg-yellow-500" },
  syncing: { label: "Syncing...", icon: Loader2, dot: "bg-blue-500" },
  synced: { label: "Synced", icon: Check, dot: "bg-green-500" },
  offline: { label: "Offline", icon: WifiOff, dot: "bg-gray-400" },
  error: { label: "Sync needs attention", icon: AlertCircle, dot: "bg-red-500" },
};
const READ_ONLY: StatusLook = { label: "Old copy, read-only", icon: Lock, dot: "bg-red-500" };

export function useSyncLook(): StatusLook {
  const status = useSyncStore((s) => (s.enabled ? s.status : "disabled"));
  const readOnly = useSyncStore((s) => s.read_only);
  return readOnly && status !== "syncing" ? READ_ONLY : LOOKS[status];
}
