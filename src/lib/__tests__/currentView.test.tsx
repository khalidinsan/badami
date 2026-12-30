// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabActiveProvider } from "@/components/layout/TabActive";
import { addView } from "@/lib/aiChat";
import { getCurrentView, useShowing, type ShownItem } from "@/lib/currentView";
import { useAppTabStore } from "@/stores/appTabStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
const render = (node: ReactNode) => act(() => root.render(node));

function Shows({ item }: { item: ShownItem }) {
  useShowing(item);
  return null;
}

const tabId = () => useAppTabStore.getState().activeTabId;
const at = (id: string | null, isActive: boolean, items: ShownItem[]) => (
  <TabActiveProvider value={{ tabId: id, isActive }}>
    {items.map((item) => (
      <Shows key={item.kind} item={item} />
    ))}
  </TabActiveProvider>
);

const page: ShownItem = { kind: "page", id: "pg1", title: "Notes" };
const project: ShownItem = { kind: "project", id: "pr1", title: "Alpha" };

beforeEach(() => {
  root = createRoot(document.createElement("div"));
  useAppTabStore.getState().openPath("/projects/pr1");
});
afterEach(() => act(() => root.unmount()));

describe("getCurrentView", () => {
  it("lists what the visible page shows, from the outside in", () => {
    render(at(tabId(), true, [page, project]));
    expect(getCurrentView()).toEqual({ page: "project", items: [project, page] });
    render(null);
    expect(getCurrentView()?.items).toEqual([]);
  });

  it("leaves out pages that are only kept alive", () => {
    render(
      <>
        {at("another-tab", true, [project])}
        {at(tabId(), false, [page])}
      </>,
    );
    expect(getCurrentView()?.items).toEqual([]);
  });

  it("says nothing on the AI Chat page", () => {
    useAppTabStore.getState().openPath("/ai");
    expect(getCurrentView()).toBeNull();
  });
});

describe("addView", () => {
  const messages = [
    { role: "user", content: "first" },
    { role: "assistant", content: "ok" },
    { role: "user", content: "summarize this" },
  ];

  it("adds the view to the latest question only", () => {
    const [first, , last] = addView(messages, { page: "project", items: [page] });
    expect(first.content).toBe("first");
    expect(last.content).toContain('"id":"pg1"');
    expect(last.content).toMatch(/\]\nsummarize this$/);
    expect(messages[2].content).toBe("summarize this");
  });

  it("hides passwords in an open query", () => {
    const sql = "ALTER USER budi IDENTIFIED BY 'rahasia'";
    const items: ShownItem[] = [{ kind: "sql_query", title: "Query 1", details: { sql } }];
    const sent = JSON.stringify(addView(messages, { page: "database", items }));
    expect(sent).toContain("ALTER USER budi");
    expect(sent).not.toContain("rahasia");
  });
});
