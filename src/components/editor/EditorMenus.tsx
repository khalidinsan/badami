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

const LINK_BAR: FloatingUIOptions = { useHoverProps: { delay: { open: 200, close: 250 } } };

/** All menus and bars of the notes, in our look. */
export function EditorMenus({
  compact = false,
}: {
  /** The small editor of the Today window has no bar and no handles beside the text */
  compact?: boolean;
}) {
  const base = useComponentsContext()!;
  const components = useMemo(() => withOurMenus(base), [base]);
  return (
    <ComponentsContext.Provider value={components}>
      <TypingMenus />
      <LinkToolbarController linkToolbar={LinkBar} floatingUIOptions={LINK_BAR} />
      <FilePanelController filePanel={FloatingFilePanel} />
      <TableHandlesController tableHandle={TableLineHandle} />
      {!compact && (
        <>
          <FormattingToolbarController formattingToolbar={TextBar} />
          <SideMenuController sideMenu={BlockSideMenu} />
        </>
      )}
    </ComponentsContext.Provider>
  );
}
