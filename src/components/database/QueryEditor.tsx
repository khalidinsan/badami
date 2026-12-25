import { useRef, useEffect, useImperativeHandle, useMemo, type Ref } from "react";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { sql, type SQLConfig } from "@codemirror/lang-sql";
import { oneDark } from "@codemirror/theme-one-dark";
import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter, indentOnInput } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { lintGutter } from "@codemirror/lint";
import { getSqlDialect } from "@/lib/sqlDialect";
import { useResolvedTheme } from "@/lib/theme";
import type { DbEngine } from "@/stores/dbStore";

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
  className = "",
}: QueryEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  const onRunSelectionRef = useRef(onRunSelection);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;
  onRunSelectionRef.current = onRunSelection;
  /** What the editor last reported, to tell changes from outside apart */
  const reported = useRef(value);
  const isDark = useResolvedTheme() === "dark";

  // Compartments for dynamic reconfiguration
  const sqlLangCompartment = useRef(new Compartment());
  const themeCompartment = useRef(new Compartment());

  // Build SQL config for CodeMirror
  const sqlConfig = useMemo<SQLConfig>(() => {
    const dialect = getSqlDialect(engine);
    const schema: Record<string, string[]> = {};
    if (tableNames) {
      for (const t of tableNames) {
        schema[t] = [];
      }
    }
    return { dialect, schema, upperCaseKeywords: true };
  }, [engine, tableNames]);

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
        autocompletion(),
        highlightSelectionMatches(),
        lintGutter(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        themeCompartment.current.of(isDark ? oneDark : []),
        sqlLangCompartment.current.of(sql(sqlConfig)),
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
        }),
        EditorView.theme({
          "&": {
            height: "100%",
            fontSize: "13px",
            fontFamily: '"JetBrains Mono", "Fira Code", "Menlo", "Courier New", monospace',
          },
          ".cm-scroller": { overflow: "auto" },
          ".cm-content": { padding: "8px 0" },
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
      effects: sqlLangCompartment.current.reconfigure(sql(sqlConfig)),
    });
  }, [sqlConfig]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompartment.current.reconfigure(isDark ? oneDark : []),
    });
  }, [isDark]);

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
      className={`overflow-hidden border border-white/10 rounded-lg ${className}`}
    />
  );
}
