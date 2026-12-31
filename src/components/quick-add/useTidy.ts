import { useEffect, useRef, useState } from "react";
import { errorText } from "@/lib/errors";
import { noteText } from "@/lib/quickAdd/note";
import { canTidy, tidyNote } from "@/lib/quickAdd/tidy";
import { useSettingsStore } from "@/stores/settingsStore";

interface Version {
  title: string;
  note: string;
}

export type TidyState =
  | { step: "idle" }
  | { step: "working" }
  | { step: "failed"; reason: string }
  /** `other` is the version that is not in the editor now. `edited`: the user went on writing. */
  | { step: "done"; showing: "before" | "after"; other: Version; edited: boolean };

const IDLE: TidyState = { step: "idle" };

/** Tidy up for one note: runs it, and keeps both versions until it is put back or another note comes. */
export function useTidy({
  title = "",
  onTitle,
  getNote,
  showNote,
}: {
  title?: string;
  onTitle?: (title: string) => void;
  getNote: () => string;
  showNote: (note: string) => void;
}) {
  const [state, setState] = useState<TidyState>(IDLE);
  const running = useRef<AbortController>(null);
  const shownText = useRef("");
  const latestTitle = useRef(title);
  latestTitle.current = title;
  // Read again when the settings change
  const isReady = useSettingsStore(canTidy);

  useEffect(() => () => running.current?.abort(), []);

  const current = (): Version => ({ title: latestTitle.current, note: getNote() });
  const show = (version: Version) => {
    shownText.current = noteText(version.note);
    showNote(version.note);
    if (version.title !== latestTitle.current) onTitle?.(version.title);
  };

  const run = async () => {
    const before = current();
    const request = new AbortController();
    running.current?.abort();
    running.current = request;
    setState({ step: "working" });
    try {
      const after = await tidyNote(before.title, before.note, request.signal);
      if (request.signal.aborted) return;
      const typed = latestTitle.current;
      // A title that was changed in the meantime is newer than both
      const isNewer = typed !== before.title;
      show(isNewer ? { ...after, title: typed } : after);
      const other = isNewer ? { ...before, title: typed } : before;
      setState({ step: "done", showing: "after", other, edited: false });
    } catch (err) {
      if (!request.signal.aborted) setState({ step: "failed", reason: errorText(err) });
    }
  };

  /** Stops it, or takes the strip away. The text stays as it is. */
  const close = () => {
    running.current?.abort();
    setState(IDLE);
  };

  const compare = (showing: "before" | "after") => {
    if (state.step !== "done" || state.showing === showing) return;
    const other = current();
    show(state.other);
    setState({ ...state, showing, other });
  };

  const putBack = () => {
    if (state.step === "done" && state.showing === "after") show(state.other);
    setState(IDLE);
  };

  const noteEdited = () => {
    // The editor also reports what it adds to a note by itself, such as an empty line at the end
    if (state.step !== "done" || state.edited || noteText(getNote()) === shownText.current) return;
    setState({ ...state, edited: true });
  };

  return { state, isReady, run, close, compare, putBack, noteEdited };
}
