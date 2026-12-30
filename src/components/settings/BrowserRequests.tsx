import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { PlugZap } from "lucide-react";
import { UnlockQuestion } from "@/components/credentials/UnlockDialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Notice, NoticeSlot } from "@/components/ui/notice";
import { Plate } from "@/components/ui/plate";
import { errorText, toastError } from "@/lib/errors";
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
      <BrowserUnlockDialog question={unlock} onClosed={() => setUnlock(null)} />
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
  const [answering, setAnswering] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  if (question && question !== shown) {
    setShown(question);
    setFailure(null);
  }
  if (!shown) return null;

  const answer = async (accept: boolean) => {
    if (!question || answering) return;
    // A second no closes this, also when the browser can't be told
    if (!accept && failure !== null) return onAnswered();
    setAnswering(true);
    setFailure(null);
    try {
      await invoke("browser_answer_pairing", { id: question.id, accept });
      onAnswered();
    } catch (err) {
      console.error("Couldn't answer the browser", err);
      setFailure(err);
    } finally {
      setAnswering(false);
    }
  };

  return (
    <AlertDialog
      open={!!question}
      onOpenChange={(open) => {
        if (!open) void answer(false);
      }}
    >
      <AlertDialogContent className="gap-0 text-center">
        <Plate icon={PlugZap} size="lg" className="motion-mark mx-auto" />
        <AlertDialogTitle className="mt-4">Connect {shown.browser}?</AlertDialogTitle>
        <AlertDialogDescription className="pt-2">
          Check that the extension shows the same number. A connected browser can fill and save your logins.
        </AlertDialogDescription>
        <p
          role="img"
          aria-label={`Number ${shown.code.split("").join(" ")}`}
          className="flex justify-center gap-1.5 pt-4 font-display text-2xl font-bold tabular-nums"
        >
          {shown.code.split("").map((digit, i) => (
            <span key={i} className="grid h-12 w-10 place-items-center rounded-xl bg-well nth-[4]:ml-2.5">
              {digit}
            </span>
          ))}
        </p>
        <p className="pt-3.5 text-xs text-muted-foreground">You didn't start this? Choose Don't connect.</p>
        <NoticeSlot className="pt-4 text-left">
          {failure !== null && <Notice title="Couldn't answer the browser">{errorText(failure)}</Notice>}
        </NoticeSlot>
        <div className="mt-5 flex gap-2.5">
          <Button variant="neutral" className="h-10 flex-1" disabled={answering} onClick={() => void answer(false)}>
            Don't connect
          </Button>
          <Button className="h-10 flex-1" loading={answering} onClick={() => void answer(true)}>
            {answering ? "Connecting" : failure !== null ? "Try again" : "Connect"}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The same dialog as `askUnlock`. Closing it refuses. */
function BrowserUnlockDialog({ question, onClosed }: { question: BrowserUnlock | null; onClosed: () => void }) {
  if (!question) return null;
  const { browser, site } = question;
  const close = () => {
    // The dialog is gone by then
    invoke("browser_refuse_unlock").catch((err) => toastError("Couldn't answer the browser", err));
    onClosed();
  };
  // Rust ends the question as soon as the vault is open
  return (
    <UnlockQuestion
      title={site ? `${browser} wants to fill ${site}` : `${browser} wants to use your vault`}
      description="Unlock Badami to go on, or close this to refuse."
      onClose={close}
    />
  );
}
