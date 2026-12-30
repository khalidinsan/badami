import { isValidElement, memo, useMemo, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { parseItemUrl } from "@/lib/aiTools/items";
import { CopyButton } from "@/components/ui/copy-button";
import { cn } from "@/lib/utils";
import { ItemLink } from "./ItemLink";

const FENCE = /^ *(?:(?:[-*+]|\d{1,9}[.)]) +)?(`{3,}(?!.*`)|~{3,})/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
/** These can be used from anywhere in the text, so it can't be split. */
const DEFINITION = /^ {0,3}\[[^\]]+\]:/m;

/**
 * Split Markdown into parts that render the same on their own. While a reply
 * streams in, only the last part changes and has to be parsed again.
 */
export function splitMarkdown(text: string): string[] {
  if (DEFINITION.test(text)) return [text];
  const blocks: string[] = [];
  let start = 0;
  let fence = "";
  let inList = false;
  let afterBlank = false;

  for (let pos = 0; pos < text.length; ) {
    const newline = text.indexOf("\n", pos);
    const end = newline === -1 ? text.length : newline + 1;
    const line = text.slice(pos, end).trimEnd();

    if (fence) {
      const mark = line.trimStart();
      if (mark.startsWith(fence) && mark === fence[0].repeat(mark.length)) fence = "";
    } else if (!line) {
      afterBlank = true;
      pos = end;
      continue;
    } else {
      const isItem = LIST_ITEM.test(line);
      if (afterBlank && !/^\s/.test(line) && !(inList && isItem)) {
        blocks.push(text.slice(start, pos));
        start = pos;
        inList = false;
      }
      inList ||= isItem;
      fence = FENCE.exec(line)?.[1] ?? "";
    }
    afterBlank = false;
    pos = end;
  }
  if (start < text.length) blocks.push(text.slice(start));
  return blocks;
}

/** Everything but web links and links to Badami's own items stays blocked. */
const urlTransform = (url: string) => (parseItemUrl(url) ? url : defaultUrlTransform(url));

function Link({ href = "", children }: { href?: string; children?: ReactNode }) {
  const item = parseItemUrl(href);
  if (item) return <ItemLink item={item}>{children}</ItemLink>;
  if (!/^(https?|mailto):/i.test(href)) return <span>{children}</span>;
  // With this target the shell plugin opens it in the browser. Without it, the
  // page replaces the whole app.
  return (
    <a href={href} target="_blank" rel="noreferrer" title={href}>
      {children}
    </a>
  );
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const { className = "", children: code } = isValidElement<{
    className?: string;
    children?: ReactNode;
  }>(children)
    ? children.props
    : {};
  const text = typeof code === "string" ? code.replace(/\n$/, "") : "";
  return (
    <div className="not-prose my-2 overflow-hidden bg-console rounded-xl text-[#dce6ff]">
      <div className="flex items-center justify-between border-b border-white/10 py-0.5 pl-3 pr-1 text-[11px] text-[#8fa3d1]">
        <span>{/language-(\S+)/.exec(className)?.[1] ?? "text"}</span>
        <CopyButton text={text} label="Copy code" size="xs" className="text-[#8fa3d1] hover:bg-white/12 hover:text-white [&_svg]:text-inherit">
          Copy
        </CopyButton>
      </div>
      <pre className="overflow-x-auto px-3 py-2 font-mono text-xs leading-relaxed">
        <code>{text}</code>
      </pre>
    </div>
  );
}

const COMPONENTS: Components = {
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
  // Loading an image tells its server whatever the address contains, and text
  // from a file or an API can make the model write one.
  img: ({ src, alt }) => (
    <Link href={typeof src === "string" ? src : ""}>{alt || "Image"}</Link>
  ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
};

const Block = memo(function Block({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      urlTransform={urlTransform}
      components={COMPONENTS}
    >
      {text}
    </ReactMarkdown>
  );
});

export function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  // The address of a link that is still coming in is only noise.
  const shown = streaming ? text.replace(/\[([^[\]\n]*)\]\([^()\s]*$/, "$1") : text;
  const blocks = useMemo(() => splitMarkdown(shown), [shown]);
  return (
    <div
      className={cn(
        "prose prose-sm text-foreground dark:prose-invert max-w-none break-words prose-p:my-1 prose-headings:my-2 prose-ul:my-1 prose-ol:my-1 prose-li:my-0.5 prose-li:marker:text-muted-foreground prose-code:text-[12px] prose-code:before:content-none prose-code:after:content-none prose-table:my-2 prose-table:text-xs",
        streaming &&
          "[&>p:last-child]:after:ml-0.5 [&>p:last-child]:after:inline-block [&>p:last-child]:after:h-4 [&>p:last-child]:after:w-1.5 [&>p:last-child]:after:animate-pulse [&>p:last-child]:after:bg-primary/60 [&>p:last-child]:after:align-middle [&>p:last-child]:after:content-['']",
      )}
    >
      {blocks.map((block, i) => (
        <Block key={i} text={block} />
      ))}
    </div>
  );
}
