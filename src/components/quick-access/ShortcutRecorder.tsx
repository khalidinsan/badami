import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Keys } from "@/components/ui/keys";
import { errorText } from "@/lib/errors";
import { shortcutFromKeys, shortcutKeys } from "./api";

/** Shows the shortcut, and records a new one. */
export function ShortcutRecorder<Status>({
  name,
  shortcut,
  setShortcut,
  pauseShortcut,
  onSaved,
  onRecording,
  onError,
}: {
  /** What it opens, such as "Quick Access" */
  name: string;
  shortcut: string;
  /** Rejects with the reason when it can't be used */
  setShortcut: (shortcut: string) => Promise<Status>;
  pauseShortcut: (paused: boolean) => Promise<void>;
  onSaved: (status: Status) => void;
  onRecording: (recording: boolean) => void;
  /** Why a combination can't be used, or empty when a new try starts */
  onError: (text: string) => void;
}) {
  const [recording, setRecordingState] = useState(false);
  const setRecording = (on: boolean) => {
    setRecordingState(on);
    onRecording(on);
  };
  const [pressed, setPressed] = useState("");

  useEffect(() => {
    if (!recording) return;
    let done = false;
    // Otherwise the present shortcut would open the window
    const paused = pauseShortcut(true).catch(() => {});

    const onKeyDown = async (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || done) return;
      if (e.key === "Escape") return setRecording(false);
      const { text, finished } = shortcutFromKeys(e);
      setPressed(text);
      if (!finished) return;
      done = true;
      try {
        await paused;
        onSaved(await setShortcut(text));
      } catch (err) {
        onError(errorText(err));
      }
      setRecording(false);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!done) setPressed(shortcutFromKeys({ ...modifiers(e), code: "" }).text);
    };
    const onBlur = () => {
      if (done) return;
      onError("Nothing was recorded. macOS or another app may already use that shortcut.");
      setRecording(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      setPressed("");
      void paused.then(() => pauseShortcut(false)).catch(() => {});
    };
    // The callbacks only set state or call Rust
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  return (
    <div className="flex shrink-0 items-center gap-2">
      <span aria-live="polite">
        {recording ? (
          <span className="motion-page flex h-9 items-center gap-2 rounded-xl border-[1.5px] border-primary bg-blue-soft px-3 text-[13px] font-medium text-blue-ink ring-4 ring-ring/25">
            <span className="size-2 rounded-full bg-primary" />
            {pressed ? <Keys keys={shortcutKeys(pressed)} /> : "Press the new shortcut"}
          </span>
        ) : (
          <Keys keys={shortcutKeys(shortcut)} className="[&_kbd]:h-7 [&_kbd]:min-w-7 [&_kbd]:px-2 [&_kbd]:text-xs" />
        )}
      </span>
      <Button
        size="sm"
        variant={recording ? "ghost" : "secondary"}
        aria-label={recording ? "Cancel recording" : `Change the ${name} shortcut`}
        onClick={() => {
          onError("");
          setRecording(!recording);
        }}
      >
        {recording ? "Cancel" : "Change"}
      </Button>
    </div>
  );
}

const modifiers = ({ metaKey, ctrlKey, altKey, shiftKey }: KeyboardEvent) => ({
  metaKey,
  ctrlKey,
  altKey,
  shiftKey,
});
