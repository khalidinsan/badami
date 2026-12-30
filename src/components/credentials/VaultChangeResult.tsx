import { useState } from "react";
import dayjs from "dayjs";
import { History, RotateCw } from "lucide-react";
import { Notice } from "@/components/settings/Notice";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/lib/confirm";
import { errorText } from "@/lib/errors";
import { useActivityStore } from "@/stores/activityStore";
import {
  useCredentialStore,
  type VaultChange,
  type VaultDifference,
} from "@/stores/credentialStore";
import { openVaultDialog } from "./credentialsView";

const RESULTS: Record<
  VaultChange["state"],
  { tone: "success" | "warning" | "danger"; title: string; text: string }
> = {
  saved: {
    tone: "success",
    title: "Done",
    text: "Your secrets are saved with the new settings.",
  },
  verified: {
    tone: "success",
    title: "Done and checked",
    text: "Badami read everything back, decrypted it, and compared it with the vault from before.",
  },
  rejected: {
    tone: "danger",
    title: "Nothing was changed",
    text: "Your vault is as it was.",
  },
  incomplete: {
    tone: "warning",
    title: "Not everything can come back",
    text: "Nothing was changed yet.",
  },
  not_verified: {
    tone: "danger",
    title: "The vault isn't what it should be after this change",
    text: "It stays closed until you decide. The recovery copy brings back the vault from before the change.",
  },
  needs_password: {
    tone: "warning",
    title: "Your master password is needed to check the change",
    text: "The change arrived. Unlock the vault in Credentials, and Badami compares it with the vault from before.",
  },
  uncertain: {
    tone: "warning",
    title: "It isn't known yet whether this worked",
    text: "The sync server didn't answer in time, so the change may or may not be there. The vault stays closed until Badami has looked again.",
  },
  not_downloaded: {
    tone: "warning",
    title: "Changed on the server, not checked here yet",
    text: "The sync server has the change. This computer still has to download and check it. Until then the vault stays closed.",
  },
};

const WHAT: Record<VaultDifference["what"], [one: string, many: string]> = {
  missing: ["1 item is missing", "items are missing"],
  changed: ["1 item isn't what it was", "items aren't what they were"],
  edited: ["1 item was changed again since", "items were changed again since"],
  link: ["1 link or key isn't back", "links or keys aren't back"],
};

function describe(
  differs: VaultDifference[],
  what: VaultDifference["what"],
): string | null {
  const found = differs.filter((d) => d.what === what);
  if (found.length === 0) return null;
  const names = found.flatMap((d) => d.name || []);
  const [one, many] = WHAT[what];
  const list =
    names.length > 0
      ? `: ${names.slice(0, 5).join(", ")}${names.length > 5 ? " and more" : ""}`
      : "";
  return `${found.length === 1 ? one : `${found.length} ${many}`}${list}.`;
}

/** Rejects when it didn't work. */
async function confirmAsItIs() {
  const confirmed = await confirmAction({
    title: "Use the vault as it is?",
    description:
      "Badami stops comparing it with the vault from before. The recovery copy stays on this computer, and you can restore it later.",
    confirmLabel: "Use it as it is",
    cancelLabel: "Keep it closed",
    destructive: true,
  });
  if (confirmed) await useCredentialStore.getState().acceptChange();
}

/** In a small window the result can be below the fold of a dialog. */
const intoView = (el: HTMLElement | null) =>
  el?.scrollIntoView?.({ block: "nearest" });

/** How a change of the whole vault ended. Never says done before it was checked. */
export function ChangeResult({
  change,
  onChecked,
}: {
  change: VaultChange;
  /** Gets the result after "Check again" */
  onChecked?: (change: VaultChange) => void;
}) {
  const [failure, setFailure] = useState("");
  const { tone, title, text } = RESULTS[change.state];
  const { reason, backup } = change;
  const differs = (["missing", "changed", "edited", "link"] as const).flatMap(
    (what) => describe(change.differs, what) ?? [],
  );
  const undecided = change.state === "not_verified";
  const open =
    undecided ||
    change.state === "uncertain" ||
    change.state === "not_downloaded";
  return (
    <div ref={intoView}>
      <Notice
        tone={tone}
        title={title}
        actions={
          open && (
            <>
              <CheckAgain onChecked={onChecked} />
              <Button
                size="sm"
                variant="outline"
                onClick={() => openVaultDialog("backups")}
              >
                <History />
                Restore the copy
              </Button>
              {undecided && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setFailure("");
                    confirmAsItIs().catch((err) =>
                      setFailure(
                        `Couldn't use the vault as it is. ${errorText(err)}`,
                      ),
                    );
                  }}
                >
                  Use it as it is
                </Button>
              )}
            </>
          )
        }
      >
        <p>{text}</p>
        {failure && (
          <p role="alert" className="mt-1 font-semibold text-danger-ink">
            {failure}
          </p>
        )}
        {differs.map((text) => (
          <p key={text} className="mt-1">
            {text}
          </p>
        ))}
        {change.missing.length > 0 && (
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {change.missing.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        )}
        {reason && <p className="mt-1">{errorText(reason)}</p>}
        {backup && change.state !== "rejected" && (
          <p className="mt-1">
            The recovery copy of{" "}
            {dayjs(backup.created_at).format("MMM D, HH:mm")} is on this
            computer, in Settings, Credential vault.
          </p>
        )}
      </Notice>
    </div>
  );
}

function CheckAgain({
  onChecked,
}: {
  onChecked?: (change: VaultChange) => void;
}) {
  const checkPendingChange = useCredentialStore((s) => s.checkPendingChange);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const check = async () => {
    setBusy(true);
    setError("");
    try {
      const { finishActivity, failActivity } = useActivityStore.getState();
      const change = await checkPendingChange();
      if (onChecked) onChecked(change);
      // The notice goes away, so say why
      else if (change.state === "verified") {
        finishActivity("vault", {
          title: "The vault change worked",
          detail: "Every item was checked",
        });
      } else if (change.state === "rejected") {
        failActivity("vault", {
          title: "The vault change didn't happen",
          detail: "Your vault is as it was",
        });
      }
    } catch (err) {
      setError(`Couldn't look. ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        loading={busy}
        onClick={() => void check()}
      >
        <RotateCw />
        {busy ? "Asking the server" : "Check again"}
      </Button>
      {error && (
        <span role="alert" className="self-center">
          {error}
        </span>
      )}
    </>
  );
}

/** Stays until the end of the last change is known, also after a restart. */
export function PendingChange({ className }: { className?: string }) {
  const change = useCredentialStore((s) => s.pendingChange);
  return (
    change && (
      <div className={className}>
        <ChangeResult change={change} />
      </div>
    )
  );
}
