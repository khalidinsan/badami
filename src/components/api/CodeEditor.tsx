import { useRef } from "react";
import Editor from "@/lib/monaco";
import { useResolvedTheme } from "@/lib/theme";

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
}

export function CodeEditor({
  value,
  onChange,
  language = "json",
  readOnly = false,
  wordWrap = true,
  ariaLabel,
  className = "",
  height = "200px",
}: CodeEditorProps) {
  const isDark = useResolvedTheme() === "dark";
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  return (
    <div className={`overflow-hidden border border-white/10 ${className}`}>
      <Editor
        value={value}
        language={language === "text" ? "plaintext" : language}
        theme={isDark ? "vs-dark" : "light"}
        height={height}
        onChange={(v) => onChangeRef.current?.(v ?? "")}
        options={{
          readOnly,
          ariaLabel,
          fontSize: 13,
          fontFamily: '"JetBrains Mono", "Fira Code", "Menlo", "Courier New", monospace',
          minimap: { enabled: false },
          wordWrap: wordWrap ? "on" : "off",
          scrollBeyondLastLine: false,
          automaticLayout: true,
          lineNumbers: "on",
          padding: { top: 8, bottom: 8 },
          scrollbar: { verticalScrollbarSize: 6, horizontalScrollbarSize: 6 },
        }}
      />
    </div>
  );
}
