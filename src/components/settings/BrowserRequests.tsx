import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Link2 } from "lucide-react";
import { VaultProblem } from "@/components/credentials/VaultGate";
import { VaultLockScreen } from "@/components/credentials/VaultLockScreen";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { LoadingState } from "@/components/ui/view-state";
import { useVault } from "@/hooks/useVault";
import { toastError } from "@/lib/errors";
import {
  getBrowserStatus,
  useRustEvent,
  type BrowserPairing,
  type BrowserUnlock,
} from "./browserLink";

/** Questions from browsers, on top of any page. Rust brings the window to the front. */
export function BrowserRequests() {
  const [pairing, setPairing] = useState<BrowserPairing | null>(null);
  const [unlock, setUnlock] = useState<BrowserUnlock | null>(null);
  useRustEvent("browser-pairing", setPairing);
  useRustEvent("browser-unlock", setUnlock);
  // Asked before this window was ready
  useEffect(() => {
    getBrowserStatus().then(
      (status) => {
        setPairing((present) => present ?? status.pairing);
        setUnlock((present) => present ?? status.unlock);
      },
      (err) => console.error("Couldn't read the browser status", err),
    );
  }, []);

  return (
    <>
      <PairingDialog question={pairing} onAnswered={() => setPairing(null)} />
      <UnlockDialog question={unlock} onClosed={() => setUnlock(null)} />
    </>
  );
}

function PairingDialog({
  question,
  onAnswered,
}: {
  question: BrowserPairing | null;
  onAnswered: () => void;
}) {
  // Keep the text while the dialog animates out
  const [shown, setShown] = useState(question);
  if (question && question !== shown) setShown(question);
  if (!shown) return null;

  const answer = (accept: boolean) => {
    if (!question) return;
    invoke("browser_answer_pairing", { id: question.id, accept }).catch((err) =>
      toastError("Couldn't answer the browser", err),
    );
    onAnswered();
  };

  return (
    <AlertDialog
      open={!!question}
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
    >
      <AlertDialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto data-[size=default]:sm:max-w-[440px]">
        <div className="flex items-center gap-3.5">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-blue-soft text-blue-ink">
            <Link2 className="size-5" />
          </span>
          <AlertDialogTitle className="min-w-0 leading-6 [overflow-wrap:anywhere]">
            Connect {shown.browser}?
          </AlertDialogTitle>
        </div>
        <AlertDialogDescription className="leading-5 text-ink-2">
          Check that the extension shows the same number. A connected browser can fill and save your logins.
        </AlertDialogDescription>
        <p
          aria-label={`Number ${shown.code.split("").join(" ")}`}
          className="rounded-2xl bg-well py-4 text-center font-mono text-3xl font-semibold tracking-[0.12em] tabular-nums"
        >
          {shown.code.slice(0, 3)} {shown.code.slice(3)}
        </p>
        <p className="text-xs text-muted-foreground">
          If you didn't start this in your browser, choose Don't connect.
        </p>
        <AlertDialogFooter className="flex-row flex-wrap justify-end pt-1">
          <AlertDialogCancel>Don't connect</AlertDialogCancel>
          {/* Not a closing button, which would also refuse */}
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault();
              answer(true);
            }}
          >
            Connect
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function UnlockDialog({
  question,
  onClosed,
}: {
  question: BrowserUnlock | null;
  onClosed: () => void;
}) {
  const { vaultStatus } = useVault();
  const [shown, setShown] = useState(question);
  if (question && question !== shown) setShown(question);
  if (!shown) return null;

  const close = () => {
    invoke("browser_refuse_unlock").catch((err) => toastError("Couldn't answer the browser", err));
    onClosed();
  };

  return (
    <Dialog
      open={!!question}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="flex max-h-[calc(100vh-2rem)] flex-col gap-2 sm:max-w-[440px]">
        <DialogTitle className="pr-8 text-base [overflow-wrap:anywhere]">
          {shown.site ? `${shown.browser} wants to fill ${shown.site}` : `${shown.browser} wants to use your vault`}
        </DialogTitle>
        <DialogDescription>Unlock Badami to go on, or close this to refuse.</DialogDescription>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {vaultStatus === "error" ? (
            <VaultProblem />
          ) : vaultStatus === "unknown" ? (
            <LoadingState label="Opening the vault" />
          ) : (
            // Rust closes this as soon as the vault is open
            <VaultLockScreen opened={vaultStatus === "unlocked"} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
