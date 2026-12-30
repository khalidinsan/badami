import { useState } from "react";
import dayjs from "dayjs";
import { History, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Notice } from "@/components/settings/Notice";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/errors";
import { useCredentialStore, type VaultChange } from "@/stores/credentialStore";
import { openVaultDialog } from "./credentialsView";
import { itemName } from "./itemFilter";

const RESULTS: Record<VaultChange["state"], { tone: "success" | "warning" | "danger"; title: string; text: string }> = {
  saved: { tone: "success", title: "Done", text: "Your secrets are saved with the new settings." },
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
  not_verified: {
    tone: "danger",
    title: "Changed, but not everything is as it was",
    text: "Some items don't match the vault from before. Don't delete the recovery copy. Restoring it brings back the vault from before this change.",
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

/** In a small window the result can be below the fold of a dialog. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });

/** How a change of the whole vault ended. Never says done before it was checked. */
export function ChangeResult({
  change,
  onChecked,
}: {
  change: VaultChange;
  /** Gets the result after "Check again" */
  onChecked?: (change: VaultChange) => void;
}) {
  const { tone, title, text } = RESULTS[change.state];
  const { reason, backup } = change;
  const credentials = useCredentialStore((s) => s.credentials);
  const names = credentials.filter((c) => change.differs.includes(c.id)).slice(0, 5).map(itemName);
  const open = change.state === "uncertain" || change.state === "not_downloaded";
  return (
    <div ref={intoView}>
      <Notice tone={tone} title={title} actions={
          open ? (
            <CheckAgain onChecked={onChecked} />
          ) : (
            change.state === "not_verified" && (
              <Button size="sm" variant="outline" onClick={() => openVaultDialog("backups")}>
                <History />
                Recovery copies
              </Button>
            )
          )
        }>
        <p>{text}</p>
        {change.differs.length > 0 && (
          <p className="mt-1">
            {change.differs.length === 1 ? "1 item differs" : `${change.differs.length} items differ`}
            {names.length > 0 && `: ${names.join(", ")}`}.
          </p>
        )}
        {reason && <p className="mt-1">{errorText(reason)}</p>}
        {backup && change.state !== "rejected" && (
          <p className="mt-1">
            The recovery copy of {dayjs(backup.created_at).format("MMM D, HH:mm")} is on this computer, in
            Settings, Credential vault.
          </p>
        )}
      </Notice>
    </div>
  );
}

function CheckAgain({ onChecked }: { onChecked?: (change: VaultChange) => void }) {
  const checkPendingChange = useCredentialStore((s) => s.checkPendingChange);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const check = async () => {
    setBusy(true);
    setError("");
    try {
      const change = await checkPendingChange();
      if (onChecked) onChecked(change);
      // The notice goes away, so say why
      else if (change.state === "verified") toast.success("The vault change worked, and is checked");
      else if (change.state === "rejected") toast.info("The vault change didn't happen. Your vault is as it was.");
    } catch (err) {
      setError(`Couldn't look. ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" variant="outline" loading={busy} onClick={() => void check()}>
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
