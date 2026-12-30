import { explainConnectionError, testServerLogin } from "@/lib/serverConnect";
import { useActivityStore } from "@/stores/activityStore";
import type { ServerCredentialRow } from "@/types/db";
import { openServerForm } from "./openServerForm";

/** The latest test of each server, so that the answer of an older one is ignored */
const runs = new Map<string, number>();

/** Sign in to a saved server and out again. The Island tells how it goes. */
export async function testServer(server: ServerCredentialRow) {
  const { startActivity, finishActivity, failActivity, dismissActivity } = useActivityStore.getState();
  const id = `server-test:${server.id}`;
  const run = (runs.get(id) ?? 0) + 1;
  runs.set(id, run);
  startActivity({
    id,
    title: `Testing ${server.name}`,
    detail: `Reaching ${server.host} and signing in`,
    slowDetail: "The server hasn't finished answering yet",
    // The login goes on, only its answer is dropped
    onCancel: () => {
      runs.set(id, run + 1);
      dismissActivity(id);
    },
  });
  try {
    await testServerLogin(server);
    if (runs.get(id) === run) finishActivity(id, { title: "It works", detail: `Badami could sign in to ${server.name}` });
  } catch (err) {
    if (runs.get(id) !== run) return;
    const { title, reason } = explainConnectionError(err, server);
    failActivity(id, {
      title,
      detail: reason,
      action: { label: "Edit", run: () => openServerForm({ server }) },
      secondary: { label: "Try again", run: () => void testServer(server) },
    });
  }
}
