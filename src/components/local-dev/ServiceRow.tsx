import type { ComponentType, ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Collapse } from "@/components/ui/motion";
import { StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { RegisterMariaDbButton } from "@/components/local-dev/RegisterMariaDbButton";
import { cn } from "@/lib/utils";
import { serviceName, servicePort, useLocalDevStore } from "@/stores/localDevStore";
import { isServiceRunning, phpVersionOf, servicePid, type ServiceStatusReport } from "@/types/localDev";
import { serviceIcon, serviceMenu } from "./menus";
import { useServiceView } from "./serviceView";

/** Square behind the icon of a row. Blue while the thing is on. */
export function IconPlate({ icon: Icon, on }: { icon: ComponentType; on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-[38px] shrink-0 place-items-center rounded-xl transition-colors duration-300 [&_svg]:size-4",
        on ? "bg-blue-soft text-blue-ink" : "bg-track text-ink-2",
      )}
    >
      <Icon />
    </span>
  );
}

function uptime(since: number): string {
  const minutes = Math.floor((Date.now() - since) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function ServiceRow({ service, required }: { service: ServiceStatusReport; required: boolean }) {
  const { id } = service;
  const view = useServiceView(service);
  const startService = useLocalDevStore((s) => s.startService);
  const stopService = useLocalDevStore((s) => s.stopService);
  const startedAt = useLocalDevStore((s) => s.startedAt[id]);
  const port = useLocalDevStore((s) => servicePort(s, id));
  const httpsPort = useLocalDevStore((s) =>
    id === "nginx" && s.sitesResult?.sites.some((site) => site.secured) ? s.sitesResult.https_port : null,
  );
  const version = useLocalDevStore((s) => {
    const role = id.startsWith("php-fpm-") ? "php" : id;
    // One version of PHP per row, and that one is in the name.
    if (role === "php") return null;
    return s.discovery?.badami.components?.find((c) => c.role === role && c.selected)?.version ?? null;
  });

  const name = serviceName(service);
  const running = isServiceRunning(service.status);
  const pid = servicePid(service.status);
  const php = phpVersionOf(service);
  const caption = [
    version,
    php && (required ? "Used by your sites" : "No site uses it"),
    !php && !required && !running && service.binary_present && "Not needed now",
  ]
    .filter(Boolean)
    .join(", ");
  const ports: ReactNode = php ? "socket" : [port, httpsPort].filter(Boolean).join(", ");
  const menu = () => serviceMenu(service, { view, title: version ? `${name} ${version}` : name, port });
  const isMariaDb = service.kind.kind === "maria_db" || id === "mariadb";

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div>
          <div className="flex min-h-14 items-center gap-3 py-2">
            <IconPlate icon={serviceIcon(service)} on={view.on} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{name}</p>
              {caption && <p className="truncate text-xs text-muted-foreground">{caption}</p>}
            </div>
            <span className="hidden w-[84px] shrink-0 truncate font-mono text-xs text-ink-2 @lg:block">{ports}</span>
            <span
              className="w-[128px] shrink-0"
              title={pid ? `Process ${pid}${service.binary_path ? `, ${service.binary_path}` : ""}` : undefined}
            >
              <StatusPill tone={view.tone}>{view.label}</StatusPill>
            </span>
            <span
              className="hidden w-20 shrink-0 text-right text-xs text-ink-2 tabular-nums @xl:block"
              title={startedAt ? `Running since ${new Date(startedAt).toLocaleTimeString()}` : undefined}
            >
              {running && !view.busy && startedAt ? uptime(startedAt) : ""}
            </span>
            <Switch
              checked={view.on}
              disabled={view.busy || !service.binary_present}
              aria-label={`${name}, ${view.label}`}
              title={service.binary_present ? undefined : "Add a version in Settings first"}
              onCheckedChange={(on) => void (on ? startService(id) : stopService(id))}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label={`More for ${name}`}>
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" menu={menu} />
            </DropdownMenu>
          </div>
          <Collapse open={!!view.problem}>
            <p
              className="-mt-1 line-clamp-2 pb-2 pl-[50px] text-xs break-words text-danger-ink"
              title={view.problem ?? undefined}
            >
              {view.problem}
            </p>
          </Collapse>
          {isMariaDb && pid !== null && (
            <RegisterMariaDbButton disabled={view.busy} className="-mt-0.5 pb-2 pl-[50px]" />
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent menu={menu} />
    </ContextMenu>
  );
}
