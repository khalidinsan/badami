import { CodeEditor } from "../CodeEditor";
import { KeyValueTable } from "../KeyValueTable";
import { isFormBody, parseRows } from "@/lib/apiRequest";
import { Ban, Braces, CaseSensitive, Link2, List } from "lucide-react";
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
    <div className="space-y-3 pt-1">
      <div>
        <Select value={bodyType} onValueChange={(v) => onTypeChange(v as BodyType)}>
          <SelectTrigger size="sm" className="w-40" aria-label="Body type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none" icon={Ban}>None</SelectItem>
            <SelectItem value="json" icon={Braces}>JSON</SelectItem>
            <SelectItem value="form_data" icon={List}>Form data</SelectItem>
            <SelectItem value="urlencoded" icon={Link2}>URL encoded</SelectItem>
            <SelectItem value="raw" icon={CaseSensitive}>Raw</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {bodyType === "none" && (
        <p className="py-4 text-center text-[13px] text-muted-foreground">
          This request has no body. Choose a type to add one.
        </p>
      )}

      {(bodyType === "json" || bodyType === "raw") && (
        <CodeEditor
          value={bodyContent}
          onChange={onContentChange}
          language={bodyType === "json" ? "json" : "text"}
          ariaLabel="Request body"
          height="160px"
          className="bg-console rounded-xl"
        />
      )}

      {isFormBody(bodyType) && (
        <KeyValueTable
          items={parseRows(bodyContent)}
          onChange={(items) => onContentChange(JSON.stringify(items))}
          keyPlaceholder="Field"
        />
      )}
    </div>
  );
}
