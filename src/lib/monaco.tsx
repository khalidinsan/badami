import { lazy, Suspense } from "react";
import type { EditorProps } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import "./monaco.css";
import { Skeleton } from "@/components/ui/skeleton";

const THEME = "badami-console";

/**
 * Monaco has one theme for the whole window, so there is only this one: code is
 * on the dark console in light and dark mode. Put editors on `dark bg-console`.
 */
const CONSOLE_THEME: editor.IStandaloneThemeData = {
  base: "vs-dark",
  inherit: true,
  rules: Object.entries({
    "": "dce6ff",
    comment: "8fa3d1",
    keyword: "a9cbff",
    "keyword.json": "ffc98f",
    tag: "a9cbff",
    type: "8fd8f0",
    string: "7de6be",
    "string.key.json": "a9cbff",
    "string.value.json": "7de6be",
    number: "ffc98f",
    regexp: "ffa3a6",
    "attribute.name": "ffc98f",
    "attribute.value": "7de6be",
    delimiter: "b0bedb",
  }).map(([token, foreground]) => ({ token, foreground })),
  colors: {
    "editor.background": "#0e1733",
    "editor.foreground": "#dce6ff",
    "editorGutter.background": "#0e1733",
    "editorLineNumber.foreground": "#8fa3d1",
    "editorLineNumber.activeForeground": "#dce6ff",
    "editor.lineHighlightBackground": "#ffffff0a",
    "editor.lineHighlightBorder": "#00000000",
    "editor.selectionBackground": "#4c82ff66",
    "editor.inactiveSelectionBackground": "#4c82ff33",
    "editorCursor.foreground": "#a9cbff",
    "editorIndentGuide.background1": "#223052",
    "editorIndentGuide.activeBackground1": "#5f719d",
    "editorWidget.background": "#18243f",
    "editorWidget.border": "#ffffff17",
    "editorSuggestWidget.selectedBackground": "#1a2e63",
    "editorSuggestWidget.selectedForeground": "#9dbcff",
    "editorBracketHighlight.foreground1": "#dce6ff",
    "editorBracketHighlight.foreground2": "#a9cbff",
    "editorBracketHighlight.foreground3": "#8fd8f0",
    "minimap.background": "#0e1733",
    // The find bar, suggestions, and Monaco's own menus: the dark popup of Badami
    "widget.shadow": "#00000066",
    "input.background": "#0e1733",
    "input.border": "#ffffff1f",
    "input.placeholderForeground": "#8fa3d1",
    "inputOption.activeBackground": "#1d3a85",
    "inputOption.activeForeground": "#ffffff",
    "inputOption.activeBorder": "#00000000",
    "editor.findMatchBackground": "#b3661a",
    "editor.findMatchHighlightBackground": "#574a1f",
    "menu.background": "#18243f",
    "menu.foreground": "#dce6ff",
    "menu.selectionBackground": "#1d3266",
    "menu.selectionForeground": "#ffffff",
    "menu.separatorBackground": "#ffffff1a",
    "menu.border": "#ffffff26",
    "quickInput.background": "#18243f",
    "quickInputList.focusBackground": "#1d3266",
    focusBorder: "#4c82ff",
  },
};

// By default @monaco-editor/react downloads Monaco from a CDN, which leaves the
// editor blank without internet. Load the bundled copy instead, on first use.
const BundledEditor = lazy(async () => {
  const [{ default: Editor, loader }, monaco, editorWorker, json, css, html, ts] =
    await Promise.all([
      import("@monaco-editor/react"),
      import("monaco-editor"),
      import("monaco-editor/esm/vs/editor/editor.worker.js?worker"),
      import("monaco-editor/esm/vs/language/json/json.worker.js?worker"),
      import("monaco-editor/esm/vs/language/css/css.worker.js?worker"),
      import("monaco-editor/esm/vs/language/html/html.worker.js?worker"),
      import("monaco-editor/esm/vs/language/typescript/ts.worker.js?worker"),
    ]);
  const workers: Record<string, new () => Worker> = {
    json: json.default,
    css: css.default,
    scss: css.default,
    less: css.default,
    html: html.default,
    handlebars: html.default,
    razor: html.default,
    typescript: ts.default,
    javascript: ts.default,
  };
  self.MonacoEnvironment = {
    getWorker: (_, label) => new (workers[label] ?? editorWorker.default)(),
  };
  monaco.editor.defineTheme(THEME, CONSOLE_THEME);
  loader.config({ monaco });
  return { default: Editor };
});

/** Monaco editor that works offline. Use it instead of `@monaco-editor/react`. */
export default function MonacoEditor(props: Omit<EditorProps, "theme">) {
  const loading = props.loading ?? <Skeleton className="h-full w-full rounded-none" />;
  return (
    <Suspense fallback={<div style={{ height: props.height ?? "100%" }}>{loading}</div>}>
      <BundledEditor {...props} theme={THEME} loading={loading} />
    </Suspense>
  );
}
