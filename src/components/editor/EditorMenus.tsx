import { useMemo } from "react";
import {
  ComponentsContext,
  FilePanelController,
  FormattingToolbarController,
  LinkToolbarController,
  SideMenuController,
  TableHandlesController,
  useComponentsContext,
  type FloatingUIOptions,
} from "@blocknote/react";
import { BlockSideMenu, TableLineHandle, withOurMenus } from "./BlockMenus";
import { FloatingFilePanel } from "./FilePanel";
import { LinkBar } from "./LinkMenus";
import { TypingMenus } from "./SlashMenu";
import { TextBar } from "./TextBar";

/** Turns off every menu that BlockNote brings. Spread it on the view, with `EditorMenus` inside. */
export const NO_DEFAULT_MENUS = {
  formattingToolbar: false,
  linkToolbar: false,
  slashMenu: false,
  sideMenu: false,
  filePanel: false,
  tableHandles: false,
  emojiPicker: false,
} as const;

const LINK_HOVER = { delay: { open: 200, close: 250 } };
const LINK_BAR: FloatingUIOptions = { useHoverProps: LINK_HOVER };
// The text of a note scrolls in a small area, which would cut off what is placed inside it
const OVER_SCROLL = { useFloatingOptions: { strategy: "fixed" } } satisfies FloatingUIOptions;
const NOTE_LINK_BAR: FloatingUIOptions = { ...OVER_SCROLL, useHoverProps: LINK_HOVER };

/** All menus and bars of the notes, in our look. */
export function EditorMenus({
  kind = "page",
  onPickFile,
}: {
  /** Only a page has handles beside the text. The mini editor of the Today window has no bar either. */
  kind?: "page" | "note" | "mini";
  /** Makes the "/" menu the short one of Quick add, where a picture or file is chosen with this. Read once. */
  onPickFile?: () => void;
}) {
  const base = useComponentsContext()!;
  const components = useMemo(() => withOurMenus(base), [base]);
  const isNote = kind === "note";
  return (
    <ComponentsContext.Provider value={components}>
      <TypingMenus onPickFile={onPickFile} />
      <LinkToolbarController linkToolbar={LinkBar} floatingUIOptions={isNote ? NOTE_LINK_BAR : LINK_BAR} />
      <FilePanelController filePanel={FloatingFilePanel} />
      <TableHandlesController tableHandle={TableLineHandle} />
      {kind !== "mini" && (
        <FormattingToolbarController
          formattingToolbar={TextBar}
          floatingUIOptions={isNote ? OVER_SCROLL : undefined}
        />
      )}
      {kind === "page" && <SideMenuController sideMenu={BlockSideMenu} />}
    </ComponentsContext.Provider>
  );
}
