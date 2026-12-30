import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast, type Action } from "sonner";
import { create } from "zustand";
import { useAiChatStore } from "@/stores/aiChatStore";
import { useAppTabStore } from "@/stores/appTabStore";
import { useAiWidgetStore } from "@/stores/aiWidgetStore";
import "@/components/ai/chatAlerts";

vi.mock("sonner", () => ({ toast: { warning: vi.fn(), dismiss: vi.fn() } }));
vi.mock("@/stores/aiChatStore", () => ({
  useAiChatStore: create(() => ({
    chats: {},
    activeId: "a",
    conversations: [],
    selectChat: (id: string) => useAiChatStore.setState({ activeId: id }),
  })),
}));

const status = () => useAiWidgetStore.getState().status;
const ask = (id: string, callId: string | null) =>
  useAiChatStore.setState({
    chats: { [id]: { run: { approval: callId && { callId, approval: { title: "Delete?" } } } } },
  } as never);

beforeEach(() => {
  ask("a", null);
  useAiChatStore.setState({ activeId: "a" });
  useAiWidgetStore.setState({ open: false });
  useAppTabStore.getState().openPath("/ai");
  vi.clearAllMocks();
});

describe("approval toasts", () => {
  it("stays quiet when the question is on screen", () => {
    ask("a", "1");
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("tells once about a chat that isn't on screen, and leads there", () => {
    ask("b", "1");
    ask("b", "1");
    expect(toast.warning).toHaveBeenCalledTimes(1);
    const { action } = vi.mocked(toast.warning).mock.calls[0][1]!;
    useAppTabStore.getState().openPath("/tasks");
    (action as Action).onClick({} as never);
    expect(useAiChatStore.getState().activeId).toBe("b");
    // On top of the page the user is on
    expect(useAiWidgetStore.getState().open).toBe(true);
    expect(useAppTabStore.getState().tabs.find((t) => t.type === "tasks")?.id).toBe(
      useAppTabStore.getState().activeTabId,
    );
    expect(toast.dismiss).toHaveBeenCalledWith("ai-approval-b");
  });

  it("goes away with the question, and comes back for the next one", () => {
    useAppTabStore.getState().openPath("/tasks");
    ask("a", "1");
    ask("a", null);
    expect(toast.dismiss).toHaveBeenCalledWith("ai-approval-a");
    ask("a", "2");
    expect(toast.warning).toHaveBeenCalledTimes(2);
  });

  it("stays quiet when the widget shows the question", () => {
    useAppTabStore.getState().openPath("/tasks");
    useAiWidgetStore.setState({ open: true });
    ask("a", "1");
    expect(toast.warning).not.toHaveBeenCalled();
    expect(status()).toBe("waiting");
  });
});

describe("a reply that ends out of sight", () => {
  it("is marked until its chat is shown", () => {
    useAppTabStore.getState().openPath("/tasks");
    ask("b", null);
    expect(status()).toBe("running");
    useAiChatStore.setState({ chats: { b: { run: null } } } as never);
    expect(status()).toBe("unseen");
    useAiWidgetStore.setState({ open: true });
    expect(useAiChatStore.getState().activeId).toBe("b");
    expect(status()).toBe("idle");
  });
});
