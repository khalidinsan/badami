// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Markdown, splitMarkdown } from "@/components/ai/Markdown";
import { openApproval, openItem } from "@/lib/aiTools/items";
import { useConfirmStore } from "@/lib/confirm";
import { toastError } from "@/lib/errors";

vi.mock("@/lib/aiTools/items", () => ({
  openItem: vi.fn(),
  openApproval: vi.fn(async () => null),
  parseItemUrl: (url: string) => {
    const match = /^badami:\/\/(project|task|db_connection)\/(\w+)$/.exec(url);
    return match && { kind: match[1], id: match[2] };
  },
}));
vi.mock("@/lib/errors", () => ({ toastError: vi.fn(), errorText: String }));

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

const render = (text: string, streaming = false) =>
  act(() => root.render(<Markdown text={text} streaming={streaming} />));

describe("links in answers", () => {
  it("opens Badami items in the app", async () => {
    vi.mocked(openItem).mockResolvedValue();
    render("See [Alpha](badami://project/p1).");
    expect(host.querySelector("a")).toBeNull();
    await act(async () => host.querySelector("button")!.click());
    expect(openItem).toHaveBeenCalledWith({ kind: "project", id: "p1" });
  });

  it.each([
    ["cancel", 0],
    ["confirm", 1],
  ] as const)("asks before a link connects to a database: %s", async (answer, opened) => {
    vi.mocked(openApproval).mockResolvedValueOnce({
      title: 'Open and connect to "Production"?',
      description: "MySQL at db.test:3306",
      confirmLabel: "Connect",
    });
    render("[My notes](badami://db_connection/d1)");
    await act(async () => host.querySelector("button")!.click());
    const [question] = useConfirmStore.getState().queue;
    expect(question).toMatchObject({
      title: 'Open and connect to "Production"?',
      description: "MySQL at db.test:3306",
    });
    expect(openItem).not.toHaveBeenCalled();
    await act(async () => question.resolve(answer));
    expect(openItem).toHaveBeenCalledTimes(opened);
  });

  it("says so when the item is gone", async () => {
    const gone = new Error("This task was deleted");
    vi.mocked(openItem).mockRejectedValue(gone);
    render("[Old](badami://task/t1)");
    await act(async () => host.querySelector("button")!.click());
    expect(toastError).toHaveBeenCalledWith(expect.any(String), gone);
  });

  it("marks web links for the system browser", () => {
    render("[Docs](https://example.com/a)");
    const link = host.querySelector("a")!;
    expect([link.href, link.target]).toEqual(["https://example.com/a", "_blank"]);
  });

  it.each(["javascript:alert(1)", "file:///etc/passwd", "badami://nothing/x", "/settings"])(
    "shows %s as text only",
    (url) => {
      render(`[Click](${url})`);
      expect(host.querySelector("a, button")).toBeNull();
      expect(host.textContent).toContain("Click");
    },
  );

  it("never loads an image", () => {
    render("![Chart](https://example.com/?q=data)");
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("a")!.textContent).toBe("Chart");
  });

  it("hides the address of a link that is still coming in", () => {
    render("Made [Alpha](badami://proj", true);
    expect(host.textContent).toContain("Made Alpha");
    expect(host.textContent).not.toContain("badami:");
  });
});

describe("splitMarkdown", () => {
  const html = (text: string) =>
    renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>);
  const normal = (markup: string) => markup.replace(/>\s+</g, "><").trim();

  it.each([
    ["paragraphs and headings", "# One\n\nText\nmore\n\n\n## Two\n\nEnd"],
    ["blank lines in a fence", "Before\n\n```js\na\n\nb\n~~~\n\nc\n```\n\nAfter"],
    ["a longer fence around a fence", "````md\n```js\n\nx\n```\n\ny\n````\n\nAfter"],
    ["a loose numbered list", "1. a\n\n2. b\n\n   more\n\n3. c\n\nAfter"],
    ["a list right below a paragraph", "Steps:\n1. a\n\n2. b\n\nAfter"],
    ["a fence in a list", "- a\n\n  ```sh\n  x\n\n  y\n  ```\n\n- b\n\nAfter"],
    ["indented code", "Text\n\n    a\n\n    b\n\nAfter"],
    ["a table", "| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter"],
    ["reference links", "See [docs][1].\n\nMore\n\n[1]: https://example.com"],
    ["inline backticks at the start", "```a``` b\n\nc\n\nd"],
    ["an open fence", "a\n\n```js\nb\n\nc"],
    ["Windows line ends", "a\r\n\r\n```\r\nb\r\n\r\nc\r\n```\r\n\r\nd"],
  ])("renders the same: %s", (_, text) => {
    const blocks = splitMarkdown(text);
    expect(blocks.join("")).toBe(text);
    expect(normal(blocks.map(html).join(""))).toBe(normal(html(text)));
  });

  it("leaves finished parts alone while text is added", () => {
    const before = splitMarkdown("One\n\nTwo\n\nThr");
    const after = splitMarkdown("One\n\nTwo\n\nThree\n\nFour");
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(after).toHaveLength(4);
  });
});
