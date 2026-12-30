import { useEffect } from "react";
import { usePomodoroStore } from "@/stores/pomodoroStore";

/** The Today window ends a phase within a second and says so. This window waits for it. */
const LET_TODAY_END_IT_MS = 3_000;

/** Keeps the timer in the Island going, also while the Today window is closed. */
export function useFocusTimer() {
  const running = usePomodoroStore((s) => s.endsAt !== null);
  useEffect(() => {
    if (!running) return;
    const update = () => {
      const { endsAt, tick } = usePomodoroStore.getState();
      if (endsAt === null) return;
      const over = Date.now() - endsAt;
      if (over < 0 || over > LET_TODAY_END_IT_MS) tick();
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [running]);
}
