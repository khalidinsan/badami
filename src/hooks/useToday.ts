import { useEffect, useState } from "react";
import { today } from "@/lib/dateUtils";

/**
 * The local date as YYYY-MM-DD. Moves on after midnight, also in a window that
 * stays open for days or on a computer that was asleep.
 */
export function useToday(): string {
  const [date, setDate] = useState(today);

  useEffect(() => {
    const check = () => setDate(today());
    // Checked regularly, because a timer set for midnight fires late after sleep.
    const interval = setInterval(check, 30_000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  return date;
}
