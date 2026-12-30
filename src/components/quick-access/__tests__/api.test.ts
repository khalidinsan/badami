import { afterEach, describe, expect, it, vi } from "vitest";
import { actionLabel, actionsFor, enterActionFor, shortcutFromKeys, shortcutKeys, type Hit } from "../api";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const item = (more: Partial<Hit> = {}): Hit => ({
  id: "1",
  type: "web_login",
  name: "GitHub",
  username: "me",
  url: null,
  urls: [],
  serviceName: null,
  hasPassword: true,
  hasTotp: false,
  favorite: false,
  group: "other",
  ...more,
});
const keys = (code: string, held: string[] = []) => ({
  code,
  metaKey: held.includes("meta"),
  ctrlKey: held.includes("ctrl"),
  altKey: held.includes("alt"),
  shiftKey: held.includes("shift"),
});
const on = (platform: string) => vi.stubGlobal("navigator", { userAgent: platform, platform });

afterEach(() => vi.unstubAllGlobals());

describe("what Enter does", () => {
  it("falls back to what the item has", () => {
    expect(enterActionFor(item(), "fill", "ready")).toBe("fill");
    expect(enterActionFor(item(), "password", "ready")).toBe("typePassword");
    // Without a username both are the same
    expect(enterActionFor(item({ username: null }), "password", "ready")).toBe("fill");
    expect(enterActionFor(item({ hasPassword: false, username: null }), "fill", "ready")).toBe("openItem");
    expect(enterActionFor(item({ hasPassword: false }), "copyPassword", "ready")).toBe("openItem");
  });

  it("copies where typing doesn't exist, and asks where it isn't allowed yet", () => {
    expect(enterActionFor(item(), "fill", "unsupported")).toBe("copyPassword");
    expect(actionsFor(item(), "unsupported")).not.toContain("typePassword");
    expect(enterActionFor(item(), "fill", "permission")).toBe("fill");
  });

  it("says what is really typed", () => {
    expect(actionLabel("fill", item())).toBe("Type username and password");
    expect(actionLabel("fill", item({ username: null }))).toBe("Type password");
    expect(actionLabel("fill", item({ hasPassword: false }))).toBe("Type username");
  });
});

describe("shortcuts", () => {
  it("records a combination by the place of the key, not by its character", () => {
    on("Macintosh");
    expect(shortcutFromKeys(keys("Space", ["meta", "shift"]))).toEqual({ text: "Command+Shift+Space", finished: true });
    expect(shortcutFromKeys(keys("ShiftLeft", ["meta", "shift"]))).toEqual({ text: "Command+Shift+", finished: false });
  });

  it("shows it like the keyboard of the system does", () => {
    on("Macintosh");
    expect(shortcutKeys("Command+Shift+Space")).toEqual(["⇧", "⌘", "Space"]);
    expect(shortcutKeys("Command+Control+KeyK")).toEqual(["⌃", "⌘", "K"]);
    on("Windows");
    expect(shortcutKeys("Control+Shift+Digit1")).toEqual(["Ctrl", "Shift", "1"]);
  });
});
