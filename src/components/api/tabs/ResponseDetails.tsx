import { memo, useMemo } from "react";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { save } from "@tauri-apps/plugin-dialog";
import { Copy, Download, FileQuestion } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/view-state";
import { toastError } from "@/lib/errors";
import { formatJson } from "@/lib/formatJson";
import { cn } from "@/lib/utils";
import { formatBytes, getStatusColor, type SendRequestResponse } from "@/types/api";
import { CodeEditor, type CodeLanguage } from "../CodeEditor";

export type ResponseTab = "body" | "headers" | "cookies";

interface ResponseDetailsProps {
  response: SendRequestResponse;
  activeTab: ResponseTab;
  onTabChange: (tab: ResponseTab) => void;
  /** Writes the whole body, when `response.body` is not all of it */
  saveFull?: (path: string) => Promise<void>;
  /** Shown when the body is incomplete */
  partialNote: string;
}

/** Formatting and highlighting longer text blocks the app. */
const FORMAT_LIMIT = 1024 * 1024;

function formatBody(body: string): { text: string; language: CodeLanguage; large: boolean } {
  if (body.length > FORMAT_LIMIT) return { text: body, language: "text", large: true };
  const json = formatJson(body);
  if (json !== null) return { text: json, language: "json", large: false };
  const isMarkup = body.trimStart().startsWith("<");
  return { text: body, language: isMarkup ? "xml" : "text", large: false };
}

const EXTENSIONS: Record<string, string> = {
  plain: "txt",
  javascript: "js",
  "svg+xml": "svg",
  "octet-stream": "bin",
};

function fileExtension(response: SendRequestResponse, language: CodeLanguage): string {
  if (language === "json") return "json";
  const type = response.headers.find((h) => h.key.toLowerCase() === "content-type")?.value ?? "";
  const subtype = type.split(";")[0].split("/")[1]?.trim().toLowerCase() ?? "";
  if (EXTENSIONS[subtype]) return EXTENSIONS[subtype];
  if (/^[a-z0-9]{2,5}$/.test(subtype)) return subtype;
  return response.is_binary ? "bin" : language === "xml" ? "xml" : "txt";
}

export const ResponseDetails = memo(function ResponseDetails({
  response,
  activeTab,
  onTabChange,
  saveFull,
  partialNote,
}: ResponseDetailsProps) {
  const { text, language, large } = useMemo(() => formatBody(response.body), [response.body]);
  const partial = response.truncated || response.is_binary;
  const notes = [
    response.truncated && partialNote,
    large && "Large response. Formatting is off.",
  ].filter(Boolean);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(
        response.truncated ? "Copied the part that is shown" : "Response copied to clipboard",
      );
    } catch (err) {
      toastError("Couldn't copy the response", err);
    }
  };

  const handleSave = async () => {
    try {
      const path = await save({ defaultPath: `response.${fileExtension(response, language)}` });
      if (!path) return;
      if (partial && saveFull) await saveFull(path);
      else await writeTextFile(path, response.body);
      toast.success("Response saved");
    } catch (err) {
      toastError("Couldn't save the response", err);
    }
  };

  const tabs: { id: ResponseTab; label: string }[] = [
    { id: "body", label: "Body" },
    { id: "headers", label: "Headers" },
    { id: "cookies", label: "Cookies" },
  ];

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-white/10 px-3 py-2">
        <span
          className="rounded px-2 py-0.5 text-xs font-bold text-white"
          style={{ backgroundColor: getStatusColor(response.status) }}
        >
          {response.status}
        </span>
        <span className="truncate text-xs text-muted-foreground">{response.status_text}</span>
        <span className="text-xs text-muted-foreground">{response.elapsed_ms} ms</span>
        <span className="text-xs text-muted-foreground">{formatBytes(response.body_size)}</span>

        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            onClick={handleCopy}
            disabled={!response.body}
            title="Copy response body"
            aria-label="Copy response body"
            className="rounded p-1 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            <Copy className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={response.body_size === 0 || (partial && !saveFull)}
            title="Save response as file"
            aria-label="Save response as file"
            className="rounded p-1 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            <Download className="h-3 w-3" />
          </button>
          <div className="mx-1 h-3 w-px bg-white/10" />
          {tabs.map((tab) => (
            <button
              type="button"
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              aria-pressed={activeTab === tab.id}
              className={cn(
                "rounded px-2 py-0.5 text-xs font-medium transition-colors",
                activeTab === tab.id
                  ? "bg-white/10 text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
              {tab.id === "cookies" && response.cookies.length > 0 && (
                <span className="ml-1 text-[10px] text-[#007AFF]">{response.cookies.length}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {activeTab === "body" &&
          (response.body_size === 0 ? (
            <EmptyState compact title="The response has no body" />
          ) : response.is_binary ? (
            <EmptyState
              compact
              icon={FileQuestion}
              title="Binary response"
              description={saveFull ? "It can't be shown as text. Save it as a file to open it." : partialNote}
              action={
                saveFull && (
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={handleSave}>
                    Save as file
                  </Button>
                )
              }
            />
          ) : (
            <>
              {notes.length > 0 && (
                <p className="shrink-0 bg-yellow-500/10 px-3 py-1.5 text-[11px] text-yellow-600">
                  {notes.join(" ")}
                </p>
              )}
              <CodeEditor
                value={text}
                readOnly
                language={language}
                wordWrap={!large}
                ariaLabel="Response body"
                className="min-h-0 flex-1"
                height="100%"
              />
            </>
          ))}

        {activeTab === "headers" && (
          <Table
            empty="No response headers"
            columns={["Header", "Value"]}
            rows={response.headers.map((h) => [h.key, h.value])}
          />
        )}
        {activeTab === "cookies" && (
          <Table
            empty="No cookies received"
            columns={["Name", "Value", "Domain"]}
            rows={response.cookies.map((c) => [c.name, c.value, c.domain])}
          />
        )}
      </div>
    </div>
  );
});

function Table({ empty, columns, rows }: { empty: string; columns: string[]; rows: string[][] }) {
  if (rows.length === 0) return <EmptyState compact title={empty} />;
  return (
    <div className="p-3">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-white/10 text-left">
            {columns.map((column) => (
              <th key={column} className="pb-1 pr-4 font-medium text-muted-foreground">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i} className="border-b border-white/5 align-top">
              {cells.map((cell, j) => (
                <td
                  key={j}
                  className={cn(
                    "py-1.5 pr-4 font-mono",
                    j === 0 ? "font-medium text-[#007AFF]" : "break-all text-foreground/80",
                  )}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
