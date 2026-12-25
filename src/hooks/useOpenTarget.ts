import { useCallback } from "react";
import { useRouter } from "@tanstack/react-router";
import { requestIntent, type IntentPage } from "@/lib/openIntent";
import { useAppTabStore } from "@/stores/appTabStore";
import { openDoctorEmitter, useLocalDevStore } from "@/stores/localDevStore";

const INTENT_PAGES: string[] = [
  "projects",
  "tasks",
  "servers",
  "credentials",
  "api",
  "database",
] satisfies IntentPage[];

/**
 * Open a path that can also name what to show there:
 * - `/tasks?selected=<id>` or `/tasks?list=overdue`, read by the Tasks route
 * - `/servers?selected=<id>` and the like, passed on through `useOpenIntent`
 * - `/tasks?create=1` or `/projects?create=1`
 * - `/projects/<id>?title=<name>`, the title of a new tab
 * - `/local-dev?run=start|stop|doctor`
 */
export function useOpenTarget() {
  const router = useRouter();
  return useCallback(
    (path: string) => {
      const { pathname, searchParams } = new URL(path, "http://badami");
      const { openPath } = useAppTabStore.getState();
      const page = pathname.split("/")[1];
      const run = searchParams.get("run");
      const selected = searchParams.get("selected");

      if (page === "local-dev" && run) {
        if (run === "start") void useLocalDevStore.getState().startStack();
        else if (run === "stop") void useLocalDevStore.getState().stopStack();
        else openDoctorEmitter.emit();
        return;
      }
      if (INTENT_PAGES.includes(page) && searchParams.get("create")) {
        requestIntent(page as IntentPage, { type: "create" });
      } else if (page === "tasks" && searchParams.size > 0) {
        // Before opening the tab: the root sees the path is already right and
        // doesn't navigate again without these params.
        void router.navigate({ to: "/tasks", search: Object.fromEntries(searchParams) as any });
      } else if (INTENT_PAGES.includes(page) && selected) {
        requestIntent(page as IntentPage, { type: "open", id: selected });
      }
      openPath(pathname, searchParams.get("title") ?? undefined);
    },
    [router],
  );
}
