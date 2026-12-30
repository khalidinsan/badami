import { useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { Pencil, RotateCw, Terminal, X } from "lucide-react";
import { Art } from "@/components/ui/art";
import { Button } from "@/components/ui/button";
import { EASE_LEAVE, EASE_OUT, GLIDE } from "@/components/ui/motion";
import { Plate } from "@/components/ui/plate";
import { Spinner } from "@/components/ui/spinner";
import type { SshSessionState } from "@/hooks/useSshSession";
import { explainConnectionError } from "@/lib/serverConnect";
import { cn } from "@/lib/utils";
import type { ServerCredentialRow } from "@/types/db";
import { secondsUntil } from "./sessionStatus";
import { formatClock, useNow } from "./useNow";

/** A short pane only has room for the title and the buttons. Its bar tells the rest. */
const SHORT_HIDDEN = "[@container(max-height:170px)]:hidden";

interface Words {
  title: string;
  text: string;
  /** The error as it was reported */
  raw?: string;
}

function describe(session: SshSessionState, server: ServerCredentialRow, now: number): Words {
  const { status, retry, ending, stepStartedAt } = session;
  if (retry && retry.at !== null) {
    const seconds = secondsUntil(retry.at, now);
    const problem =
      ending?.kind === "dropped" && ending.error !== undefined
        ? explainConnectionError(ending.error, server)
        : null;
    return {
      title: "Connection dropped",
      text: `Trying again in ${seconds} second${seconds === 1 ? "" : "s"}, attempt ${retry.attempt} of ${retry.max}. You get a new shell, and this output stays.`,
      raw: problem?.raw,
    };
  }
  if (status === "connecting" || status === "reconnecting") {
    const attempt = retry ? `Attempt ${retry.attempt} of ${retry.max}, ` : "";
    const elapsed = now - stepStartedAt;
    return {
      title: `${session.connectedOnce ? "Reconnecting" : "Connecting"} to ${server.name}`,
      text: `${attempt}${formatClock(elapsed)} so far.${elapsed >= 5000 ? " Slower than usual, the server hasn't answered yet." : ""}`,
    };
  }
  switch (ending?.kind) {
    case "failed": {
      const { title, reason, raw } = explainConnectionError(ending.error, server);
      return { title, text: reason, raw };
    }
    case "closed":
      return { title: "Session ended", text: "The shell closed, as it does after exit." };
    case "stopped":
      return { title: "Not connected", text: "You stopped reconnecting. This output stays until you close the session." };
    default: {
      const problem =
        ending?.kind === "dropped" && ending.error !== undefined
          ? explainConnectionError(ending.error, server)
          : null;
      const next =
        ending?.kind === "dropped" && ending.resumes
          ? "Badami tries again when you come back to this window or the network returns."
          : "Automatic reconnect is off in Settings, so reconnect when you're ready.";
      return {
        title: problem ? "Couldn't reconnect" : "Connection dropped",
        text: `${problem ? `${problem.reason} ` : ""}${next}`,
        raw: problem?.raw,
      };
    }
  }
}

/** Over the dimmed terminal while it is not connected. */
export function ReconnectCard({
  server,
  session,
  compact,
  focus,
  onReconnectNow,
  onReconnect,
  onStop,
  onEdit,
  onClose,
  onHide,
}: {
  server: ServerCredentialRow;
  session: SshSessionState;
  /** For a pane, which can be small */
  compact: boolean;
  /** Move the keyboard focus from the terminal to the card */
  focus: boolean;
  onReconnectNow: () => void;
  onReconnect: () => void;
  onStop: () => void;
  onEdit: () => void;
  onClose: () => void;
  onHide: () => void;
}) {
  const { status, retry, ending } = session;
  const trying = status === "connecting" || status === "reconnecting";
  const now = useNow(trying);
  const waiting = retry !== null && retry.at !== null;
  const { title, text, raw } = describe(session, server, now);

  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) cardRef.current?.focus();
    // Only when the card appears
  }, []);

  const gap = trying && !waiting ? 4 : 12;
  const size = compact ? "sm" : "default";
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      className={cn("absolute inset-0 z-10 flex overflow-y-auto bg-[#0b1430]/60", compact ? "p-2" : "p-4")}
    >
      <motion.section
        ref={cardRef}
        tabIndex={-1}
        aria-label={title}
        initial={{ scale: 0.94, y: 18 }}
        animate={{ scale: 1, y: 0, transition: { duration: 0.42, ease: EASE_OUT } }}
        exit={{ scale: 0.97, y: 8, transition: { duration: 0.17, ease: EASE_LEAVE } }}
        className={cn(
          "elev-pop m-auto flex w-full flex-col items-center bg-card text-center text-foreground outline-none",
          compact ? "max-w-[340px] gap-2 rounded-2xl px-3 py-2.5" : "max-w-[440px] gap-4 rounded-3xl px-6 py-5",
        )}
      >
        {ending?.kind === "closed" && !trying ? (
          // Nothing went wrong, so no broken plug
          <Plate icon={Terminal} size="lg" className={cn("motion-mark", compact && "hidden")} />
        ) : (
          <div
            className={cn("flex h-16 items-center justify-center [@media(max-height:640px)]:hidden", compact && "hidden")}
            aria-hidden
          >
            <motion.div animate={{ x: -gap }} transition={GLIDE}>
              <Art name="plug-left" className="h-auto w-24" />
            </motion.div>
            <motion.div animate={{ x: gap }} transition={GLIDE}>
              <Art name="plug-right" className="h-auto w-24" />
            </motion.div>
          </div>
        )}
        <div className="w-full space-y-1">
          {/* The countdown stays out of the live region, or it is read every second. */}
          <h2 role="status" className={cn("font-display font-bold", compact ? "text-[15px]" : "text-xl")}>
            {title}
          </h2>
          <p className={cn("text-ink-2", compact ? `text-xs ${SHORT_HIDDEN}` : "text-sm")}>{text}</p>
          {raw && <p className="font-mono text-xs break-words text-danger-ink">{raw}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {waiting ? (
            <Button size={size} onClick={onReconnectNow}>
              <RotateCw />
              Reconnect now
            </Button>
          ) : trying ? (
            <span className="inline-flex items-center gap-2 px-2 text-[13px] font-semibold text-blue-ink">
              <Spinner />
              Connecting
            </span>
          ) : (
            <Button size={size} onClick={onReconnect}>
              <RotateCw />
              {ending?.kind === "closed" ? "Open again" : session.connectedOnce ? "Reconnect" : "Try again"}
            </Button>
          )}
          {trying && (
            <Button variant="secondary" size={size} onClick={onStop}>
              <X />
              Stop
            </Button>
          )}
          {ending?.kind === "failed" && !trying && (
            <Button variant="secondary" size={size} onClick={onEdit}>
              <Pencil />
              Edit server
            </Button>
          )}
          {/* A pane has its own close button. */}
          {!compact && (
            <Button variant="ghost" onClick={onClose}>
              Close session
            </Button>
          )}
        </div>
        {session.connectedOnce && (
          <button
            type="button"
            onClick={onHide}
            className={cn(
              "rounded-md text-xs font-semibold text-blue-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
              SHORT_HIDDEN,
            )}
          >
            Hide this and read the output
          </button>
        )}
      </motion.section>
    </motion.div>
  );
}
