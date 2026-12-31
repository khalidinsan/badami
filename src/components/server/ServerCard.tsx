import { useEffect, useMemo, useRef } from "react";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { AnimatePresence, motion } from "framer-motion";
import {
  CircleX,
  Code2,
  Copy,
  FolderKanban,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  PlugZap,
  Terminal,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { MenuDef } from "@/components/ui/menu";
import { EASE_OUT } from "@/components/ui/motion";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { Tip } from "@/components/ui/tooltip";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useServerSessionStore, type SessionPlace } from "@/stores/serverSessionStore";
import { useServerStore } from "@/stores/serverStore";
import type { ServerCredentialRow } from "@/types/db";
import { DEFAULT_PORTS, ENVIRONMENT_LABELS, type ServerEnvironment, type ServerProtocol } from "@/types/server";
import { openServerForm } from "./openServerForm";
import { testServer } from "./serverTest";
import { mainSession, sessionLabel, sessionTone } from "./session/sessionStatus";

dayjs.extend(relativeTime);

export const SERVER_GRID = "grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))]";

export const ENVIRONMENT_BADGES = {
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

/** "deploy@web1", with the port only when it is not the usual one */
export const serverAddress = ({ username, host, port, protocol }: ServerCredentialRow) =>
  `${username}@${host}${port === DEFAULT_PORTS[protocol as ServerProtocol] ? "" : `:${port}`}`;

const deleteServer = (server: ServerCredentialRow) =>
  void confirmAction({
    title: `Delete ${server.name}?`,
    description:
      "Its saved password, favorites, and transfer history are deleted too. You can't undo this. Nothing on the server itself changes.",
    confirmLabel: "Delete server",
    destructive: true,
    run: () => useServerStore.getState().removeServer(server.id),
    runningLabel: "Deleting",
    failedTitle: `Couldn't delete ${server.name}`,
  });

const copyAddress = (server: ServerCredentialRow) => {
  const address = serverAddress(server);
  navigator.clipboard.writeText(address).then(
    () => toast.success("Copied the address", { description: address, icon: <Copy /> }),
    (err) => toastError("Couldn't copy the address", err),
  );
};

interface ServerCardProps {
  /** Where the sessions it opens are shown */
  place: SessionPlace;
  server: ServerCredentialRow;
  projectName?: string | null;
  /** Scroll to this card and mark it for a moment */
  highlighted?: boolean;
  onSaved: (id: string) => void;
}

function ServerCard({ place, server, projectName, highlighted = false, onSaved }: ServerCardProps) {
  const env = server.environment as ServerEnvironment;
  const address = serverAddress(server);
  const ssh = server.protocol === "ssh";
  const tabs = useServerSessionStore((s) => s.tabs);
  const { openSession, closeTabs } = useServerSessionStore.getState();
  const session = useMemo(() => mainSession(tabs, server.id), [tabs, server.id]);
  const status = session ?? { status: "idle" as const };
  const connectedCount = tabs.filter((t) => t.server.id === server.id && t.status === "connected").length;

  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlighted) cardRef.current?.scrollIntoView({ block: "center" });
  }, [highlighted]);

  const activity =
    connectedCount > 0
      ? `${connectedCount} session${connectedCount === 1 ? "" : "s"} open`
      : session?.failedAt
        ? `Tried ${dayjs(session.failedAt).fromNow()}`
        : server.last_connected_at
          ? `Used ${dayjs(server.last_connected_at).fromNow()}`
          : "Never used";

  const menu = (): MenuDef => {
    const own = tabs.filter((t) => t.server.id === server.id);
    const state = session && session.status !== "idle" ? sessionLabel(session) : activity;
    const isOpen = (type: (typeof own)[number]["type"]) => own.some((t) => t.type === type) || undefined;
    return {
      header: {
        lead: <AppTile name="servers" className="size-8" />,
        title: server.name,
        subtitle: `${address}, ${state.toLowerCase()}`,
      },
      tiles: ssh
        ? [
            { label: "Terminal", icon: Terminal, checked: isOpen("terminal"), onSelect: () => openSession(server, "terminal", place) },
            { label: "Files", icon: FolderOpen, checked: isOpen("files"), onSelect: () => openSession(server, "files", place) },
            { label: "Code", icon: Code2, checked: isOpen("ide"), onSelect: () => openSession(server, "ide", place) },
          ]
        : [],
      groups: [
        {
          items: [
            !ssh && { label: "Open files", icon: FolderOpen, onSelect: () => openSession(server, "files", place) },
            { label: "Edit", icon: Pencil, onSelect: () => openServerForm({ server, onSaved }) },
            { label: "Copy address", icon: Copy, onSelect: () => copyAddress(server) },
            { label: "Test connection", icon: PlugZap, onSelect: () => void testServer(server) },
          ],
        },
        {
          items: [
            own.length > 0 && {
              label: `Close ${own.length} session${own.length === 1 ? "" : "s"}`,
              icon: CircleX,
              onSelect: () => void closeTabs(own.map((t) => t.id)),
            },
          ],
        },
      ],
      danger: [{ label: "Delete", icon: Trash2, danger: true, onSelect: () => deleteServer(server) }],
    };
  };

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
                {address}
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
              <Button variant="secondary" onClick={() => openSession(server, "terminal", place)}>
                <Terminal />
                Terminal
              </Button>
            )}
            <Button variant={ssh ? "ghost" : "secondary"} onClick={() => openSession(server, "files", place)}>
              <FolderOpen />
              Files
            </Button>
            {ssh && (
              <Button variant="ghost" onClick={() => openSession(server, "ide", place)}>
                <Code2 />
                Code
              </Button>
            )}
            <DropdownMenu>
              <Tip label={`More for ${server.name}`}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={`More for ${server.name}`}>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
              </Tip>
              <DropdownMenuContent align="end" menu={menu} />
            </DropdownMenu>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
}

/** The cards of one group. They glide when the order changes. */
export function ServerCards({
  place,
  servers,
  projectNameOf,
  highlightedId,
  onSaved,
}: {
  place: SessionPlace;
  servers: ServerCredentialRow[];
  projectNameOf?: (server: ServerCredentialRow) => string | null | undefined;
  highlightedId: string | null;
  onSaved: (id: string) => void;
}) {
  return (
    <div className={cn("relative", SERVER_GRID)}>
      <AnimatePresence initial={false} mode="popLayout">
        {servers.map((server) => (
          <motion.div
            key={server.id}
            layout="position"
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.2 } }}
            transition={{ duration: 0.26, ease: EASE_OUT }}
            className="grid min-w-0 grid-cols-1"
          >
            <ServerCard
              place={place}
              server={server}
              projectName={projectNameOf?.(server)}
              highlighted={server.id === highlightedId}
              onSaved={onSaved}
            />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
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
