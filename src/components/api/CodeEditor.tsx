import { useRef } from "react";
import Editor from "@/lib/monaco";
import { cn } from "@/lib/utils";

export type CodeLanguage = "json" | "xml" | "text";

interface CodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  language?: CodeLanguage;
  readOnly?: boolean;
  /** Turn it off for large text, where wrapping is slow. */
  wordWrap?: boolean;
  ariaLabel: string;
  className?: string;
  /** Explicit height passed to Monaco. Use "100%" + h-full on className for fill mode. */
  height?: string;
  /** Space after the last line, in px */
  paddingBottom?: number;
}

/** Code on the dark console. Give it a rounded parent or class. */
export function CodeEditor({
  value,
  onChange,
  language = "json",
  readOnly = false,
  wordWrap = true,
  ariaLabel,
  className,
  height = "200px",
  paddingBottom = 8,
}: CodeEditorProps) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  return (
    <div
      className={cn(
        "dark overflow-hidden [&_.margin]:bg-transparent! [&_.monaco-editor]:bg-transparent! [&_.monaco-editor-background]:bg-transparent!",
        className,
      )}
    >
      <Editor
        value={value}
        language={language === "text" ? "plaintext" : language}
        height={height}
        onChange={(v) => onChangeRef.current?.(v ?? "")}
        options={{
          readOnly,
          ariaLabel,
          fontSize: 13,
          lineHeight: 22,
          fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
          minimap: { enabled: false },
          wordWrap: wordWrap ? "on" : "off",
          scrollBeyondLastLine: false,
          automaticLayout: true,
          lineNumbers: "on",
          padding: { top: 8, bottom: paddingBottom },
          // Its background would be see-through too.
          stickyScroll: { enabled: false },
          bracketPairColorization: { enabled: false },
          renderLineHighlight: readOnly ? "none" : "line",
          scrollbar: { verticalScrollbarSize: 6, horizontalScrollbarSize: 6 },
        }}
      />
    </div>
  );
}
