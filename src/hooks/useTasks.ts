import { useEffect, useState } from "react";
import { useToday } from "@/hooks/useToday";
import { useTaskStore } from "@/stores/taskStore";
import * as projectQueries from "@/db/queries/projects";
import { useDataChanged } from "@/lib/dataEvents";
import type { ProjectRow } from "@/types/db";

function refresh() {
  const { silentLoadTasks, loadSmartListCounts, loadLabels } = useTaskStore.getState();
  void silentLoadTasks();
  void loadSmartListCounts();
  void loadLabels();
}

/** The task list, kept up to date with other screens and windows. */
export function useTasks() {
  const store = useTaskStore();

  const date = useToday();

  // Loads again when the date changes, because "Today" and "Overdue" do too.
  useEffect(() => {
    void store.loadTasks();
    void store.loadLabels();
    void store.loadSmartListCounts();
  }, [date]); // eslint-disable-line react-hooks/exhaustive-deps

  useDataChanged(["tasks"], refresh);

  return store;
}

/** Active projects, for pickers and groups. */
export function useActiveProjects(): ProjectRow[] {
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const load = () =>
    projectQueries
      .getProjects("active")
      .then(setProjects)
      .catch((err) => console.error("Failed to load projects", err));
  useEffect(() => void load(), []);
  useDataChanged(["projects"], load);
  return projects;
}
