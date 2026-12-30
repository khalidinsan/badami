import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useToday } from "@/hooks/useToday";
import { useTaskStore } from "@/stores/taskStore";
import * as projectQueries from "@/db/queries/projects";
import { onDataChanged, useDataChanged } from "@/lib/dataEvents";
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

// One list for every picker and menu of the window, loaded when the first one needs it
const useProjectRows = create<{ rows: ProjectRow[] }>(() => ({ rows: [] }));
let isLoaded = false;
let isListening = false;

async function loadProjectRows() {
  try {
    useProjectRows.setState({ rows: await projectQueries.getProjects() });
    isLoaded = true;
  } catch (err) {
    console.error("Failed to load projects", err);
  }
}

/** All projects, archived ones too, for menus of tasks. Empty until they have loaded. */
export function useAllProjects(): ProjectRow[] {
  useEffect(() => {
    if (!isListening) {
      isListening = true;
      onDataChanged(["projects"], () => void loadProjectRows());
      void loadProjectRows();
    } else if (!isLoaded) void loadProjectRows();
  }, []);
  return useProjectRows((s) => s.rows);
}

/** Active projects, for pickers and groups. */
export function useActiveProjects(): ProjectRow[] {
  const projects = useAllProjects();
  return useMemo(() => projects.filter((p) => p.status === "active"), [projects]);
}
