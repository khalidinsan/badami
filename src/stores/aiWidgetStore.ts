import { create } from "zustand";

/** What the button shows while the chat itself isn't on screen */
export type AiStatus = "idle" | "running" | "waiting" | "unseen";

/** An answer that came in while no chat was on screen, shown beside the button for a moment */
export interface AiNews {
  chatId: string;
  /** The first line of the answer */
  text: string;
  open: () => void;
}

export const WIDGET_MIN_WIDTH = 340;
export const WIDGET_MAX_WIDTH = 720;
export const WIDGET_MIN_HEIGHT = 360;
export const WIDGET_MAX_HEIGHT = 1200;

interface Layout {
  docked: boolean;
  width: number;
  height: number;
}

interface AiWidgetState extends Layout {
  open: boolean;
  /** Tell the assistant which page and item are open */
  shareView: boolean;
  status: AiStatus;
  /** Chats with an answer that wasn't on screen yet */
  unread: string[];
  news: AiNews | null;
  dismissNews: () => void;
  setOpen: (open: boolean) => void;
  setShareView: (shareView: boolean) => void;
  setDocked: (docked: boolean) => void;
  /** Call `saveLayout` when the user has finished resizing. */
  resize: (size: Partial<Pick<Layout, "width" | "height">>) => void;
  saveLayout: () => void;
}

const STORAGE_KEY = "badami_ai_widget";
const DEFAULT_LAYOUT: Layout = { docked: false, width: 400, height: 600 };

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

function loadLayout(): Layout {
  try {
    return { ...DEFAULT_LAYOUT, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** The chat that floats over every page. Kept apart from the chats, which load later. */
export const useAiWidgetStore = create<AiWidgetState>((set, get) => ({
  ...loadLayout(),
  open: false,
  shareView: true,
  status: "idle",
  unread: [],
  news: null,
  dismissNews: () => set({ news: null }),
  setOpen: (open) => set({ open }),
  setShareView: (shareView) => set({ shareView }),
  setDocked: (docked) => {
    set({ docked });
    get().saveLayout();
  },
  resize: ({ width = get().width, height = get().height }) =>
    set({
      width: clamp(width, WIDGET_MIN_WIDTH, WIDGET_MAX_WIDTH),
      height: clamp(height, WIDGET_MIN_HEIGHT, WIDGET_MAX_HEIGHT),
    }),
  saveLayout: () => {
    const { docked, width, height } = get();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ docked, width, height }));
    } catch {
      // Only the size is lost.
    }
  },
}));
