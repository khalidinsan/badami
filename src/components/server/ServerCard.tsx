import { useEffect, useMemo, useRef } from "react";
import { Code2, FolderKanban, FolderOpen, MoreHorizontal, Pencil, Terminal, Trash2 } from "lucide-react";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import type { ServerCredentialRow } from "@/types/db";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import { ENVIRONMENT_LABELS, type ServerEnvironment } from "@/types/server";
import { confirmAction } from "@/lib/confirm";
import { cn } from "@/lib/utils";
import { mainSession, sessionLabel, sessionTone } from "./session/sessionStatus";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

export const SERVER_GRID = "grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))]";

const ENVIRONMENT_BADGES = {
  production: "destructive",
  staging: "warning",
  development: "success",
  other: "secondary",
} as const;

const AUTH_NAMES: Record<string, string> = {
  password: "password",
  pem_file: "key file",
  pem_saved: "saved key",
  pem_passphrase: "key and passphrase",
  credential: "credential",
};

interface ServerCardProps {
  server: ServerCredentialRow;
  projectName?: string | null;
  /** Scroll to this card and mark it for a moment */
  highlighted?: boolean;
  onEdit: (server: ServerCredentialRow) => void;
  onDelete: (id: string) => void;
  onOpenTerminal: (server: ServerCredentialRow) => void;
  onOpenFileManager: (server: ServerCredentialRow) => void;
  onOpenIDE: (server: ServerCredentialRow) => void;
}

export function ServerCard({
  server,
  projectName,
  highlighted = false,
  onEdit,
  onDelete,
  onOpenTerminal,
  onOpenFileManager,
  onOpenIDE,
}: ServerCardProps) {
  const env = server.environment as ServerEnvironment;
  const address = `${server.username}@${server.host}:${server.port}`;
  const usualPort = server.port === (server.protocol === "ssh" ? 22 : 21);
  const ssh = server.protocol === "ssh";
  const tabs = useServerSessionStore((s) => s.tabs);
  const session = useMemo(() => mainSession(tabs, server.id), [tabs, server.id]);
  const status = session ?? { status: "idle" as const };
  const connectedCount = tabs.filter((t) => t.server.id === server.id && t.status === "connected").length;

  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlighted) cardRef.current?.scrollIntoView({ block: "center" });
  }, [highlighted]);

  const handleDelete = async () => {
    const confirmed = await confirmAction({
      title: `Delete ${server.name}?`,
      description:
        "Its saved password, bookmarks and transfer history are deleted too. You can't undo this. Nothing on the server itself changes.",
      confirmLabel: "Delete server",
      destructive: true,
    });
    if (confirmed) onDelete(server.id);
  };

  const activity =
    connectedCount > 0
      ? `${connectedCount} session${connectedCount === 1 ? "" : "s"} open`
      : session?.failedAt
        ? `Tried ${dayjs(session.failedAt).fromNow()}`
        : server.last_connected_at
          ? `Used ${dayjs(server.last_connected_at).fromNow()}`
          : "Never used";

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={cardRef}
          className={cn(
            "surface-card flex cursor-default flex-col gap-3 p-4 transition-shadow duration-150 hover:shadow-[var(--elev-raised)]",
            highlighted && "ring-2 ring-primary",
          )}
        >
          <div className="flex items-center gap-3">
            <AppTile name="servers" className="size-10" />
            <div className="min-w-0 flex-1">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold" title={server.name}>
                <span className="truncate">{server.name}</span>
                {server.color && (
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: server.color }}
                  />
                )}
              </h3>
              <p className="truncate text-xs text-muted-foreground" title={address}>
                {usualPort ? `${server.username}@${server.host}` : address}
              </p>
            </div>
            <StatusPill tone={sessionTone(status)}>{sessionLabel(status)}</StatusPill>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
            <Badge variant={ENVIRONMENT_BADGES[env] ?? "secondary"}>{ENVIRONMENT_LABELS[env] ?? env}</Badge>
            <Badge variant="secondary">
              {server.protocol.toUpperCase()}, {AUTH_NAMES[server.auth_type] ?? server.auth_type}
            </Badge>
            {projectName && (
              <Badge variant="secondary" className="max-w-40">
                <FolderKanban />
                <span className="truncate">{projectName}</span>
              </Badge>
            )}
            <span>{activity}</span>
          </div>

          <div className="mt-auto flex items-center gap-1">
            {ssh && (
              <Button variant="secondary" onClick={() => onOpenTerminal(server)}>
                <Terminal />
                Terminal
              </Button>
            )}
            <Button variant={ssh ? "ghost" : "secondary"} onClick={() => onOpenFileManager(server)}>
              <FolderOpen />
              Files
            </Button>
            {ssh && (
              <Button variant="ghost" onClick={() => onOpenIDE(server)}>
                <Code2 />
                Code
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={`More for ${server.name}`}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => onEdit(server)}>
                  <Pencil />
                  Edit
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => void handleDelete()}>
                  <Trash2 />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => onEdit(server)}>
          <Pencil />
          Edit
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => void handleDelete()}>
          <Trash2 />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** First load, in the shape of the cards */
export function ServerCardsLoading() {
  return (
    <div role="status" className={cn("view-state-delayed", SERVER_GRID)}>
      <span className="sr-only">Loading your servers</span>
      {[1, 1, 1, 0.7, 0.4].map((opacity, i) => (
        <div key={i} aria-hidden className="surface-card space-y-4 p-4" style={{ opacity }}>
          <div className="flex items-center gap-3">
            <Skeleton className="size-10 rounded-xl" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-2.5 w-40 max-w-full" />
            </div>
            <Skeleton className="h-6 w-20 rounded-full" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-5 w-20 rounded-md" />
            <Skeleton className="h-2.5 w-24" />
          </div>
          <div className="flex items-center gap-4">
            <Skeleton className="h-9 w-24 rounded-full" />
            <Skeleton className="h-3 w-14" />
          </div>
        </div>
      ))}
    </div>
  );
}
