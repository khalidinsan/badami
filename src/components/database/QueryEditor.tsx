import { useRef, useEffect, useImperativeHandle, useMemo, type Ref } from "react";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, placeholder } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { bracketMatching, foldGutter, indentOnInput } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { lintGutter } from "@codemirror/lint";
import { findPanel } from "@/components/database/FindPanel";
import { sqlWithSuggestions, suggestions } from "@/components/database/suggestions";
import { consoleEditor } from "@/components/database/editorTheme";
import { getSqlDialect } from "@/lib/sqlDialect";
import { cn } from "@/lib/utils";
import type { DbEngine } from "@/stores/dbStore";

const HINTS: [keys: string[], text: string][] = [
  [["⌘", "↵"], "Run everything"],
  [["⇧", "⌘", "↵"], "Run the selection"],
  [["⌘", "E"], "Show the plan"],
  [["⌘", "F"], "Find and replace"],
  [["⌘", "S"], "Save the query"],
];

/** In the empty editor, until the first letter */
function keyHints(): HTMLElement {
  const hints = document.createElement("span");
  hints.className = "inline-block pl-1";
  hints.append("Write SQL here");
  for (const [keys, text] of HINTS) {
    const line = hints.appendChild(document.createElement("span"));
    line.className = "mt-2 flex items-center gap-1 font-sans text-[13px] leading-5 first-of-type:mt-3.5";
    const caps = line.appendChild(document.createElement("span"));
    caps.className = "flex w-20 gap-1";
    for (const key of keys) {
      const cap = caps.appendChild(document.createElement("kbd"));
      cap.className =
        "grid h-5 min-w-5 place-items-center rounded-[6px] bg-white/10 px-1.5 font-sans text-[11px] leading-none font-semibold text-[#dce6ff]";
      cap.textContent = key;
    }
    line.append(text);
  }
  return hints;
}

export interface QueryEditorHandle {
  /** The selected SQL, or an empty string */
  getSelection: () => string;
}

interface QueryEditorProps {
  ref?: Ref<QueryEditorHandle>;
  value: string;
  onChange: (value: string) => void;
  engine?: DbEngine;
  /** Table names for autocomplete */
  tableNames?: string[];
  onRun?: () => void;
  onRunSelection?: () => void;
  onSelectionChange?: (selected: boolean) => void;
  className?: string;
}

export function QueryEditor({
  ref,
  value,
  onChange,
  engine,
  tableNames,
  onRun,
  onRunSelection,
  onSelectionChange,
  className,
}: QueryEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  const onRunSelectionRef = useRef(onRunSelection);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;
  onRunSelectionRef.current = onRunSelection;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  /** What the editor last reported, to tell changes from outside apart */
  const reported = useRef(value);

  // Reconfigured when the engine or its tables change
  const sqlLangCompartment = useRef(new Compartment());

  const language = useMemo(
    () => sqlWithSuggestions(getSqlDialect(engine), Object.fromEntries((tableNames ?? []).map((t) => [t, []]))),
    [engine, tableNames],
  );

  // Custom keymap for run/run-selection
  const runKeymap = useMemo(
    () =>
      keymap.of([
        {
          key: "Mod-Enter",
          run: () => {
            onRunRef.current?.();
            return true;
          },
        },
        {
          key: "Mod-Shift-Enter",
          run: () => {
            onRunSelectionRef.current?.();
            return true;
          },
        },
      ]),
    [],
  );

  // Initialize editor
  useEffect(() => {
    if (!containerRef.current) return;

    const startState = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        foldGutter(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        suggestions,
        findPanel,
        placeholder(keyHints),
        highlightSelectionMatches(),
        lintGutter(),
        consoleEditor,
        sqlLangCompartment.current.of(language),
        runKeymap,
        keymap.of([
          ...defaultKeymap,
          ...historyKeymap,
          ...closeBracketsKeymap,
          ...searchKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            reported.current = update.state.doc.toString();
            onChangeRef.current(reported.current);
          }
          if (update.selectionSet || update.docChanged) {
            onSelectionChangeRef.current?.(!update.state.selection.main.empty);
          }
        }),
        EditorView.theme({
          "&": {
            height: "100%",
            fontSize: "13px",
          },
          ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono)", lineHeight: "1.65" },
          ".cm-content": { padding: "14px 0" },
          ".cm-gutters": { paddingLeft: "6px" },
        }),
      ],
    });

    const view = new EditorView({
      state: startState,
      parent: containerRef.current,
    });

    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Only run once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync SQL dialect when engine / schema changes
  useEffect(() => {
    if (!viewRef.current) return;
    viewRef.current.dispatch({
      effects: sqlLangCompartment.current.reconfigure(language),
    });
  }, [language]);

  // Take over changes from outside, such as a loaded query
  useEffect(() => {
    const view = viewRef.current;
    if (!view || value === reported.current) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  }, [value]);

  useImperativeHandle(ref, () => ({
    getSelection: () => {
      const state = viewRef.current?.state;
      return state ? state.sliceDoc(state.selection.main.from, state.selection.main.to) : "";
    },
  }));

  return (
    <div
      ref={containerRef}
      className={cn("elev-card overflow-hidden rounded-2xl bg-console", className)}
    />
  );
}
