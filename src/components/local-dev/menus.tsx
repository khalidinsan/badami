import {
  CodeXml,
  Database,
  ExternalLink,
  FileText,
  FolderKanban,
  FolderOpen,
  Globe,
  Minus,
  Play,
  RotateCw,
  Square,
  Unlink,
  Zap,
} from "lucide-react";
import { ProjectPlate } from "@/components/projects/ProjectCard";
import type { MenuDef } from "@/components/ui/menu";
import { Plate } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import { confirmAction } from "@/lib/confirm";
import { toastError } from "@/lib/errors";
import { openInOS } from "@/lib/osOpen";
import { useLocalDevStore, type ActionOutcome } from "@/stores/localDevStore";
import { useProjectStore } from "@/stores/projectStore";
import { phpVersionOf, type ServiceStatusReport, type SiteInfo } from "@/types/localDev";
import { shortPath, type ServiceView } from "./serviceView";

/** For the `run` of a question, which shows why it failed. */
export async function orThrow(outcome: Promise<ActionOutcome>) {
  const { error } = await outcome;
  if (error) throw new Error(error);
}

export function serviceIcon(service: ServiceStatusReport) {
  if (phpVersionOf(service)) return CodeXml;
  if (service.id === "nginx") return Globe;
  return service.id === "redis" ? Zap : Database;
}

export function serviceMenu(
  service: ServiceStatusReport,
  { view, title, port }: { view: ServiceView; title: string; port: number | null },
): MenuDef {
  const { startService, stopService, restartService, revealServiceLog } = useLocalDevStore.getState();
  const { id } = service;
  const missing = !service.binary_present;
  return {
    header: {
      lead: view.busy ? <Spinner className="text-primary" /> : serviceIcon(service),
      title,
      subtitle: view.on && !view.busy && port !== null ? `${view.label}, port ${port}` : view.label,
    },
    groups: [
      {
        items: view.on
          ? [
              { label: "Restart", icon: RotateCw, disabled: view.busy || missing, onSelect: () => void restartService(id) },
              { label: "Stop", icon: Square, disabled: view.busy, onSelect: () => void stopService(id) },
            ]
          : [
              {
                label: "Start",
                icon: Play,
                disabled: view.busy,
                reason: missing ? "Add a version in Settings first" : undefined,
                onSelect: () => void startService(id),
              },
            ],
      },
      { items: [{ label: "Show log", icon: FileText, onSelect: () => revealServiceLog(id) }] },
    ],
  };
}

export async function confirmUnlink(site: SiteInfo) {
  const host = `${site.name}.${site.tld}`;
  await confirmAction({
    title: `Unlink ${host}?`,
    description: `It stops being served. The folder ${shortPath(site.path)} and its files stay.`,
    icon: Unlink,
    confirmLabel: "Unlink site",
    cancelLabel: "Keep it",
    destructive: true,
    run: () => orThrow(useLocalDevStore.getState().unlinkSite(site.name)),
    runningLabel: "Unlinking",
    failedTitle: `Couldn't unlink ${host}`,
  });
}

/** `projectId`: the project it belongs to, undefined when that couldn't be read. */
export function siteMenu(
  site: SiteInfo,
  { projectId, busy, onLinked }: { projectId: string | null | undefined; busy: boolean; onLinked: () => void },
): MenuDef {
  const { openSiteUrl, linkSiteToProject } = useLocalDevStore.getState();
  // An archived project still has to show as the current one
  const projects = useProjectStore.getState().projects.filter((p) => p.status === "active" || p.id === projectId);
  const project = projects.find((p) => p.id === projectId);
  const link = async (id: string | null) => {
    if (id !== projectId && !(await linkSiteToProject(site, id)).error) onLinked();
  };
  return {
    header: {
      lead: Globe,
      title: `${site.name}.${site.tld}`,
      subtitle: [site.path && shortPath(site.path), site.kind === "linked" ? "linked" : "in a parked folder"]
        .filter(Boolean)
        .join(", "),
    },
    groups: [
      {
        items: [
          { label: "Open site", icon: ExternalLink, onSelect: () => void openSiteUrl(site.name) },
          !!site.path && {
            label: "Open folder",
            icon: FolderOpen,
            onSelect: () => void openInOS(site.path).catch((err) => toastError("Couldn't open the folder", err)),
          },
          {
            label: "Link to project",
            icon: FolderKanban,
            value: project?.name,
            reason:
              projectId === undefined
                ? "The projects couldn't be read"
                : projects.length === 0
                  ? "Create a project first"
                  : undefined,
            groups: [
              {
                items: projects.map((p) => ({
                  label: p.name,
                  icon: <ProjectPlate icon={p.icon} color={p.color} className="size-6 rounded-lg" />,
                  checked: p.id === projectId,
                  onSelect: () => void link(p.id),
                })),
              },
              {
                items: [
                  {
                    label: "No project",
                    icon: <Plate icon={Minus} tone="neutral" className="size-6 rounded-lg" />,
                    checked: !projectId,
                    onSelect: () => void link(null),
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    danger:
      site.kind === "linked"
        ? [{ label: "Unlink site", icon: Unlink, disabled: busy, onSelect: () => void confirmUnlink(site) }]
        : undefined,
  };
}
