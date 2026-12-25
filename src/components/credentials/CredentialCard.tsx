import {
  Globe,
  Smartphone,
  Key,
  Database,
  Mail,
  CreditCard,
  Lock,
  Settings,
  Server,
  Pencil,
  Trash2,
  FolderKanban,
  Copy,
  MoreHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CopyButton } from "./CopyButton";
import { ExpiryBadge } from "./ExpiryBadge";
import { copyText } from "@/lib/credentialSecret";
import { toastError } from "@/lib/errors";
import type { CredentialRow } from "@/types/db";
import type { CredentialType, CredentialEnvironment } from "@/types/credential";
import {
  CREDENTIAL_TYPE_LABELS,
  ENVIRONMENT_LABELS,
  ENVIRONMENT_COLORS,
} from "@/types/credential";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

const ICON_MAP: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  Globe, Smartphone, Key, Database, Mail, CreditCard, Lock, Settings, Server,
};

const TYPE_ICON_NAMES: Record<CredentialType, string> = {
  web_login: "Globe",
  app_account: "Smartphone",
  api_key: "Key",
  database: "Database",
  email: "Mail",
  license: "CreditCard",
  secure_note: "Lock",
  env_vars: "Settings",
  server_access: "Server",
};

interface CredentialCardProps {
  credential: CredentialRow;
  projectName?: string | null;
  onEdit: (credential: CredentialRow) => void;
  onDelete: (credential: CredentialRow) => void;
  onOpen: (credential: CredentialRow) => void;
}

export function CredentialCard({
  credential,
  projectName,
  onEdit,
  onDelete,
  onOpen,
}: CredentialCardProps) {
  const type = credential.type as CredentialType;
  const env = (credential.environment ?? "none") as CredentialEnvironment;
  const iconName = TYPE_ICON_NAMES[type] ?? "Key";
  const Icon = ICON_MAP[iconName] ?? Key;
  const envColor = ENVIRONMENT_COLORS[env];

  const copy = async (value: string, label: string) => {
    try {
      await copyText(value);
      toast.success(`Copied ${label}`);
    } catch (err) {
      toastError(`Couldn't copy ${label}`, err);
    }
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="group relative rounded-xl border border-border/60 bg-card p-4 transition-all hover:border-border hover:shadow-sm">
          {/* Header */}
          <div className="mb-2 flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{ backgroundColor: `${envColor}15` }}
              >
                <Icon className="h-4 w-4" style={{ color: envColor }} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold leading-tight">
                  {/* The ::after makes the whole card open the details */}
                  <button
                    type="button"
                    onClick={() => onOpen(credential)}
                    className="block w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
                  >
                    {credential.name}
                  </button>
                </h3>
                {credential.username && (
                  <p className="truncate text-xs text-muted-foreground">
                    {credential.username}
                  </p>
                )}
              </div>
            </div>
            {/* Above the card's own hit area */}
            <div className="relative z-10 flex shrink-0 items-center">
              {credential.username && (
                <CopyButton
                  onCopy={() => copyText(credential.username!)}
                  label="username"
                  className="opacity-0 transition-opacity focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
                />
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={`More actions for ${credential.name}`}
                    className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => onEdit(credential)}>
                    <Pencil className="mr-2 h-3.5 w-3.5" />
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="text-destructive"
                    onClick={() => onDelete(credential)}
                  >
                    <Trash2 className="mr-2 h-3.5 w-3.5" />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {/* Meta */}
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="text-[10px] px-1.5 py-0">
              {CREDENTIAL_TYPE_LABELS[type]}
            </Badge>
            {env !== "none" && (
              <Badge
                variant="outline"
                className="text-[10px] px-1.5 py-0"
                style={{ borderColor: `${envColor}40`, color: envColor }}
              >
                {ENVIRONMENT_LABELS[env]}
              </Badge>
            )}
            {credential.has_totp === 1 && (
              <Badge variant="outline" className="text-[10px] px-1.5 py-0 gap-0.5">
                <Key className="h-2.5 w-2.5" />
                2FA
              </Badge>
            )}
            {projectName && (
              <Badge variant="outline" className="text-[10px] px-1.5 py-0 gap-1">
                <FolderKanban className="h-2.5 w-2.5" />
                {projectName}
              </Badge>
            )}
            {credential.expires_at && (
              <ExpiryBadge expiresAt={credential.expires_at} />
            )}
          </div>

          {/* Updated time */}
          <p className="mt-2 text-[11px] text-muted-foreground">
            Updated {dayjs(credential.updated_at).fromNow()}
          </p>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => onOpen(credential)}>
          View details
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onEdit(credential)}>
          <Pencil className="mr-2 h-3.5 w-3.5" />
          Edit
        </ContextMenuItem>
        {(credential.username || credential.url) && <ContextMenuSeparator />}
        {credential.username && (
          <ContextMenuItem onClick={() => copy(credential.username!, "username")}>
            <Copy className="mr-2 h-3.5 w-3.5" />
            Copy username
          </ContextMenuItem>
        )}
        {credential.url && (
          <ContextMenuItem onClick={() => copy(credential.url!, "URL")}>
            <Copy className="mr-2 h-3.5 w-3.5" />
            Copy URL
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem
          className="text-destructive"
          onClick={() => onDelete(credential)}
        >
          <Trash2 className="mr-2 h-3.5 w-3.5" />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
