import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const COLORS = {
  text: "#dce6ff",
  dim: "#8fa3d1",
  keyword: "#a9cbff",
  string: "#7de6be",
  number: "#ffc98f",
  name: "#ffc98f",
  caret: "#7fb0ff",
  selection: "#2c4a8f",
  line: "#ffffff0a",
  menu: "#17233f",
  menuSelected: "#1a2e63",
};

/** SQL on the dark console, in light and dark mode */
export const consoleEditor = [
  EditorView.theme(
    {
      "&": { color: COLORS.text, backgroundColor: "transparent" },
      "&.cm-focused": { outline: "none" },
      ".cm-content": { caretColor: COLORS.caret },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: COLORS.caret, borderLeftWidth: "2px" },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
        { backgroundColor: COLORS.selection },
      ".cm-gutters": { backgroundColor: "transparent", color: COLORS.dim, border: "none" },
      ".cm-activeLine": { backgroundColor: COLORS.line },
      ".cm-activeLineGutter": { backgroundColor: "transparent", color: COLORS.text },
      ".cm-selectionMatch": { backgroundColor: COLORS.selection },
      "&.cm-focused .cm-matchingBracket": { backgroundColor: COLORS.selection, color: "inherit" },
      ".cm-foldPlaceholder": { backgroundColor: COLORS.line, color: COLORS.dim, border: "none" },
      ".cm-panels": { backgroundColor: COLORS.menu, color: COLORS.text },
      ".cm-tooltip": {
        backgroundColor: COLORS.menu,
        color: COLORS.text,
        border: "none",
        borderRadius: "12px",
        overflow: "hidden",
        boxShadow: "var(--elev-pop)",
      },
      ".cm-tooltip-autocomplete > ul > li": { padding: "3px 10px" },
      ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
        backgroundColor: COLORS.menuSelected,
        color: COLORS.text,
      },
    },
    { dark: true },
  ),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: COLORS.keyword },
      { tag: [tags.string, tags.special(tags.string)], color: COLORS.string },
      { tag: [tags.number, tags.bool, tags.null], color: COLORS.number },
      { tag: [tags.typeName, tags.standard(tags.name), tags.function(tags.variableName)], color: COLORS.name },
      { tag: tags.comment, color: COLORS.dim, fontStyle: "italic" },
    ]),
  ),
];
