import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

let asked = false;

/** Send an OS notification if the user allows it. Asks once per session, and never throws. */
export async function notifyOs(title: string, body: string): Promise<boolean> {
  try {
    let granted = await isPermissionGranted();
    if (!granted && !asked) {
      asked = true;
      granted = (await requestPermission()) === "granted";
    }
    if (granted) sendNotification({ title, body });
    return granted;
  } catch (err) {
    console.error("OS notification failed", err);
    return false;
  }
}
