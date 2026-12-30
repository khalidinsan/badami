import { explainConnectionError } from "@/lib/serverConnect";
import { useActivityStore } from "@/stores/activityStore";
import { useServerSessionStore } from "@/stores/serverSessionStore";
import type { ServerCredentialRow } from "@/types/db";

/** Shows the connection of a files or code session in the Island. */
export function connectionReporter(sessionTabId: string, getServer: () => ServerCredentialRow) {
  const id = `server:${sessionTabId}`;
  const onOpen = () => useServerSessionStore.getState().showSession(sessionTabId);
  const activities = useActivityStore.getState;
  return {
    started: (again: boolean) =>
      activities().startActivity({
        id,
        title: `${again ? "Reconnecting" : "Connecting"} to ${getServer().name}`,
        detail: "Reaching the server and signing in",
        slowDetail: "No answer yet, still trying",
        // Closing the session is what stops it. A lost one still shows its files, so keep that.
        onCancel: again
          ? undefined
          : () => void useServerSessionStore.getState().closeTab(sessionTabId),
        onOpen,
      }),
    connected: () =>
      activities().finishActivity(id, {
        title: `Connected to ${getServer().name}`,
        detail: "Files are ready",
        onOpen,
      }),
    failed: (error: unknown, lost: boolean, retry: () => void) => {
      const server = getServer();
      const { title, raw } = explainConnectionError(error ?? "Not connected.", server);
      activities().failActivity(id, {
        title: lost ? `Lost the connection to ${server.name}` : title,
        detail: raw,
        action: { label: lost ? "Reconnect" : "Try again", run: retry },
        onOpen,
      });
    },
    closed: () => activities().dismissActivity(id),
  };
}
