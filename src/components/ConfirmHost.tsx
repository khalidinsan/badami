import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, CircleQuestionMark, Trash2, TriangleAlert, X } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { NoticeSlot, Notice } from "@/components/ui/notice";
import { Plate, type Tone } from "@/components/ui/plate";
import { useConfirmStore, type PendingConfirm, type QuestionFact, type QuestionTone } from "@/lib/confirm";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

const PLATE: Record<QuestionTone, Tone> = { blue: "blue", amber: "warning", coral: "danger" };
const isDelete = (label: string) => /^(delete|remove|clear)\b/i.test(label);

/** Shows the questions asked through `confirmAction` and `askUnsaved`. Mount once per window. */
export function ConfirmHost() {
  const pending = useConfirmStore((s) => s.queue[0]);
  // Keep the text while the dialog animates out
  const [shown, setShown] = useState(pending);
  if (pending && pending !== shown) setShown(pending);
  const busy = useRef(false);
  if (!shown) return null;

  return (
    <AlertDialog
      open={!!pending}
      onOpenChange={(open) => {
        if (!open && !busy.current) pending?.resolve("cancel");
      }}
    >
      <AlertDialogContent
        className="gap-0 overflow-hidden p-0"
        // Not earlier: only from here on Radix gets the focus back when a closing menu takes it
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          focusAnswer(e.currentTarget as HTMLElement);
        }}
        {...(!shown.description && { "aria-describedby": undefined })}
      >
        <Questions question={shown} busy={busy} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A field of the question, else the safe answer when something is lost, else the main one */
function focusAnswer(frame: HTMLElement) {
  const target = frame.querySelector<HTMLElement>("[data-autofocus]") ?? frame.querySelector<HTMLElement>("[data-answer]");
  target?.focus({ preventScroll: true });
}

/** Lives as long as the frame. The next question of the queue fades in, the frame stays. */
function Questions({ question, busy }: { question: PendingConfirm; busy: React.RefObject<boolean> }) {
  const first = useRef(question.id);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The first one gets its focus when the frame opens
    if (question.id === first.current) return;
    const frame = requestAnimationFrame(() => root.current && focusAnswer(root.current));
    return () => cancelAnimationFrame(frame);
  }, [question.id]);
  return (
    <div ref={root} className="flex min-h-0 flex-col">
      <Question key={question.id} question={question} busy={busy} />
    </div>
  );
}

function Question({ question, busy }: { question: PendingConfirm; busy: React.RefObject<boolean> }) {
  const { title, description, confirmLabel, altLabel, destructive, facts, body, run, resolve } = question;
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const failed = failure !== null;

  const tone = question.tone ?? (destructive ? "coral" : "blue");
  const icon =
    question.icon ??
    (isDelete(confirmLabel) && destructive ? Trash2 : tone === "blue" ? CircleQuestionMark : TriangleAlert);
  const cancelLabel = question.cancelLabel ?? (/^delete\b/i.test(confirmLabel) ? "Keep it" : "Cancel");

  const confirm = async () => {
    if (!run) return resolve("confirm");
    busy.current = true;
    setRunning(true);
    setFailure(null);
    try {
      await run();
      busy.current = false;
      resolve("confirm");
    } catch (err) {
      console.error(question.failedTitle ?? title, err);
      busy.current = false;
      setFailure(err);
      setRunning(false);
    }
  };

  const cancel = (
    <Button
      data-answer={destructive ? "" : undefined}
      variant={altLabel ? "ghost" : "neutral"}
      className={altLabel ? "mt-1.5 h-9 w-full" : "h-10 min-w-0 flex-1"}
      disabled={running}
      onClick={() => resolve("cancel")}
    >
      {cancelLabel}
    </Button>
  );

  return (
    <div className="flex min-h-0 animate-[ov-fade-in_160ms_ease-out] flex-col px-6 pt-6 pb-5 text-center">
      <Plate icon={icon} tone={PLATE[tone]} size="lg" className="motion-mark mx-auto" />
      <AlertDialogTitle className="mt-4 shrink-0">{title}</AlertDialogTitle>
      <div className="relative -mx-6 min-h-0 overflow-y-auto px-6">
        {description && (
          <AlertDialogDescription className="pt-2 break-words whitespace-pre-line">{description}</AlertDialogDescription>
        )}
        {facts && facts.length > 0 && (
          <ul className="mt-4 space-y-2 rounded-2xl bg-well px-4 py-3 text-left text-[13px] leading-[18px] text-ink-2">
            {facts.map((fact, i) => (
              <Fact key={i} fact={fact} />
            ))}
          </ul>
        )}
        {body && <div className="pt-4 text-left">{body}</div>}
      </div>
      <NoticeSlot className="pt-4">
        {failed && (
          <Notice
            icon={CircleAlert}
            title={question.failedTitle ?? "That didn't work"}
            className="text-left"
          >
            {errorText(failure)}
          </Notice>
        )}
      </NoticeSlot>
      <div className="mt-5 flex shrink-0 gap-2.5">
        {altLabel ? (
          <Button variant="neutral" className="h-10 min-w-0 flex-1" disabled={running} onClick={() => resolve("alt")}>
            {altLabel}
          </Button>
        ) : (
          cancel
        )}
        <Button
          data-answer={destructive ? undefined : ""}
          variant={destructive ? "danger" : "default"}
          className="h-10 min-w-0 flex-1"
          loading={running}
          onClick={() => void confirm()}
        >
          {running ? (question.runningLabel ?? "Working") : failed ? "Try again" : confirmLabel}
        </Button>
      </div>
      {altLabel && cancel}
    </div>
  );
}

function Fact({ fact: { icon, text } }: { fact: QuestionFact }) {
  const Icon = icon === "gone" ? X : icon === "stays" ? Check : icon;
  return (
    <li className="flex items-start gap-2.5">
      {Icon && (
        <Icon
          className={cn(
            "mt-px size-4 shrink-0",
            icon === "gone" ? "text-danger-ink" : icon === "stays" ? "text-success-ink" : "text-ink-2",
          )}
        />
      )}
      <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
    </li>
  );
}
