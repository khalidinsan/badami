import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { readFile, remove } from "@tauri-apps/plugin-fs";
import { Check, FileText, FileUp, Lock, Trash2 } from "lucide-react";
import { Notice as SettingsNotice } from "@/components/settings/Notice";
import { AppTile } from "@/components/ui/app-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogForm, DialogHead } from "@/components/ui/dialog";
import { Field, PasswordInput } from "@/components/ui/field";
import { showFirstError, StepSlide } from "@/components/ui/motion";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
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
  added: { label: "New", badge: "success", text: "Not in your vault" },
  updated: { label: "Changed", badge: "warning", text: "Differs from yours" },
  skipped: { label: "Same", badge: "secondary", text: "Already here" },
};

const SOURCES: [name: string, how: string][] = [
  ["Bitwarden", "Settings, Export vault. Choose .json, or .csv."],
  ["Chrome, Edge, Brave", "Settings, Password manager, Export passwords."],
  ["Firefox", "Passwords, the menu with three dots, Export passwords."],
  ["Safari, Apple Passwords", "File, Export. On older versions: File, Export, Passwords."],
  ["1Password", "File, Export. Choose 1PUX, or CSV."],
  ["KeePass, KeePassXC", "File or Database, Export to CSV."],
  ["Badami", "An export of Badami, also one with a password."],
];

const WRONG = "That isn't the password of this file";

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
      setError(errorText(err) === "WRONG_PASSWORD" ? WRONG : vaultErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const back = () => {
    setError("");
    setStep({ name: "pick" });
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

  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && !busy && onClose()}>
      {/* A stray click outside must not throw away the choice */}
      <DialogContent size="lg" stay={step.name !== "pick"} showCloseButton={!busy}>
        <StepSlide step={ORDER.indexOf(step.name)} className="flex min-h-0 flex-col">
          {step.name === "pick" && (
            <PickStep busy={busy} error={error} onPick={() => void pick()} onCancel={onClose} />
          )}
          {step.name === "password" && (
            <PasswordStep
              busy={busy}
              error={error}
              onEdit={() => setError("")}
              onBack={back}
              onOpen={(password) => void attempt(() => readBadami(step.text, password))}
            />
          )}
          {step.name === "preview" && (
            <PreviewStep
              file={step.file}
              outcomes={step.outcomes}
              busy={busy}
              error={error}
              onBack={back}
              onImport={(items) => void run(items, step.file.notes)}
            />
          )}
          {step.name === "done" && (
            <DoneStep result={step.result} notes={step.notes} file={chosen} onClose={onClose} />
          )}
        </StepSlide>
      </DialogContent>
    </Dialog>
  );
}

const ORDER: Step["name"][] = ["pick", "password", "preview", "done"];

function Failure({ title, error }: { title: string; error: string }) {
  return (
    <NoticeSlot className="px-6 pb-3">
      {error && (
        <Notice tone="danger" title={title}>
          {error}
        </Notice>
      )}
    </NoticeSlot>
  );
}

function PickStep({
  busy,
  error,
  onPick,
  onCancel,
}: {
  busy: boolean;
  error: string;
  onPick: () => void;
  onCancel: () => void;
}) {
  return (
    <>
      <DialogHead
        lead={<AppTile name="credentials" className="size-10" />}
        title="Import passwords"
        description="The file is read on this computer. Nothing is sent anywhere."
      />
      <DialogBody>
        <dl className="space-y-2.5 rounded-2xl bg-well p-3.5 text-[13px]">
          {SOURCES.map(([name, how]) => (
            <div key={name} className="gap-3 sm:flex">
              <dt className="shrink-0 font-medium sm:w-44">{name}</dt>
              <dd className="text-ink-2">{how}</dd>
            </div>
          ))}
        </dl>
      </DialogBody>
      <Failure title="Couldn't read the file" error={error} />
      <DialogFoot>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={onPick} loading={busy}>
          <FileUp />
          {busy ? "Reading the file" : "Choose file"}
        </Button>
      </DialogFoot>
    </>
  );
}

function PasswordStep({
  busy,
  error,
  onEdit,
  onBack,
  onOpen,
}: {
  busy: boolean;
  error: string;
  onEdit: () => void;
  onBack: () => void;
  onOpen: (password: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [missing, setMissing] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const isWrong = error === WRONG;
  useEffect(() => {
    if (isWrong) showFirstError(form.current);
  }, [isWrong]);
  return (
    <DialogForm
      ref={form}
      onSubmit={() => {
        if (busy) return;
        if (password) return onOpen(password);
        setMissing(true);
        requestAnimationFrame(() => showFirstError(form.current));
      }}
    >
      <DialogHead lead={Lock} title="This file has a password" description="It is the one chosen for the export." />
      <DialogBody>
        <Field label="Password of the file" error={missing ? "Enter the password" : isWrong && WRONG}>
          {(c) => (
            <PasswordInput
              {...c}
              autoFocus
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setMissing(false);
                onEdit();
              }}
            />
          )}
        </Field>
      </DialogBody>
      <Failure title="Couldn't open the file" error={isWrong ? "" : error} />
      <DialogFoot>
        <Button type="button" variant="ghost" onClick={onBack} disabled={busy}>
          Back
        </Button>
        <Button type="submit" loading={busy}>
          {busy ? "Opening the file" : "Open file"}
        </Button>
      </DialogFoot>
    </DialogForm>
  );
}

function PreviewStep({
  file,
  outcomes,
  busy,
  error,
  onBack,
  onImport,
}: {
  file: ParsedFile;
  outcomes: Outcome[];
  busy: boolean;
  error: string;
  onBack: () => void;
  onImport: (items: CredentialInput[]) => void;
}) {
  const [nothing, setNothing] = useState(false);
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
  const set = (list: number[], on: boolean) => {
    setNothing(false);
    setChosen((before) => {
      const next = new Set(before);
      for (const i of list) {
        if (on) next.add(i);
        else next.delete(i);
      }
      return next;
    });
  };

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
      <DialogHead
        lead={<AppTile name="credentials" className="size-10" />}
        title={`From ${file.source}`}
        description="Nothing is saved yet. Choose what to take over."
      />
      <DialogBody className="space-y-3">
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
                  "press-row flex flex-col items-start rounded-2xl px-3.5 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                  shown === outcome ? "bg-blue-soft" : "bg-well hover:bg-track",
                )}
              >
                <span
                  className={cn(
                    "block font-display text-xl font-bold tabular-nums",
                    shown === outcome && "text-blue-ink",
                  )}
                >
                  {count}
                </span>
                <span className="block text-[13px] font-medium">{OUTCOMES[outcome].label}</span>
                <span className="hidden text-xs text-muted-foreground sm:block">{OUTCOMES[outcome].text}</span>
              </button>
            );
          })}
        </div>

        {shown === "updated" && (
          <p className="text-[13px] text-ink-2">
            Taking one over adds what your item doesn't have yet, such as addresses and tags. If the password differs, it
            is replaced, and the one you have now goes to Earlier passwords. Leave it out when the vault is newer than the
            file.
          </p>
        )}
        {shown !== "skipped" && (
          <label className="flex cursor-pointer items-center gap-2.5 px-3 text-[13px] font-medium">
            <Checkbox
              checked={chosenHere === 0 ? false : chosenHere === indexes.length ? true : "indeterminate"}
              onCheckedChange={() => set(indexes, chosenHere < indexes.length)}
            />
            {chosenHere} of {indexes.length} selected
          </label>
        )}
        <ul key={shown} className="animate-[view-state-in_160ms_ease-out] space-y-1.5">
          {indexes.map((i) => {
            const item = file.items[i];
            const { icon: Icon, name: typeName } = TYPE_META[item.type as CredentialType];
            return (
              <li key={i} className="[contain-intrinsic-size:auto_48px] [content-visibility:auto]">
                <label className="flex cursor-pointer items-center gap-2.5 rounded-xl bg-well px-3 py-1.5 hover:bg-track">
                  {shown === "skipped" ? (
                    <Check aria-hidden className="size-4 shrink-0 text-success-ink" />
                  ) : (
                    <Checkbox checked={chosen.has(i)} onCheckedChange={(on) => set([i], on === true)} />
                  )}
                  <Icon className="size-4 shrink-0 text-ink-2" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{item.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[item.username, item.url ?? typeName].filter(Boolean).join(", ")}
                    </span>
                  </span>
                  {item.totp && <Badge variant="secondary">One-time code</Badge>}
                </label>
              </li>
            );
          })}
        </ul>
        <ImportNotes notes={file.notes} />
        <Field label="Put the new ones in">
          {(c) => <ProjectSelect id={c.id} projects={projects} value={projectId} onChange={setProjectId} />}
        </Field>
      </DialogBody>
      <Failure title="Nothing was imported" error={error} />
      <DialogFoot
        left={
          nothing && (
            <span role="alert" className="pl-2 text-xs text-danger-ink">
              Select at least one item
            </span>
          )
        }
      >
        <Button variant="ghost" onClick={onBack} disabled={busy}>
          Back
        </Button>
        <Button onClick={() => (chosen.size === 0 ? setNothing(true) : submit())} loading={busy}>
          {busy
            ? "Encrypting and saving"
            : chosen.size === 0
              ? "Import"
              : `Import ${chosen.size} ${chosen.size === 1 ? "item" : "items"}`}
        </Button>
      </DialogFoot>
    </>
  );
}

function ImportNotes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <Notice tone="warning" title={notes.length === 1 ? `${notes[0]}.` : `${notes.length} things to know`}>
      {notes.length > 1 && (
        <ul className="list-disc space-y-1 pt-1 pl-4">
          {notes.map((note) => (
            <li key={note}>{note}.</li>
          ))}
        </ul>
      )}
    </Notice>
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
  const [deleted, setDeleted] = useState(false);
  const fileName = file?.path.split(/[\\/]/).pop();

  const deleteFile = async () => {
    if (!file) return;
    const done = await confirmAction({
      title: `Delete “${fileName}”?`,
      description: `${file.path}. It skips the trash of your computer. Your vault keeps what you imported.`,
      confirmLabel: "Delete file",
      cancelLabel: "Keep it",
      destructive: true,
      run: () => remove(file.path),
      runningLabel: "Deleting",
      failedTitle: "Couldn't delete the file. Delete it yourself.",
    });
    if (done) setDeleted(true);
  };

  const counts = [
    result.added > 0 && `${result.added} added`,
    result.updated > 0 && `${result.updated} changed`,
    result.skipped > 0 && `${result.skipped} left as they were`,
  ].filter(Boolean);

  return (
    <>
      <DialogHead
        lead={<Plate icon={Check} size="md" tone="success" className="motion-mark" />}
        title="Import finished"
        description={
          <span role="status">
            {counts.length > 0
              ? `${counts.join(", ")}. They are in the vault, encrypted.`
              : "Nothing changed. Your vault had them already."}
          </span>
        }
      />
      <DialogBody className="space-y-3">
        <ImportNotes notes={notes} />
        {file?.readable &&
          (deleted ? (
            <Notice tone="success" title={`${fileName} is deleted`}>
              Empty the trash too if you moved a copy there.
            </Notice>
          ) : (
            <SettingsNotice
              tone="danger"
              icon={FileText}
              title={`${fileName} still holds your passwords as text`}
              actions={
                <Button size="sm" variant="outline" onClick={() => void deleteFile()}>
                  <Trash2 />
                  Delete file
                </Button>
              }
            >
              Check that your items are here, then delete it. Empty the trash too if you moved a copy there.
            </SettingsNotice>
          ))}
      </DialogBody>
      <DialogFoot>
        <Button onClick={onClose}>Done</Button>
      </DialogFoot>
    </>
  );
}
