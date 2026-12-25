import { createStore } from "zustand/vanilla";
import type { SshConnectionStatus } from "@/hooks/useSshSession";
import { detectLanguage } from "@/lib/editorLanguage";
import type { RemoteFile } from "@/lib/remoteFiles";

export interface IdeTab {
  path: string;
  name: string;
  /** Text in the editor */
  content: string;
  /** Text last read from or written to the server */
  originalContent: string;
  /** The server's modified time for `originalContent` */
  mtime: number;
  language: string;
  isDirty: boolean;
  isPreview: boolean;
  saving: boolean;
}

export interface IdeState {
  status: SshConnectionStatus;
  connectionError: unknown;
  /** Stays true after the first connection, so losing it keeps the files on screen */
  connectedOnce: boolean;

  workingDir: string | null;
  tabs: IdeTab[];
  activeFile: string | null;
  /** File being read before its tab opens */
  openingPath: string | null;
  sidebarOpen: boolean;
  aiSidebarOpen: boolean;
  /** Goes up when files on the server may have changed, so the tree reads them again */
  treeVersion: number;

  openFile: (path: string, file: RemoteFile, preview?: boolean) => void;
  closeTabs: (paths: string[]) => void;
  setActiveFile: (path: string) => void;
  updateContent: (path: string, content: string) => void;
  markSaved: (path: string, content: string, mtime: number) => void;
  setSaving: (path: string, saving: boolean) => void;
  promoteTab: (path: string) => void;
  /** Follow a renamed file or folder */
  renamePath: (from: string, to: string) => void;
  refreshTree: () => void;
  toggleSidebar: () => void;
  toggleAiSidebar: () => void;
}

export const baseName = (path: string) => path.split("/").pop() || path;

/** Whether `path` is `root` or something inside it. */
export const isWithin = (path: string, root: string) =>
  path === root || path.startsWith(`${root.replace(/\/$/, "")}/`);

/** State of one IDE session. Every session has its own store, so servers never mix. */
export function createIdeStore() {
  return createStore<IdeState>((set, get) => {
    const updateTab = (path: string, update: (tab: IdeTab) => Partial<IdeTab>) =>
      set((s) => ({ tabs: s.tabs.map((t) => (t.path === path ? { ...t, ...update(t) } : t)) }));

    return {
      status: "idle",
      connectionError: null,
      connectedOnce: false,
      workingDir: null,
      tabs: [],
      activeFile: null,
      openingPath: null,
      sidebarOpen: true,
      aiSidebarOpen: false,
      treeVersion: 0,

      openFile: (path, { content, mtime }, preview = false) => {
        const { tabs, promoteTab } = get();
        if (tabs.some((t) => t.path === path)) {
          if (!preview) promoteTab(path);
          set({ activeFile: path });
          return;
        }
        const name = baseName(path);
        const tab: IdeTab = {
          path,
          name,
          content,
          originalContent: content,
          mtime,
          language: detectLanguage(name),
          isDirty: false,
          isPreview: preview,
          saving: false,
        };
        // A preview takes the place of the previous one. Editing ends the preview.
        const replaced = preview ? tabs.findIndex((t) => t.isPreview) : -1;
        set({
          tabs: replaced === -1 ? [...tabs, tab] : tabs.map((t, i) => (i === replaced ? tab : t)),
          activeFile: path,
        });
      },

      closeTabs: (paths) => {
        const { tabs, activeFile } = get();
        const left = tabs.filter((t) => !paths.includes(t.path));
        const index = tabs.findIndex((t) => t.path === activeFile);
        set({
          tabs: left,
          activeFile: left.some((t) => t.path === activeFile)
            ? activeFile
            : (left[Math.min(index, left.length - 1)]?.path ?? null),
        });
      },

      setActiveFile: (path) => set({ activeFile: path }),

      updateContent: (path, content) =>
        updateTab(path, (t) => ({
          content,
          isDirty: content !== t.originalContent,
          isPreview: false,
        })),

      // The text may have changed while it was being saved, so only the baseline moves.
      markSaved: (path, content, mtime) =>
        updateTab(path, (t) => ({
          originalContent: content,
          mtime,
          isDirty: t.content !== content,
        })),

      setSaving: (path, saving) => updateTab(path, () => ({ saving })),
      promoteTab: (path) => updateTab(path, () => ({ isPreview: false })),

      renamePath: (from, to) => {
        const moved = (path: string) => (isWithin(path, from) ? to + path.slice(from.length) : path);
        set((s) => ({
          tabs: s.tabs.map((t) => {
            const path = moved(t.path);
            if (path === t.path) return t;
            const name = baseName(path);
            return { ...t, path, name, language: detectLanguage(name) };
          }),
          activeFile: s.activeFile && moved(s.activeFile),
        }));
      },

      refreshTree: () => set((s) => ({ treeVersion: s.treeVersion + 1 })),
      toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
      toggleAiSidebar: () => set((s) => ({ aiSidebarOpen: !s.aiSidebarOpen })),
    };
  });
}
