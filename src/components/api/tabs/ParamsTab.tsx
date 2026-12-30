import { KeyValueTable } from "../KeyValueTable";
import type { KeyValueEntry } from "@/types/api";

interface ParamsTabProps {
  params: KeyValueEntry[];
  onChange: (params: KeyValueEntry[]) => void;
}

export function ParamsTab({ params, onChange }: ParamsTabProps) {
  return (
    <KeyValueTable items={params} onChange={onChange} />
  );
}
