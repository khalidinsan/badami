import { AnimatePresence, motion } from "framer-motion";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { useEffect, useRef, type MouseEvent } from "react";
import { MoreHorizontal, Star } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EASE_OUT } from "@/components/ui/motion";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { CredentialEnvironment, CredentialType } from "@/types/credential";
import { ENVIRONMENT_LABELS } from "@/types/credential";
import type { CredentialRow } from "@/types/db";
import { CopyButton } from "./CopyButton";
import type { CredentialViews } from "./CredentialShell";
import { ExpiryBadge } from "./ExpiryBadge";
import { credentialMenu } from "./credentialMenu";
import { TYPE_META } from "./credentialMeta";
import { itemName } from "./itemFilter";
import type { ItemSelection } from "./useItemSelection";

dayjs.extend(relativeTime);

interface CredentialRowsProps {
  credentials: CredentialRow[];
  views: CredentialViews;
  selection: ItemSelection;
  /** Names the project in each row */
  projectName?: (credential: CredentialRow) => string | undefined;
  /** Move the rows when the list changes. Only for short lists. */
  animate: boolean;
}

export function CredentialRows({ credentials, views, selection, projectName, animate }: CredentialRowsProps) {
  const item = (credential: CredentialRow) => (
    <CredentialItem
      credential={credential}
      projectName={projectName?.(credential)}
      open={views.viewingId === credential.id}
      views={views}
      selection={selection}
    />
  );
  if (!animate) {
    return (
      <ul className="space-y-0.5">
        {credentials.map((c) => (
          // Rows out of sight aren't painted, so long lists stay quick
          <li key={c.id} className="[contain-intrinsic-size:auto_56px] [content-visibility:auto]">
            {item(c)}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul className="relative space-y-0.5">
      <AnimatePresence initial={false} mode="popLayout">
        {credentials.map((c) => (
          <motion.li
            key={c.id}
            layout="position"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.26, ease: EASE_OUT }}
          >
            {item(c)}
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}

interface CredentialItemProps {
  credential: CredentialRow;
  projectName?: string;
  /** Its details are shown */
  open: boolean;
  views: CredentialViews;
  selection: ItemSelection;
}

function CredentialItem({ credential, projectName, open, views, selection }: CredentialItemProps) {
  const { id, username } = credential;
  const name = itemName(credential);
  const type = TYPE_META[credential.type as CredentialType];
  const env = (credential.environment ?? "none") as CredentialEnvironment;
  const Icon = type.icon;
  const inTrash = !!credential.deleted_at;
  const broken = credential.damaged;
  const favorite = credential.favorite === 1;
  const checked = selection.ids.has(id);
  const menu = () => credentialMenu(credential, views);
  // Just saved or added: in sight, and lit for a moment
  const row = useRef<HTMLDivElement>(null);
  const marked = views.marked?.id === id ? views.marked.number : null;
  useEffect(() => {
    if (marked !== null) row.current?.scrollIntoView({ block: "nearest" });
  }, [marked]);
  const details = [
    username || credential.service_name || credential.url || type.name,
    env !== "none" && ENVIRONMENT_LABELS[env],
    credential.has_totp === 1 && "2FA",
    projectName,
    inTrash && `in the trash ${dayjs(credential.deleted_at).fromNow()}`,
  ].filter(Boolean);

  const onClick = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) selection.toggle(id, e.shiftKey);
    else views.view(id);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          ref={row}
          key={marked}
          title={`Updated ${dayjs(credential.updated_at).fromNow()}`}
          className={cn(
            marked !== null && "motion-glow",
            "group relative flex min-h-14 items-center gap-3 rounded-xl px-2.5 py-2 transition-colors duration-150",
            open || checked ? "bg-blue-soft" : "hover:bg-well data-[state=open]:bg-well",
          )}
        >
          {/* The icon gives way to the box while the pointer is on the row, or when something is chosen */}
          <span
            className={cn(
              "relative grid size-9 shrink-0 place-items-center rounded-xl text-blue-ink transition-colors",
              open || checked ? "bg-card" : "bg-blue-soft",
            )}
          >
            <Icon
              className={cn(
                "size-4 transition-opacity group-hover:opacity-0 group-has-[[role=checkbox]:focus-visible]:opacity-0",
                selection.ids.size > 0 && "opacity-0",
              )}
            />
            <Checkbox
              checked={checked}
              onCheckedChange={() => selection.toggle(id)}
              aria-label={`Select ${name}`}
              tabIndex={-1}
              className={cn(
                "absolute z-10 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100",
                selection.ids.size > 0 && "opacity-100",
              )}
            />
          </span>
          <div className="min-w-0 flex-1">
            {/* The ::after makes the whole row open the details */}
            <button
              type="button"
              data-item={id}
              aria-current={open || undefined}
              onClick={onClick}
              className={cn(
                "flex w-full items-center gap-1.5 text-left text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
                broken && "text-warning-ink",
              )}
            >
              <span className="truncate">{name}</span>
              {favorite && <Star aria-label="Favorite" className="size-3 shrink-0 fill-almond text-almond-ink" />}
            </button>
            <p className="truncate text-xs text-muted-foreground">{details.join(", ")}</p>
            {credential.expires_at && (
              <ExpiryBadge expiresAt={credential.expires_at} className="mt-1 @sm/list:hidden" />
            )}
          </div>
          {credential.expires_at && (
            <ExpiryBadge expiresAt={credential.expires_at} className="hidden @sm/list:inline-flex" />
          )}
          {/* The type gives way to the actions, which sit above the row's own hit area */}
          <div className="relative z-10 flex min-w-16 shrink-0 items-center justify-end">
            <Badge
              variant={type.badge}
              className="pointer-events-none hidden transition-opacity group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[aria-expanded=true]]:opacity-0 @sm/list:inline-flex"
            >
              {type.label}
            </Badge>
            <div className="absolute right-0 flex items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 group-has-[[aria-expanded=true]]:opacity-100">
              {username && !inTrash && <CopyButton value={username} label="username" compact />}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${name}`}>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64" menu={menu} />
              </DropdownMenu>
            </div>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-64" menu={menu} />
    </ContextMenu>
  );
}

/** The first load, in the shape of the list */
export function CredentialRowsLoading() {
  return (
    <div role="status" className="view-state-delayed space-y-0.5">
      <span className="sr-only">Loading your items</span>
      {["w-32", "w-44", "w-28", "w-40", "w-36"].map((width) => (
        <div key={width} className="flex min-h-14 items-center gap-3 px-2.5 py-2">
          <Skeleton className="size-9 rounded-xl" />
          <div className="space-y-2">
            <Skeleton className={cn("h-3", width)} />
            <Skeleton className="h-2.5 w-24" />
          </div>
        </div>
      ))}
    </div>
  );
}
