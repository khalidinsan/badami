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
import { formatBytes, type SendRequestResponse } from "@/types/api";
import { ResponseStatus } from "../badges";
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

  const tabs: { id: ResponseTab; label: string; count?: number }[] = [
    { id: "body", label: "Body" },
    { id: "headers", label: "Headers", count: response.headers.length },
    { id: "cookies", label: "Cookies", count: response.cookies.length },
  ];

  return (
    // `dark` gives everything on the console its dark colours, also in light mode.
    <section
      aria-label="Response"
      className="dark elev-card @container bg-console flex h-full flex-col overflow-hidden rounded-2xl text-foreground"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-4 pb-2 @lg:gap-x-4 @lg:px-5">
        <ResponseStatus status={response.status} text={response.status_text} />
        <span
          className="text-[13px] font-medium tabular-nums"
          title={formatBytes(response.body_size)}
        >
          {response.elapsed_ms} ms
        </span>
        <span className="hidden text-[13px] text-[#8fa3d1] tabular-nums @lg:inline">
          {formatBytes(response.body_size)}
        </span>

        <div className="ml-auto flex items-center gap-1">
          {tabs.map((tab) => (
            <button
              type="button"
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              aria-pressed={activeTab === tab.id}
              className={cn(
                "h-7 rounded-full px-2 text-[13px] @lg:px-2.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                activeTab === tab.id
                  ? "bg-white/12 font-semibold text-white"
                  : "font-medium text-[#8fa3d1] hover:text-white",
              )}
            >
              {tab.label}
              {!!tab.count && <span className="ml-1 tabular-nums">{tab.count}</span>}
            </button>
          ))}
          <div className="mx-1 h-4 w-px bg-white/15" />
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={handleCopy}
            disabled={!response.body}
            title={response.body ? "Copy response body" : "There is no text to copy"}
            aria-label="Copy response body"
          >
            <Copy className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={handleSave}
            disabled={response.body_size === 0 || (partial && !saveFull)}
            title="Save response as file"
            aria-label="Save response as file"
          >
            <Download className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {activeTab === "body" &&
          (response.body_size === 0 ? (
            <EmptyState compact title="The response has no body" className="m-auto" />
          ) : response.is_binary ? (
            <EmptyState
              compact
              icon={FileQuestion}
              title="Binary response"
              description={saveFull ? "It can't be shown as text. Save it as a file to open it." : partialNote}
              className="m-auto"
              action={
                saveFull && (
                  <Button size="sm" variant="secondary" onClick={handleSave}>
                    <Download />
                    Save as file
                  </Button>
                )
              }
            />
          ) : (
            <>
              {notes.length > 0 && (
                <p className="mx-5 mb-1 shrink-0 rounded-xl bg-warning-soft px-3 py-2 text-xs text-warning-ink">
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
                paddingBottom={96}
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
    </section>
  );
});

function Table({ empty, columns, rows }: { empty: string; columns: string[]; rows: string[][] }) {
  if (rows.length === 0) return <EmptyState compact title={empty} className="m-auto" />;
  return (
    <div className="px-5 pt-1 pb-24">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-border text-left">
            {columns.map((column) => (
              <th key={column} className="pr-4 pb-2 font-medium text-[#8fa3d1]">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i} className="border-b border-border align-top last:border-0">
              {cells.map((cell, j) => (
                <td
                  key={j}
                  className={cn(
                    "py-2 pr-4 font-mono select-text",
                    j === 0 ? "text-[#a9cbff]" : "break-all text-[#dce6ff]",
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
