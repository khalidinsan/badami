import { create } from "zustand";

/** Whether the search over the main window is open */
export const usePalette = create<{ open: boolean }>(() => ({ open: false }));

export const setPaletteOpen = (open: boolean) => usePalette.setState({ open });
