import { CodeEditor } from "../CodeEditor";
import { KeyValueTable } from "../KeyValueTable";
import { isFormBody, parseRows } from "@/lib/apiRequest";
import type { BodyType } from "@/types/api";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface BodyTabProps {
  bodyType: BodyType;
  bodyContent: string;
  onTypeChange: (type: BodyType) => void;
  onContentChange: (content: string) => void;
}

export function BodyTab({ bodyType, bodyContent, onTypeChange, onContentChange }: BodyTabProps) {
  return (
    <div className="p-3">
      <div className="mb-3">
        <Select value={bodyType} onValueChange={(v) => onTypeChange(v as BodyType)}>
          <SelectTrigger
            className="h-7 w-40 border-white/10 bg-white/5 text-xs"
            aria-label="Body type"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">None</SelectItem>
            <SelectItem value="json">JSON</SelectItem>
            <SelectItem value="form_data">Form Data</SelectItem>
            <SelectItem value="urlencoded">URL Encoded</SelectItem>
            <SelectItem value="raw">Raw</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {bodyType === "none" && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          This request does not have a body
        </p>
      )}

      {(bodyType === "json" || bodyType === "raw") && (
        <CodeEditor
          value={bodyContent}
          onChange={onContentChange}
          language={bodyType === "json" ? "json" : "text"}
          ariaLabel="Request body"
          height="160px"
        />
      )}

      {isFormBody(bodyType) && (
        <KeyValueTable
          items={parseRows(bodyContent)}
          onChange={(items) => onContentChange(JSON.stringify(items))}
          keyPlaceholder="Field"
          valuePlaceholder="Value"
        />
      )}
    </div>
  );
}
