import { addressOf } from "./page";
import { BadamiError, type FieldKind, type MenuMessage } from "./protocol";

/**
 * Which menu belongs to which page. A website could put a copy of the menu into itself, so a menu can only
 * do something with the word that the extension gave to its own script in that tab.
 */

export interface Menu {
  tabId: number;
  origin: string;
  host: string;
  kind: FieldKind;
}

const menus = new Map<string, Menu>();

export function dropMenus(tabId: number) {
  for (const [token, menu] of menus) if (menu.tabId === tabId) menus.delete(token);
}

export async function openMenu(kind: FieldKind, sender: chrome.runtime.MessageSender): Promise<string | null> {
  const url = await addressOf(sender);
  const tabId = sender.tab?.id;
  if (!url || tabId === undefined || sender.frameId !== 0) return null;
  dropMenus(tabId);
  const token = crypto.randomUUID();
  menus.set(token, { tabId, origin: url.origin, host: url.host, kind });
  return token;
}

export function menuOf(token: string, sender: chrome.runtime.MessageSender): Menu {
  const menu = menus.get(token);
  if (!menu || sender.tab?.id !== menu.tabId) throw new BadamiError("not_found", "This menu is closed.");
  return menu;
}

export const tellPage = (menu: Menu, message: MenuMessage) => chrome.tabs.sendMessage(menu.tabId, message, { frameId: 0 }).catch(() => {});

export async function closeMenu(menu: Menu) {
  dropMenus(menu.tabId);
  await tellPage(menu, { type: "menuClose" });
}
