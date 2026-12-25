import { useEffect } from "react";
import { usePomodoroStore } from "@/stores/pomodoroStore";
import { toastError } from "@/lib/errors";
import { useToday } from "./useToday";

/** Keeps the Pomodoro timer going. Mount it once, in the window that shows the timer. */
export function usePomodoro() {
  const running = usePomodoroStore((s) => s.endsAt !== null);
  const today = useToday();

  useEffect(() => {
    const sync = () => {
      const { status, tick, loadSettings } = usePomodoroStore.getState();
      tick();
      // The lengths can be changed in the main window.
      if (status === "idle") loadSettings().catch(console.error);
    };
    usePomodoroStore
      .getState()
      .loadSettings()
      .catch((err) => toastError("Couldn't load the Pomodoro settings", err));
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  // Also saves sessions that ended while the window was closed or the save failed.
  useEffect(() => {
    void usePomodoroStore.getState().saveEndedSessions();
  }, [today]);

  useEffect(() => {
    if (!running) return;
    const { tick } = usePomodoroStore.getState();
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [running]);
}
