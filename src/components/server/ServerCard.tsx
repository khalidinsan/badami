import { useEffect, useRef, useState } from "react";
import {
  Terminal,
  FolderOpen,
  Code2,
  Pencil,
  Trash2,
  Clock,
  Server,
  FolderKanban,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { ServerCredentialRow } from "@/types/db";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import {
  ENVIRONMENT_LABELS,
  type ServerEnvironment,
} from "@/types/server";
import { cn } from "@/lib/utils";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

interface ServerCardProps {
  server: ServerCredentialRow;
  projectName?: string | null;
  /** Scroll to this card and mark it for a moment */
  highlighted?: boolean;
  onEdit: (server: ServerCredentialRow) => void;
  onDelete: (id: string) => void;
  onOpenTerminal?: (server: ServerCredentialRow) => void;
  onOpenFileManager?: (server: ServerCredentialRow) => void;
  onOpenIDE?: (server: ServerCredentialRow) => void;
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
  const [deleteOpen, setDeleteOpen] = useState(false);
  const env = server.environment as ServerEnvironment;
  const address = `${server.username}@${server.host}:${server.port}`;
  const connected = useServerSessionStore((s) =>
    s.tabs.some((t) => t.server.id === server.id && t.status === "connected"),
  );

  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlighted) cardRef.current?.scrollIntoView({ block: "center" });
  }, [highlighted]);

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={cardRef}
            className={cn(
              "group relative flex flex-col rounded-xl border border-border/60 bg-card p-4 transition-all hover:border-border hover:shadow-sm cursor-default",
              highlighted && "ring-2 ring-primary",
            )}
          >
            {/* Header */}
            <div className="mb-3 flex items-center gap-2.5">
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{ backgroundColor: `${server.color ?? "#6b7280"}20` }}
              >
                <Server
                  className="h-4 w-4"
                  style={{ color: server.color ?? "#6b7280" }}
                />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-semibold leading-tight" title={server.name}>
                  {server.name}
                </h3>
                <p className="truncate text-xs text-muted-foreground" title={address}>
                  {address}
                </p>
              </div>
            </div>

            {/* Meta */}
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                {server.protocol.toUpperCase()}
              </Badge>
              <Badge
                variant="outline"
                className="text-[10px] px-1.5 py-0"
                style={{ borderColor: `${server.color ?? "#6b7280"}40`, color: server.color ?? "#6b7280" }}
              >
                {ENVIRONMENT_LABELS[env] ?? env}
              </Badge>
              <Badge variant="outline" className="text-[10px] px-1.5 py-0 capitalize">
                {server.auth_type.replace("_", " ")}
              </Badge>
              {projectName && (
                <Badge variant="outline" className="text-[10px] px-1.5 py-0 gap-1">
                  <FolderKanban className="h-2.5 w-2.5" />
                  {projectName}
                </Badge>
              )}
            </div>

            {/* Connection state */}
            <div className="mb-3 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              {connected ? (
                <>
                  <span className="mx-[3px] h-1.5 w-1.5 rounded-full bg-green-500" />
                  Connected
                </>
              ) : (
                <>
                  <Clock className="h-3 w-3" />
                  {server.last_connected_at
                    ? `Last connected ${dayjs(server.last_connected_at).fromNow()}`
                    : "Never connected"}
                </>
              )}
            </div>

            {/* Actions */}
            <div className="mt-auto flex gap-2">
              <Button
                size="sm"
                className="h-7 min-w-0 flex-1 gap-1.5 text-xs"
                onClick={() => onOpenTerminal?.(server)}
                disabled={server.protocol !== "ssh"}
              >
                <Terminal className="h-3 w-3" />
                Terminal
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 min-w-0 flex-1 gap-1.5 text-xs"
                onClick={() => onOpenFileManager?.(server)}
              >
                <FolderOpen className="h-3 w-3" />
                Files
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 min-w-0 flex-1 gap-1.5 text-xs"
                onClick={() => onOpenIDE?.(server)}
                disabled={server.protocol !== "ssh"}
              >
                <Code2 className="h-3 w-3" />
                Editor
              </Button>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={() => onEdit(server)}>
            <Pencil className="mr-2 h-3.5 w-3.5" />
            Edit
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            className="text-destructive focus:text-destructive"
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 className="mr-2 h-3.5 w-3.5" />
            Delete
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {/* Delete confirmation */}
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Server</AlertDialogTitle>
            <AlertDialogDescription>
              Delete &quot;{server.name}&quot; with its saved password, bookmarks and transfer
              history? This can&apos;t be undone. Nothing on the server itself is changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                onDelete(server.id);
                setDeleteOpen(false);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
