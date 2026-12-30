import { useEffect, useId, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { readFile, remove } from "@tauri-apps/plugin-fs";
import { Check, FileUp, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Notice } from "@/components/settings/Notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getProjects } from "@/db/queries/projects";
import { vaultErrorText } from "@/hooks/useVault";
import { confirmAction } from "@/lib/confirm";
import { errorText, toastError } from "@/lib/errors";
import { BadamiExport, parseImport, type ParsedFile } from "@/lib/passwordImport";
import { cn } from "@/lib/utils";
import { useCredentialStore, type CredentialInput, type ImportResult } from "@/stores/credentialStore";
import type { CredentialType } from "@/types/credential";
import type { ProjectRow } from "@/types/db";
import { TYPE_META } from "./credentialMeta";
import { NO_PROJECT, ProjectSelect } from "./ProjectSelect";

type Outcome = ImportResult["results"][number];

const OUTCOMES: Record<Outcome, { label: string; badge: "success" | "warning" | "secondary"; text: string }> = {
  added: { label: "New", badge: "success", text: "Not in your vault yet, or different in a way that needs its own item" },
  updated: { label: "Changed", badge: "warning", text: "In your vault, and the file has a new password, address, or tag" },
  skipped: { label: "Same", badge: "secondary", text: "In your vault already" },
};

const SOURCES: [name: string, how: string][] = [
  ["Bitwarden", "Settings, Export vault. Choose .json, or .csv."],
  ["Chrome, Edge, Brave", "Settings, Password manager, Export passwords."],
  ["Firefox", "Passwords, the menu with three dots, Export passwords."],
  ["Safari and Apple Passwords", "File, Export. On older versions: File, Export, Passwords."],
  ["1Password", "File, Export. Choose 1PUX, or CSV."],
  ["KeePass and KeePassXC", "File or Database, Export to CSV."],
  ["Badami", "An export of Badami, also one with a password."],
];

interface Chosen {
  path: string;
  /** A Badami file with a password is safe to keep */
  readable: boolean;
}

type Step =
  | { name: "pick" }
  | { name: "password"; text: string }
  | { name: "preview"; file: ParsedFile; outcomes: Outcome[] }
  | { name: "done"; result: ImportResult; notes: string[] };

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>({ name: "pick" });
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const preview = async (file: ParsedFile) => {
    if (file.items.length === 0) throw new Error("There are no items in this file.");
    const { results } = await useCredentialStore.getState().importCredentials(file.items, true);
    setStep({ name: "preview", file, outcomes: results });
  };

  const readBadami = async (text: string, password: string | null) => {
    const { items, unreadable } = await invoke<{
      items: CredentialInput[];
      unreadable: { id: string; name: string }[];
    }>("vault_read_export", { text, password });
    await preview({
      source: "Badami",
      items,
      notes:
        unreadable.length > 0
          ? [
              `${unreadable.length === 1 ? "1 item" : `${unreadable.length} items`} couldn't be read when the file was made, so ${unreadable.length === 1 ? "it isn't" : "they aren't"} in it`,
            ]
          : [],
    });
  };

  /** Show why it failed in the dialog, and never leave it busy. */
  const attempt = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(vaultErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const pick = () =>
    attempt(async () => {
      const path = await open({
        title: "Choose the exported file",
        multiple: false,
        filters: [{ name: "Exported passwords", extensions: ["csv", "json", "1pux", "txt"] }],
      });
      if (!path) return;
      const bytes = await readFile(path);
      setChosen({ path, readable: true });
      try {
        await preview(await parseImport(bytes));
      } catch (err) {
        if (!(err instanceof BadamiExport)) throw err;
        try {
          await readBadami(err.text, null);
        } catch (reason) {
          if (errorText(reason) !== "PASSWORD_NEEDED") throw reason;
          setChosen({ path, readable: false });
          setStep({ name: "password", text: err.text });
        }
      }
    });

  const run = (items: CredentialInput[], notes: string[]) =>
    attempt(async () => {
      const result = await useCredentialStore.getState().importCredentials(items, false);
      setStep({ name: "done", result, notes });
    });

  const title =
    step.name === "done" ? "Import finished" : step.name === "preview" ? `From ${step.file.source}` : "Import passwords";

  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && !busy && onClose()}>
      <DialogContent
        className="flex max-h-[88vh] flex-col gap-3.5 overflow-y-auto sm:max-w-xl"
        // A stray click outside must not throw away the choice
        onInteractOutside={(e) => step.name !== "pick" && e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {step.name === "pick" && "The file is read on this computer. Nothing is sent anywhere."}
            {step.name === "password" && "This file has a password. It is the one chosen for the export."}
            {step.name === "preview" && "Nothing is saved yet. Choose what to take over."}
            {step.name === "done" && "Your items are in the vault, encrypted."}
          </DialogDescription>
        </DialogHeader>
        {error && <Notice tone="danger">{error}</Notice>}
        {step.name === "pick" && <PickStep busy={busy} onPick={() => void pick()} />}
        {step.name === "password" && (
          <PasswordStep
            busy={busy}
            onBack={() => setStep({ name: "pick" })}
            onOpen={(password) => void attempt(() => readBadami(step.text, password))}
          />
        )}
        {step.name === "preview" && (
          <PreviewStep
            file={step.file}
            outcomes={step.outcomes}
            busy={busy}
            onBack={() => {
              setError("");
              setStep({ name: "pick" });
            }}
            onImport={(items) => void run(items, step.file.notes)}
          />
        )}
        {step.name === "done" && (
          <DoneStep result={step.result} notes={step.notes} file={chosen} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PickStep({ busy, onPick }: { busy: boolean; onPick: () => void }) {
  return (
    <>
      <dl className="min-h-24 flex-1 space-y-2 overflow-y-auto rounded-2xl bg-well p-3.5 text-[13px]">
        {SOURCES.map(([name, how]) => (
          <div key={name} className="gap-3 sm:flex">
            <dt className="shrink-0 font-medium sm:w-44">{name}</dt>
            <dd className="text-ink-2">{how}</dd>
          </div>
        ))}
      </dl>
      <Button className="self-end" onClick={onPick} loading={busy}>
        <FileUp />
        {busy ? "Reading the file" : "Choose file"}
      </Button>
    </>
  );
}

function PasswordStep({
  busy,
  onBack,
  onOpen,
}: {
  busy: boolean;
  onBack: () => void;
  onOpen: (password: string) => void;
}) {
  const id = useId();
  const [password, setPassword] = useState("");
  return (
    <form
      className="space-y-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (password && !busy) onOpen(password);
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={id} className="text-xs">
          Password of the file
        </Label>
        <Input
          id={id}
          type="password"
          autoComplete="off"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onBack} disabled={busy}>
          Back
        </Button>
        <Button type="submit" loading={busy} disabled={!password}>
          {busy ? "Opening the file" : "Open file"}
        </Button>
      </div>
    </form>
  );
}

function PreviewStep({
  file,
  outcomes,
  busy,
  onBack,
  onImport,
}: {
  file: ParsedFile;
  outcomes: Outcome[];
  busy: boolean;
  onBack: () => void;
  onImport: (items: CredentialInput[]) => void;
}) {
  const id = useId();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [projectId, setProjectId] = useState(NO_PROJECT);
  const [shown, setShown] = useState<Outcome>(() =>
    outcomes.includes("added") ? "added" : outcomes.includes("updated") ? "updated" : "skipped",
  );
  // The vault can be newer than the file, so replacing a password has to be chosen
  const [chosen, setChosen] = useState<ReadonlySet<number>>(
    () => new Set(outcomes.flatMap((outcome, i) => (outcome === "added" ? [i] : []))),
  );
  useEffect(() => {
    getProjects().then(setProjects, (err) => toastError("Couldn't load your projects", err));
  }, []);

  const indexes = useMemo(
    () => outcomes.flatMap((outcome, i) => (outcome === shown ? [i] : [])),
    [outcomes, shown],
  );
  const chosenHere = indexes.filter((i) => chosen.has(i)).length;
  const set = (list: number[], on: boolean) =>
    setChosen((before) => {
      const next = new Set(before);
      for (const i of list) {
        if (on) next.add(i);
        else next.delete(i);
      }
      return next;
    });

  const submit = () => {
    const known = new Set(projects.map((p) => p.id));
    onImport(
      file.items
        .filter((_, i) => chosen.has(i))
        .map((item) => ({
          ...item,
          project_id:
            projectId !== NO_PROJECT
              ? projectId
              : // An export of Badami knows the project, but maybe from another computer
                item.project_id && known.has(item.project_id)
                ? item.project_id
                : null,
        })),
    );
  };

  return (
    <>
      <div role="group" aria-label="Kinds of items" className="grid grid-cols-3 gap-2">
        {(Object.keys(OUTCOMES) as Outcome[]).map((outcome) => {
          const count = outcomes.filter((o) => o === outcome).length;
          return (
            <button
              key={outcome}
              type="button"
              aria-pressed={shown === outcome}
              disabled={count === 0}
              onClick={() => setShown(outcome)}
              className={cn(
                "flex flex-col items-start rounded-2xl px-3.5 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                shown === outcome ? "bg-blue-soft" : "bg-well hover:bg-track",
              )}
            >
              <span className="block font-display text-xl font-bold tabular-nums">{count}</span>
              <span className="block text-[13px] font-medium">{OUTCOMES[outcome].label}</span>
              <span className="hidden text-xs text-muted-foreground sm:block [@media(max-height:600px)]:hidden">{OUTCOMES[outcome].text}</span>
            </button>
          );
        })}
      </div>

      {shown === "updated" && (
        <p className="text-[13px] text-ink-2">
          Taking one over adds what your item doesn't have yet, such as addresses and tags. If the password differs,
          it is replaced, and the present one goes to the earlier passwords. Leave it out when the vault is newer than the file.
        </p>
      )}
      {shown !== "skipped" && (
        <div className="flex items-center gap-2 px-1">
          <Checkbox
            id={`${id}-all`}
            checked={chosenHere === 0 ? false : chosenHere === indexes.length ? true : "indeterminate"}
            onCheckedChange={() => set(indexes, chosenHere < indexes.length)}
          />
          <Label htmlFor={`${id}-all`} className="text-[13px] font-normal">
            {chosenHere} of {indexes.length} chosen
          </Label>
        </div>
      )}
      <ul className="-mt-1.5 max-h-72 min-h-24 flex-1 overflow-y-auto rounded-2xl bg-well p-1.5 [@media(max-height:600px)]:min-h-16">
        {indexes.map((i) => {
          const item = file.items[i];
          const { icon: Icon, name: typeName } = TYPE_META[item.type as CredentialType];
          return (
            <li key={i} className="[contain-intrinsic-size:auto_44px] [content-visibility:auto]">
              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-track">
                {shown === "skipped" ? (
                  <Check aria-hidden className="size-4 shrink-0 text-success-ink" />
                ) : (
                  <Checkbox checked={chosen.has(i)} onCheckedChange={(on) => set([i], on === true)} />
                )}
                <Icon className="size-4 shrink-0 text-ink-2" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[item.username, item.url ?? typeName].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {item.totp && <Badge variant="secondary">2FA</Badge>}
              </label>
            </li>
          );
        })}
      </ul>
      <ImportNotesList notes={file.notes} />
      <div className="sticky -bottom-6 -mb-6 flex flex-wrap items-end justify-end gap-2 bg-card pt-1 pb-6">
        <div className="mr-auto w-52 space-y-1.5">
          <Label htmlFor={`${id}-project`} className="text-xs">
            Put the new ones in
          </Label>
          <ProjectSelect id={`${id}-project`} projects={projects} value={projectId} onChange={setProjectId} />
        </div>
        <Button variant="ghost" onClick={onBack} disabled={busy}>
          Back
        </Button>
        <Button onClick={submit} loading={busy} disabled={chosen.size === 0}>
          {busy
            ? "Encrypting and saving"
            : chosen.size === 0
              ? "Nothing chosen"
              : `Import ${chosen.size} ${chosen.size === 1 ? "item" : "items"}`}
        </Button>
      </div>
    </>
  );
}

function ImportNotesList({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className="max-h-24 shrink-0 space-y-1 overflow-y-auto rounded-2xl bg-warning-soft px-3.5 py-2.5 text-[13px] text-warning-ink">
      {notes.map((note) => (
        <li key={note} className="flex gap-2">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          {note}.
        </li>
      ))}
    </ul>
  );
}

function DoneStep({
  result,
  notes,
  file,
  onClose,
}: {
  result: ImportResult;
  notes: string[];
  file: Chosen | null;
  onClose: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const fileName = file?.path.split(/[\\/]/).pop();

  const deleteFile = async () => {
    if (!file) return;
    const confirmed = await confirmAction({
      title: `Delete ${fileName}?`,
      description: `${file.path}\nIt doesn't go to the trash of your computer. Your vault keeps everything you imported.`,
      confirmLabel: "Delete file",
      cancelLabel: "Keep it",
      destructive: true,
    });
    if (!confirmed) return;
    setDeleting(true);
    try {
      await remove(file.path);
      setDeleted(true);
      toast.success("File deleted");
    } catch (err) {
      toastError("Couldn't delete the file. Delete it yourself", err);
    } finally {
      setDeleting(false);
    }
  };

  const counts = [
    result.added > 0 && `${result.added} added`,
    result.updated > 0 && `${result.updated} changed`,
    result.skipped > 0 && `${result.skipped} left as they were`,
  ].filter(Boolean);

  return (
    <>
      <p role="status" className="flex items-center gap-2 text-sm font-medium">
        <span className="grid size-7 place-items-center rounded-full bg-success-soft text-success-ink">
          <Check className="size-4" />
        </span>
        {counts.join(", ") || "Nothing changed"}
      </p>
      <ImportNotesList notes={notes} />
      {file?.readable && !deleted && (
        <div className="space-y-2.5 rounded-2xl bg-danger-soft px-3.5 py-3 text-[13px] text-danger-ink">
          <p>
            <strong className="font-semibold break-all">{fileName}</strong> still holds your passwords as normal
            text. Check that your items are here, then delete it. Empty the trash too if you moved a copy there.
          </p>
          <Button size="sm" variant="outline" onClick={() => void deleteFile()} loading={deleting}>
            <Trash2 />
            {deleting ? "Deleting" : "Delete the file"}
          </Button>
        </div>
      )}
      <Button className="self-end" variant={file?.readable && !deleted ? "ghost" : "default"} onClick={onClose}>
        Done
      </Button>
    </>
  );
}
