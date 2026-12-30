// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { invoke } from "@tauri-apps/api/core";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RuntimeCard } from "@/components/local-dev/RuntimeCard";
import { useLocalDevStore } from "@/stores/localDevStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const initialState = useLocalDevStore.getState();
const mounted: Array<{ root: Root; host: HTMLElement }> = [];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  useLocalDevStore.setState(initialState, true);
  // Loading: nothing answers yet.
  vi.mocked(invoke).mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  for (const { root, host } of mounted.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  vi.restoreAllMocks();
});

async function renderCard(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ root, host });
  await act(async () => {
    root.render(
      <TooltipProvider>
        <RuntimeCard />
      </TooltipProvider>,
    );
  });
  return host;
}

function button(host: HTMLElement, label: string) {
  return Array.from(host.querySelectorAll("button")).find((b) =>
    (b.textContent ?? "").includes(label),
  );
}

describe("RuntimeCard", () => {
  it("shows loading, not an empty state, until the versions answer", async () => {
    const text = (await renderCard()).textContent ?? "";
    expect(text).toContain("Loading installed versions");
    expect(text).toContain("Checking where the database lives");
    expect(text).not.toContain("Nothing is installed yet");
  });

  it("shows the empty state once an empty list loaded", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      command === "ld_provision_status"
        ? Promise.resolve({ manifest: {}, roles: [], notes: [] })
        : new Promise(() => {}),
    );
    const text = (await renderCard()).textContent ?? "";
    expect(text).toContain("Nothing is installed yet");
    expect(text).not.toContain("Loading installed versions");
  });

  it("reports failed loads with a way to retry", async () => {
    vi.mocked(invoke).mockRejectedValue("disk is locked");
    const host = await renderCard();
    const text = host.textContent ?? "";
    expect(text).toContain("Couldn't load the installed versions");
    expect(text).toContain("Couldn't check where the database lives");
    expect(text).toContain("disk is locked");
    expect(text).not.toContain("Nothing is installed yet");
    expect(button(host, "Try again")).toBeDefined();
  });

  it("offers the add action", async () => {
    expect(button(await renderCard(), "Add version")).toBeDefined();
  });

  it("offers the PATH action when nothing is installed", async () => {
    // The panel must exist even with no store data, or the control disappears
    // for the one case that needs it: a fresh install with nothing on PATH.
    const add = button(await renderCard(), "Add to PATH");
    expect(add).toBeDefined();
    // Nothing is installed yet, so the action cannot be usable.
    expect(add?.hasAttribute("disabled")).toBe(true);
  });
});
