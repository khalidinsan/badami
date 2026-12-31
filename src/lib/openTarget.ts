import { invoke } from "@tauri-apps/api/core";
import { openSettings } from "@/components/settings/openSettings";
import { getServerById } from "@/db/queries/servers";
import { toastError } from "@/lib/errors";
import { requestIntent, type IntentPage } from "@/lib/openIntent";
import { quickAddWindow } from "@/lib/quickAdd/window";
import { useAppTabStore } from "@/stores/appTabStore";
import { openDoctorEmitter, useLocalDevStore } from "@/stores/localDevStore";
import { SERVERS_PAGE, useServerSessionStore, type SessionType } from "@/stores/serverSessionStore";
import { showProjectSection } from "@/stores/projectViewStore";
import type { SmartListType } from "@/types/task";

const INTENT_PAGES: string[] = [
  "projects",
  "tasks",
  "servers",
  "credentials",
  "api",
  "database",
  "local-dev",
  "shelf",
] satisfies IntentPage[];

/**
 * Open a path that can also name what to show there:
 * - `/servers?selected=<id>` and the like, passed on through `useOpenIntent`
 * - `/servers?selected=<id>&session=terminal|files|ide`, connects at once
 * - `/tasks?list=overdue`
 * - `/tasks?create=1` or `/projects?create=1`
 * - `/credentials?import=1`
 * - `/projects/<id>?title=<name>`, the title of a new tab
 * - `/quick-access`, the small window, or its settings when it is off
 * - `/quick-add`, the small window, or its settings when it is off
 * - `/local-dev?selected=<site name>` or `/local-dev?run=start|stop|doctor`
 */
export function openTarget(path: string) {
  const { pathname, searchParams } = new URL(path, "http://badami");
  const [, page, projectId, projectPart] = pathname.split("/");
  const run = searchParams.get("run");
  const selected = searchParams.get("selected");
  const list = searchParams.get("list");

  if (page === "quick-access") {
    invoke<boolean>("quick_access_open").then(
      (opened) => !opened && openSettings("quickaccess"),
      (err) => toastError("Couldn't open Quick Access", err),
    );
    return;
  }
  if (page === "quick-add") {
    showQuickAdd().then(
      (shown) => !shown && openSettings("quickadd"),
      (err) => toastError("Couldn't open Quick add", err),
    );
    return;
  }
  if (page === "local-dev" && run) {
    if (run === "start") void useLocalDevStore.getState().startStack();
    else if (run === "stop") void useLocalDevStore.getState().stopStack();
    else openDoctorEmitter.emit();
    return;
  }
  const session = searchParams.get("session") as SessionType | null;
  if (page === "servers" && selected && session) {
    void openServer(selected, session);
    return;
  }
  if (INTENT_PAGES.includes(page)) {
    if (searchParams.get("create")) requestIntent(page as IntentPage, { type: "create" });
    else if (selected) requestIntent(page as IntentPage, { type: "open", id: selected });
  }
  if (page === "credentials" && searchParams.get("import")) requestIntent("credentials", { type: "import" });
  if (page === "tasks" && list) requestIntent("tasks", { type: "list", list: list as SmartListType });
  if (page === "local-dev" && selected) useLocalDevStore.getState().setTab("sites");
  if (page === "projects" && projectPart === "pages") showProjectSection(projectId, "content");
  useAppTabStore.getState().openPath(pathname, searchParams.get("title") ?? undefined);
}

/** False when it is turned off */
export async function showQuickAdd(): Promise<boolean> {
  const { enabled } = await quickAddWindow.status();
  if (enabled) await quickAddWindow.show();
  return enabled;
}

async function openServer(id: string, session: SessionType) {
  try {
    const server = await getServerById(id);
    if (!server) throw new Error("The server no longer exists.");
    useServerSessionStore.getState().openSession(server, session, SERVERS_PAGE);
    useAppTabStore.getState().openPath("/servers");
  } catch (err) {
    toastError("Couldn't open the server", err);
  }
}
