import { useRef, useState } from "react";
import { Folder, FolderTree, type LucideIcon } from "lucide-react";
import { PathInput } from "@/components/database/PathInput";
import { AppTile } from "@/components/ui/app-tile";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFoot,
  DialogForm,
  DialogHead,
  useLeaveGuard,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { showFirstError } from "@/components/ui/motion";
import { Segmented } from "@/components/ui/segmented";
import { errorText } from "@/lib/errors";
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
  const [errors, setErrors] = useState<{ path?: string; name?: string }>({});
  const form = useRef<HTMLFormElement>(null);
  const link = mode === "link";

  const guard = useLeaveGuard({
    dirty: path.trim() !== "" || name.trim() !== "",
    onClose,
    title: "Discard this site?",
    description: "What you typed isn't saved.",
  });

  const fail = (next: typeof errors) => {
    setErrors(next);
    requestAnimationFrame(() => showFirstError(form.current));
  };

  const browse = async () => {
    try {
      const picked = await pickDirectory({
        title: link ? "Choose the project folder" : "Choose the folder with your projects",
      });
      if (!picked) return;
      setPath(picked);
      setErrors({});
      // The folder name is what most people would type anyway.
      if (!name.trim()) setName(picked.split("/").filter(Boolean).pop() ?? "");
    } catch (err) {
      setErrors({ path: errorText(err) });
    }
  };

  const save = async () => {
    if (busy) return;
    const missing = {
      path: path.trim() ? undefined : "Choose a folder",
      name: link && !name.trim() ? "Give the site a name" : undefined,
    };
    if (missing.path || missing.name) return fail(missing);
    setErrors({});
    const { error } = await (link ? linkSite(name.trim(), path.trim()) : parkPath(path.trim()));
    if (!error) return onClose();
    // Rust names the site when the name is what it refuses.
    fail(link && /site name|invalid name/i.test(error) ? { name: error } : { path: error });
  };

  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      <DialogContent size="md" stay>
        <DialogForm
          ref={form}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogHead
            lead={<AppTile name="localdev" className="size-10" />}
            title="Add site"
            description={
              link
                ? "Serve one project folder. Its files aren't changed."
                : `Every folder inside becomes a site that ends in .${tld}.`
            }
          />
          <DialogBody height={252}>
            <Segmented
              label="What to add"
              value={mode}
              onChange={(next) => {
                setMode(next);
                setErrors({});
              }}
              className="mb-4 w-fit bg-track shadow-none"
              options={[
                { value: "link", label: <Label icon={Folder}>One project</Label> },
                { value: "park", label: <Label icon={FolderTree}>Folder of projects</Label> },
              ]}
            />
            <Field
              label={link ? "Project folder" : "Folder"}
              error={errors.path}
              hint={link ? undefined : "The files aren't changed"}
            >
              {(c) => (
                <PathInput
                  {...c}
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value);
                    setErrors((now) => ({ ...now, path: undefined }));
                  }}
                  placeholder={link ? "/Users/you/code/my-app" : "/Users/you/Sites"}
                  onBrowse={() => void browse()}
                />
              )}
            </Field>
            {link && (
              <Field
                className="mt-4"
                label="Site name"
                error={errors.name}
                hint={name.trim() ? `Opens at ${name.trim()}.${tld}` : undefined}
              >
                {(c) => (
                  <Input
                    {...c}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setErrors((now) => ({ ...now, name: undefined }));
                    }}
                    placeholder="my-app"
                  />
                )}
              </Field>
            )}
          </DialogBody>
          <DialogFoot>
            <Button type="button" variant="ghost" onClick={guard.leave}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {link ? (busy ? "Adding the site" : "Add site") : busy ? "Parking the folder" : "Park folder"}
            </Button>
          </DialogFoot>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

function Label({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <Icon className="size-3.5" />
      {children}
    </span>
  );
}
