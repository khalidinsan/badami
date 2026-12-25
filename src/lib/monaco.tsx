import { lazy, Suspense } from "react";
import type { EditorProps } from "@monaco-editor/react";
import { Skeleton } from "@/components/ui/skeleton";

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
  loader.config({ monaco });
  return { default: Editor };
});

/** Monaco editor that works offline. Use it instead of `@monaco-editor/react`. */
export default function MonacoEditor(props: EditorProps) {
  const loading = props.loading ?? <Skeleton className="h-full w-full rounded-none" />;
  return (
    <Suspense fallback={<div style={{ height: props.height ?? "100%" }}>{loading}</div>}>
      <BundledEditor {...props} loading={loading} />
    </Suspense>
  );
}
