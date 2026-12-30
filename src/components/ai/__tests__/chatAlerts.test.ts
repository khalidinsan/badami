import { beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { useActivityStore } from "@/stores/activityStore";
import { useAiChatStore } from "@/stores/aiChatStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import "@/components/ai/chatAlerts";

vi.mock("@/stores/aiChatStore", () => ({
  useAiChatStore: create(() => ({
    chats: {},
    activeId: "a",
    conversations: [],
    selectChat: (id: string) => useAiChatStore.setState({ activeId: id }),
  })),
}));

const status = () => useAiWidgetStore.getState().status;
const island = () => useActivityStore.getState().activities.find((a) => a.id.startsWith("ai:"));
const ask = (id: string, callId: string | null) =>
  useAiChatStore.setState({
    chats: {
      [id]: {
        messages: [],
        run: { approval: callId && { callId, approval: { title: "Delete?" } } },
      },
    },
  } as never);
const end = (id: string, content = "Done", stopping = false) => {
  if (stopping) {
    useAiChatStore.setState({ chats: { [id]: { messages: [], run: { stopping } } } } as never);
  }
  useAiChatStore.setState({
    chats: { [id]: { messages: [{ id: "m", role: "assistant", content }], run: null, notice: null } },
  } as never);
};

beforeEach(() => {
  useAppTabStore.getState().openPath("/ai");
  useAiWidgetStore.setState({ open: false });
  useAiChatStore.setState({ chats: {}, activeId: "a" });
  useActivityStore.setState({ activities: [] });
});

describe("a question in the Island", () => {
  it("stays quiet when the question is on screen", () => {
    ask("a", "1");
    expect(island()).toBeUndefined();
  });

  it("tells once about a chat that isn't on screen, and leads there", () => {
    ask("b", "1");
    const first = island();
    expect(first).toMatchObject({ state: "question", detail: "Delete?" });
    ask("b", "1");
    expect(island()).toBe(first);
    useAppTabStore.getState().openPath("/tasks");
    first!.action!.run();
    expect(useAiChatStore.getState().activeId).toBe("b");
    // On top of the page the user is on
    expect(useAiWidgetStore.getState().open).toBe(true);
    expect(useAppTabStore.getState().tabs.find((t) => t.type === "tasks")?.id).toBe(
      useAppTabStore.getState().activeTabId,
    );
    expect(island()).toBeUndefined();
  });

  it("goes away with the question, and comes back for the next one", () => {
    useAppTabStore.getState().openPath("/tasks");
    ask("a", "1");
    expect(island()?.state).toBe("question");
    ask("a", null);
    expect(island()?.state).toBe("working");
    ask("a", "2");
    expect(island()?.state).toBe("question");
  });

  it("stays quiet when the widget shows the question", () => {
    useAppTabStore.getState().openPath("/tasks");
    useAiWidgetStore.setState({ open: true });
    ask("a", "1");
    expect(island()).toBeUndefined();
    expect(status()).toBe("waiting");
  });
});

it("gives each running chat its own activity, so one can be stopped alone", () => {
  const stop = vi.fn();
  useAppTabStore.getState().openPath("/tasks");
  const run = { messages: [], run: { approval: null } };
  useAiChatStore.setState({ stop, chats: { a: run, b: run } } as never);
  const { activities } = useActivityStore.getState();
  expect(activities.map((a) => a.id)).toEqual(["ai:a", "ai:b"]);
  activities[1].onCancel!();
  expect(stop.mock.calls).toEqual([["b"]]);
});

describe("a reply that ends out of sight", () => {
  it("is marked until its chat is shown", () => {
    useAppTabStore.getState().openPath("/tasks");
    ask("b", null);
    expect(status()).toBe("running");
    end("b", "```sql\n```\n## **4 invoices** are [late](badami://task/t1)\nMore");
    expect(status()).toBe("unseen");
    expect(island()?.state).toBe("success");
    expect(useAiWidgetStore.getState().news?.text).toBe("4 invoices are late");
    useAiWidgetStore.setState({ open: true });
    expect(useAiChatStore.getState().activeId).toBe("b");
    expect(status()).toBe("idle");
    expect(useAiWidgetStore.getState().news).toBeNull();
  });

  it("is not news when the user stopped it", () => {
    useAppTabStore.getState().openPath("/tasks");
    ask("b", null);
    end("b", "Half", true);
    expect(status()).toBe("idle");
    expect(island()).toBeUndefined();
    expect(useAiWidgetStore.getState().news).toBeNull();
  });
});
