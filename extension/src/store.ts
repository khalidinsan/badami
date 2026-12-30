import type { Settings } from "./protocol";

/** The only things kept on disk: the pairing token, settings, and hosts to never ask about. */

const DEFAULTS: Settings = { offerToSave: false, showCount: false, showInFields: false, neverSave: [] };

// Content scripts have no business here. Firefox has no such switch.
void chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });

export async function getToken(): Promise<string | undefined> {
  return (await chrome.storage.local.get<{ token?: string }>("token")).token;
}

export const setToken = (token: string) => chrome.storage.local.set({ token });
export const dropToken = () => chrome.storage.local.remove("token");

export async function getSettings(): Promise<Settings> {
  return { ...DEFAULTS, ...(await chrome.storage.local.get<{ settings?: Partial<Settings> }>("settings")).settings };
}

export async function changeSettings(change: Partial<Settings>) {
  await chrome.storage.local.set({ settings: { ...(await getSettings()), ...change } });
}

/** The switch in Badami as it was last heard. Off until Badami has said so, because it decides if pages are watched. */
export async function appOffersToSave(): Promise<boolean> {
  return (await chrome.storage.local.get<{ appOffersToSave?: boolean }>("appOffersToSave")).appOffersToSave === true;
}

export const setAppOffersToSave = (on: boolean) => chrome.storage.local.set({ appOffersToSave: on });

/** Both switches: the one here and the one in Badami. */
export const offersToSave = async () => (await getSettings()).offerToSave && (await appOffersToSave());

const EVERY_SITE = { origins: ["https://*/*", "http://*/*"] };
export const hasSiteAccess = () => chrome.permissions.contains(EVERY_SITE);
