import { createReactInlineContentSpec } from "@blocknote/react";
import { File, Folder } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { toastError } from "@/lib/errors";
import { openInOS } from "@/lib/osOpen";

export const FileMention = createReactInlineContentSpec(
  {
    type: "fileMention" as const,
    propSchema: {
      name: { default: "" },
      path: { default: "" },
      kind: { default: "file" as const, values: ["file", "folder"] as const },
    },
    content: "none",
  } as const,
  {
    render: (props) => {
      const { name, path, kind } = props.inlineContent.props;
      const Icon = kind === "folder" ? Folder : File;

      return (
        <Tip label={path || name}>
          <span
            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-blue-soft px-1.5 py-0.5 text-xs font-medium text-blue-ink transition-[filter] hover:brightness-95 dark:hover:brightness-125"
            onClick={() => {
              if (path) openInOS(path).catch((err) => toastError(`Couldn't open ${name || path}`, err));
            }}
          >
            <Icon className="h-3 w-3 shrink-0" />
            {name || path}
          </span>
        </Tip>
      );
    },
  },
);
