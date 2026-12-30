import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  AppWindow,
  ChevronRight,
  CreditCard,
  Database,
  Globe,
  Hash,
  KeyRound,
  Lock,
  Mail,
  Search,
  Server,
  SquareAsterisk,
  StickyNote,
  UserRound,
  Variable,
} from "lucide-react";
import { EnvironmentBadge } from "@/components/database/connectionMeta";
import { VaultLocked } from "@/components/credentials/VaultLocked";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFoot, DialogHead } from "@/components/ui/dialog";
import { SearchField } from "@/components/ui/field";
import { StepSlide } from "@/components/ui/motion";
import { Notice } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { PopoverRow, PopoverRows } from "@/components/ui/popover";
import { EmptyState, LoadingState } from "@/components/ui/view-state";
import { useVault } from "@/hooks/useVault";
import { CREDENTIAL_FIELD_SCHEMAS } from "@/lib/credentialTypes";
import { errorText } from "@/lib/errors";
import { readCredential } from "@/lib/vaultItems";
import { askUnlock } from "@/lib/vaultUnlock";
import { useCredentialStore } from "@/stores/credentialStore";
import type { CredentialType } from "@/types/credential";
import type { CredentialFieldRow, CredentialRow } from "@/types/db";

const TYPE_ICONS: Record<string, typeof KeyRound> = {
  web_login: Globe,
  api_key: KeyRound,
  database: Database,
  email: Mail,
  server_access: Server,
  app_account: AppWindow,
  license: CreditCard,
  secure_note: StickyNote,
  env_vars: Variable,
};

const FIELD_ICONS: Record<string, typeof KeyRound> = {
  username: UserRound,
  email: Mail,
  password: SquareAsterisk,
  host: Globe,
  url: Globe,
  port: Hash,
  database: Database,
};

type Select = (credential: CredentialRow, fieldKey: string, fieldLabel: string) => void;

interface CredentialPageProps {
  /** What it is for: "For the password of Shop production." */
  purpose?: string;
  /** Where Back goes, such as "Back to the connection". Without it, this is a dialog of its own. */
  backLabel?: string;
  /** Leave without a choice */
  onLeave: () => void;
  onSelect: Select;
  /** Height of the body */
  height: number;
  /** The one that is chosen, or null for the list. In the caller, so Escape can go back. */
  chosenId: string | null;
  onChoose: (id: string | null) => void;
}

/** Head, body, and foot for choosing a credential and one of its parts, inside a dialog with a size. */
export function CredentialPage({
  purpose = "The value stays in the vault. Here is only a link to it.",
  backLabel,
  onLeave,
  onSelect,
  height,
  chosenId,
  onChoose,
}: CredentialPageProps) {
  const credentials = useCredentialStore((s) => s.credentials);
  const loaded = useCredentialStore((s) => s.loaded);
  const error = useCredentialStore((s) => s.error);
  const loadAllCredentials = useCredentialStore((s) => s.loadAllCredentials);
  const { isOpen, vaultStatus } = useVault();
  const unchecked = useCredentialStore((s) => !!s.pendingChange && s.pendingChange.state !== "needs_password");
  const [search, setSearch] = useState("");
  const [fields, setFields] = useState<CredentialFieldRow[]>([]);
  const [fieldsError, setFieldsError] = useState<unknown>(null);
  const latestId = useRef<string | null>(null);

  const readFields = async (id: string) => {
    latestId.current = id;
    setFields([]);
    setFieldsError(null);
    try {
      const item = await readCredential(id);
      if (latestId.current === id) setFields(item?.fields ?? []);
    } catch (err) {
      console.error("Couldn't load the credential's fields", err);
      if (latestId.current === id) setFieldsError(err);
    }
  };

  useEffect(() => {
    void loadAllCredentials();
  }, [loadAllCredentials]);

  const term = search.trim().toLowerCase();
  const filtered = credentials.filter(
    (c) =>
      !c.damaged &&
      (c.name.toLowerCase().includes(term) || (c.service_name ?? "").toLowerCase().includes(term)),
  );
  const chosen = isOpen ? credentials.find((c) => c.id === chosenId) : undefined;

  const parts = (credential: CredentialRow) => {
    const schema = CREDENTIAL_FIELD_SCHEMAS[credential.type as CredentialType] || [];
    const own = fields.filter((f) => !schema.some((s) => s.key === f.field_key));
    return [
      ...schema.map((s) => ({ key: s.key, label: s.label })),
      ...own.map((f) => ({ key: f.field_key, label: f.field_label })),
    ];
  };

  let list;
  if (!isOpen) {
    list =
      vaultStatus === "locked" && !unchecked ? (
        <EmptyState
          compact
          icon={Lock}
          title="Your credentials are locked."
          description="Unlock the vault to choose one."
          action={
            <Button type="button" size="sm" onClick={() => void askUnlock("Unlock the vault to choose a credential.")}>
              <Lock />
              Unlock
            </Button>
          }
        />
      ) : (
        <VaultLocked text="Your credentials are locked." reason="Unlock the vault to choose a credential." />
      );
  } else if (!loaded && error) {
    list = (
      <Notice
        title="Couldn't load credentials"
        action={
          <Button type="button" size="sm" variant="outline" onClick={() => void loadAllCredentials()}>
            Try again
          </Button>
        }
      >
        {errorText(error)}
      </Notice>
    );
  } else if (!loaded) {
    list = <LoadingState compact label="Loading credentials" />;
  } else if (filtered.length === 0) {
    list = (
      <EmptyState
        compact
        icon={term ? Search : KeyRound}
        title={term ? `No credentials match “${search.trim()}”` : "No credentials yet"}
        description={term ? undefined : "Add one on the Credentials page first."}
        action={
          term ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => setSearch("")}>
              Show all credentials
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    list = (
      <PopoverRows className="-mx-2">
        {filtered.map((cred) => (
          <PopoverRow
            key={cred.id}
            icon={<Plate icon={TYPE_ICONS[cred.type] ?? KeyRound} />}
            sub={cred.service_name}
            value={
              <span className="flex items-center gap-2">
                <EnvironmentBadge environment={cred.environment} />
                <ChevronRight className="size-4" />
              </span>
            }
            onClick={() => {
              onChoose(cred.id);
              void readFields(cred.id);
            }}
          >
            {cred.name}
          </PopoverRow>
        ))}
      </PopoverRows>
    );
  }

  return (
    <StepSlide step={chosen ? 1 : 0} className="flex min-h-0 flex-col">
      {chosen ? (
        <>
          <DialogHead
            lead={TYPE_ICONS[chosen.type] ?? KeyRound}
            title={`Which part of “${chosen.name}”?`}
            description="It is read each time, so a change in Credentials works here too."
          />
          <DialogBody height={height} className="space-y-3">
            {fieldsError !== null && (
              <Notice
                title="Couldn't load all of its parts"
                action={
                  <Button type="button" size="sm" variant="outline" onClick={() => void readFields(chosen.id)}>
                    Try again
                  </Button>
                }
              >
                {errorText(fieldsError)}
              </Notice>
            )}
            <PopoverRows className="-mx-2">
              {parts(chosen).map((field, i) => (
                <PopoverRow
                  key={field.key}
                  autoFocus={i === 0}
                  icon={FIELD_ICONS[field.key] ?? Lock}
                  onClick={() => onSelect(chosen, field.key, field.label)}
                >
                  {field.label}
                </PopoverRow>
              ))}
            </PopoverRows>
          </DialogBody>
        </>
      ) : (
        <>
          <DialogHead lead={KeyRound} title="Use a saved credential" description={purpose} />
          <div
            className="shrink-0 px-6 pb-2"
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown") return;
              e.preventDefault();
              e.currentTarget.parentElement!.querySelector<HTMLElement>("[data-row]")?.focus();
            }}
          >
            <SearchField value={search} onChange={setSearch} label="Search credentials" placeholder="Find a credential" autoFocus />
          </div>
          <DialogBody height={height}>{list}</DialogBody>
        </>
      )}
      <DialogFoot
        left={
          (chosen || backLabel) && (
            <Button
              type="button"
              variant="ghost"
              className="text-blue-ink hover:text-blue-ink"
              onClick={() => (chosen ? onChoose(null) : onLeave())}
            >
              <ArrowLeft />
              {chosen ? "All credentials" : backLabel}
            </Button>
          )
        }
      >
        <Button type="button" variant="ghost" onClick={onLeave}>
          Cancel
        </Button>
      </DialogFoot>
    </StepSlide>
  );
}

/** The same as a dialog of its own, for a page. Inside a dialog, show `CredentialPage` in it. */
export function CredentialPicker({ open, onClose, onSelect }: { open: boolean; onClose: () => void; onSelect: Select }) {
  const [chosenId, setChosenId] = useState<string | null>(null);
  const close = () => {
    setChosenId(null);
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent
        size="md"
        onEscapeKeyDown={(e) => {
          if (!chosenId) return;
          e.preventDefault();
          setChosenId(null);
        }}
      >
        <CredentialPage
          chosenId={chosenId}
          onChoose={setChosenId}
          height={330}
          onLeave={close}
          onSelect={(...choice) => {
            onSelect(...choice);
            close();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
