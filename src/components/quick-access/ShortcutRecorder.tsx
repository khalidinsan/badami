import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/errors";
import { Keys } from "./Keys";
import { quickAccess, shortcutFromKeys, shortcutKeys, type Status } from "./api";

/** Shows the shortcut, and records a new one. */
export function ShortcutRecorder({
  shortcut,
  onSaved,
  onError,
}: {
  shortcut: string;
  onSaved: (status: Status) => void;
  /** Why a combination can't be used, or empty when a new try starts */
  onError: (text: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [pressed, setPressed] = useState("");

  useEffect(() => {
    if (!recording) return;
    let done = false;
    // Otherwise the present shortcut would open the window
    const paused = quickAccess.pauseShortcut(true).catch(() => {});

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
        onSaved(await quickAccess.setShortcut(text));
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
      void paused.then(() => quickAccess.pauseShortcut(false)).catch(() => {});
    };
    // The callbacks only set state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  return (
    <div className="flex shrink-0 items-center gap-2">
      <span aria-live="polite">
        {recording && !pressed ? (
          <span className="text-xs text-ink-2">Press the new shortcut</span>
        ) : (
          <Keys keys={shortcutKeys(recording ? pressed : shortcut)} />
        )}
      </span>
      <Button
        size="sm"
        variant={recording ? "ghost" : "secondary"}
        aria-label={recording ? "Cancel recording" : "Change the Quick Access shortcut"}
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
