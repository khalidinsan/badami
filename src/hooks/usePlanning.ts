import { useEffect, useRef } from "react";
import { usePlanningStore } from "@/stores/planningStore";
import { useDataChanged } from "@/lib/dataEvents";
import { useToday } from "./useToday";

/** The planning store, kept in step with other screens and with the calendar day. */
export function usePlanning() {
  const today = useToday();
  const previousToday = useRef<string>(undefined);

  useEffect(() => {
    const { selectedDate, selectDate, refresh } = usePlanningStore.getState();
    // Follow the day only when the user was looking at today.
    if (!previousToday.current || selectedDate === previousToday.current) selectDate(today);
    if (previousToday.current) refresh();
    previousToday.current = today;
  }, [today]);

  useDataChanged(["tasks", "projects"], () => void usePlanningStore.getState().refresh());

  return usePlanningStore();
}
