import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/view-state";
import { getSiteByNameTld } from "@/db/queries/localDev";
import { getProjectById, getProjects } from "@/db/queries/projects";
import { useLocalDevStore } from "@/stores/localDevStore";
import type { ProjectRow } from "@/types/db";
import type { SiteInfo } from "@/types/localDev";

/** Choose which project a site belongs to. Mount it while it is open. */
export function ProjectLinkDialog({ site, onClose }: { site: SiteInfo; onClose: () => void }) {
  const linkSiteToProject = useLocalDevStore((s) => s.linkSiteToProject);
  /** Null while loading */
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [linkedId, setLinkedId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setProjects(null);
    try {
      const [active, row] = await Promise.all([
        getProjects("active"),
        getSiteByNameTld(site.name, site.tld),
      ]);
      const current = row?.project_id ?? null;
      if (current && !active.some((p) => p.id === current)) {
        // An archived project still has to show as the current one.
        const linked = await getProjectById(current);
        if (linked) active.unshift(linked);
      }
      setLinkedId(current);
      setSelectedId(current ?? "");
      setProjects(active);
    } catch (err) {
      setError(err);
    }
  }, [site.name, site.tld]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (projectId: string | null) => {
    setBusy(true);
    const { error: failure } = await linkSiteToProject(site, projectId);
    setBusy(false);
    if (!failure) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Link to project · {site.name}</DialogTitle>
          <DialogDescription>
            The site appears on the project&apos;s Local sites tab.
          </DialogDescription>
        </DialogHeader>
        {error !== null ? (
          <ErrorState
            compact
            title="Couldn't load projects"
            error={error}
            onRetry={() => void load()}
          />
        ) : projects === null ? (
          <LoadingState compact label="Loading projects..." />
        ) : projects.length === 0 ? (
          <EmptyState compact title="No active projects" description="Create a project first." />
        ) : (
          <div className="space-y-2">
            <Label htmlFor="site-project" className="text-xs">
              Project
            </Label>
            <Select value={selectedId} onValueChange={setSelectedId} disabled={busy}>
              <SelectTrigger id="site-project" className="w-full text-xs">
                <SelectValue placeholder="Choose a project…" />
              </SelectTrigger>
              <SelectContent>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id} className="text-xs">
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <DialogFooter className="flex-wrap gap-2">
          {linkedId && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void save(null)}
            >
              Clear link
            </Button>
          )}
          <Button
            size="sm"
            disabled={busy || !selectedId || selectedId === linkedId}
            onClick={() => void save(selectedId)}
          >
            {busy && <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />}
            Link to project
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
