import { useState } from "react";
import { FolderOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { toastError } from "@/lib/errors";
import { pickDirectory } from "@/lib/pickDirectory";
import { SITE_ACTION_LINK, SITE_ACTION_PARK, useLocalDevStore } from "@/stores/localDevStore";

/** Link one project, or park a folder that holds many. */
export type AddSiteMode = "link" | "park";

/** Mount it while it is open. */
export function AddSiteDialog({ mode: initialMode, onClose }: { mode: AddSiteMode; onClose: () => void }) {
  const tld = useLocalDevStore((s) => s.sitesResult?.tld ?? "test");
  const linkSite = useLocalDevStore((s) => s.linkSite);
  const parkPath = useLocalDevStore((s) => s.parkPath);
  const busy = useLocalDevStore((s) => !!s.siteBusy[SITE_ACTION_LINK] || !!s.siteBusy[SITE_ACTION_PARK]);

  const [mode, setMode] = useState(initialMode);
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const link = mode === "link";
  const ready = path.trim() !== "" && (!link || name.trim() !== "");

  const browse = async () => {
    try {
      const picked = await pickDirectory({
        title: link ? "Choose the project folder" : "Choose the folder with your projects",
      });
      if (!picked) return;
      setPath(picked);
      // The folder name is what most people would type anyway.
      if (!name.trim()) setName(picked.split("/").filter(Boolean).pop() ?? "");
    } catch (err) {
      toastError("Couldn't open the folder picker", err);
    }
  };

  const save = async () => {
    setError(null);
    const outcome = await (link ? linkSite(name.trim(), path.trim()) : parkPath(path.trim()));
    if (outcome.error) setError(outcome.error);
    else onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>Add site</DialogTitle>
            <DialogDescription>
              {link
                ? "Serve one project folder. Its files aren't changed."
                : `Every folder inside becomes a site that ends in .${tld}. The files aren't changed.`}
            </DialogDescription>
          </DialogHeader>
          <Segmented
            label="What to add"
            value={mode}
            onChange={setMode}
            className="justify-self-start bg-track shadow-none"
            options={[
              { value: "link", label: "One project" },
              { value: "park", label: "Folder of projects" },
            ]}
          />
          <div className="space-y-2">
            <Label htmlFor="site-path">{link ? "Project folder" : "Folder"}</Label>
            <div className="flex gap-2">
              <Input
                id="site-path"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder={link ? "/Users/you/code/my-app" : "/Users/you/Sites"}
                className="font-mono text-xs md:text-xs"
              />
              <Button type="button" variant="outline" onClick={() => void browse()}>
                <FolderOpen />
                Browse
              </Button>
            </div>
          </div>
          {link && (
            <div className="space-y-2">
              <Label htmlFor="site-name">Site name</Label>
              <Input id="site-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="my-app" />
              {name.trim() && (
                <p className="text-xs text-muted-foreground">
                  Opens at {name.trim()}.{tld}
                </p>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-xs break-words text-danger-ink">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready} loading={busy}>
              {link ? (busy ? "Adding the site" : "Add site") : busy ? "Parking the folder" : "Park folder"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
