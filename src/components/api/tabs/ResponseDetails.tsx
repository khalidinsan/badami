import { memo, useMemo, useState } from "react";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { save } from "@tauri-apps/plugin-dialog";
import { CircleAlert, Cookie, Download, File, FileX2, List } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Tip } from "@/components/ui/tooltip";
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
    large && "Large answer. Formatting is off.",
  ].filter((note) => note !== false);

  const [saving, setSaving] = useState(false);
  const handleSave = async () => {
    try {
      const path = await save({ defaultPath: `response.${fileExtension(response, language)}` });
      if (!path) return;
      setSaving(true);
      if (partial && saveFull) await saveFull(path);
      else await writeTextFile(path, response.body);
      toast.success("Answer saved", { description: path.split(/[\\/]/).pop() });
    } catch (err) {
      toastError("Couldn't save the answer", err, () => void handleSave());
    } finally {
      setSaving(false);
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
          {response.body && (
            <Tip label={response.truncated ? "Copy the part that is shown" : "Copy the body"} side="bottom">
              <CopyButton text={text} label="Copy response body" />
            </Tip>
          )}
          {response.body_size > 0 && (!partial || saveFull) && (
            <Tip label="Save as a file" side="bottom">
              <Button
                variant="ghost"
                size="icon-sm"
                loading={saving}
                onClick={() => void handleSave()}
                aria-label={saving ? "Saving" : "Save response as file"}
              >
                <Download />
              </Button>
            </Tip>
          )}
        </div>
      </div>

      <div key={activeTab} className="motion-page flex min-h-0 flex-1 flex-col overflow-auto">
        {activeTab === "body" &&
          (response.body_size === 0 ? (
            <EmptyState compact icon={FileX2} title="The answer has no body" className="m-auto" />
          ) : response.is_binary ? (
            <EmptyState
              compact
              icon={File}
              title="This isn't text"
              description={saveFull ? "Save it as a file to open it." : partialNote}
              className="m-auto"
              action={
                saveFull && (
                  <Button size="sm" variant="secondary" loading={saving} onClick={() => void handleSave()}>
                    <Download />
                    {saving ? "Saving" : "Save as a file"}
                  </Button>
                )
              }
            />
          ) : (
            <>
              {notes.length > 0 && (
                <ul role="status" className="mx-5 mb-1 shrink-0 space-y-1 text-xs text-[#ffc98f]">
                  {notes.map((note) => (
                    <li key={note} className="flex items-center gap-2">
                      <CircleAlert className="size-3.5 shrink-0" />
                      {note}
                    </li>
                  ))}
                </ul>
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
            empty="The answer has no headers"
            icon={List}
            columns={["Header", "Value"]}
            rows={response.headers.map((h) => [h.key, h.value])}
          />
        )}
        {activeTab === "cookies" && (
          <Table
            empty="The answer set no cookies"
            icon={Cookie}
            columns={["Name", "Value", "Domain"]}
            rows={response.cookies.map((c) => [c.name, c.value, c.domain])}
          />
        )}
      </div>
    </section>
  );
});

function Table({
  empty,
  icon,
  columns,
  rows,
}: {
  empty: string;
  icon: typeof List;
  columns: string[];
  rows: string[][];
}) {
  if (rows.length === 0) return <EmptyState compact icon={icon} title={empty} className="m-auto" />;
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
