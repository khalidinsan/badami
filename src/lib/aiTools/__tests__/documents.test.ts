// @vitest-environment jsdom
import { expect, it } from "vitest";
import { appendMarkdown, documentToMarkdown, markdownToDocument, replacePassage } from "../documents";

const text = (value: string, styles = {}) => ({ type: "text", text: value, styles });
const block = (type: string, content: unknown, props = {}, children: unknown[] = []) => ({
  id: `id-${type}-${JSON.stringify(content)?.length}`,
  type,
  props,
  content,
  children,
});
const paragraph = (value: string, styles = {}) => block("paragraph", [text(value, styles)]);
const save = (...blocks: unknown[]) => JSON.stringify(blocks);

it.each([
  ["headings", "# One\n\n### Three with **bold** and *italic*\n\nText"],
  ["nested lists", "- a\n  - b\n    - c\n  - d\n- e\n\nText\n\n1. one\n   1. inner\n   2. inner two\n2. two"],
  ["a list that starts later", "4. four\n5. five"],
  ["checklists", "- [ ] open\n  - [x] done\n- [x] **bold**\n- [ ] "],
  ["mixed list items", "- a\n- [ ] b\n- c"],
  ["tables", "| a | b |\n| --- | --- |\n| **1** | x\\|y |\n| one<br>two |  |"],
  ["code", "```typescript\nconst a = 1;\n\n  if (a < 2) `<br />` // \\*\n```\n\n````\n```\n````\n\nUse `a<b>` here"],
  ["quotes and dividers", "> one\n> two\n\n---\n\n> three"],
  ["links", "[docs](https://a.dev/x?a=1&b=2) and <https://b.dev/c_d> and [**bold**](mailto:a@b.c)"],
  ["file mentions", "See [plan.pdf](<badami-file:%2FUsers%2Fme%2Fplan%20(1).pdf>) now"],
  ["line breaks", "one\ntwo\n\\\nfour\n\n- a\\\n  b"],
  ["HTML as text", "Use <Card> and <div>text</div>\n\n<section>\n<p>x</p>"],
])("reads back %s", async (_, markdown) => {
  expect(await documentToMarkdown(await markdownToDocument(markdown))).toBe(markdown);
});

it("reads the block types back, not just the text", async () => {
  const blocks = JSON.parse(
    await markdownToDocument("## T\n\n- [x] done\n  - sub\n\n```js\nx\n```\n\n| a |\n| --- |\n| b |"),
  );
  expect(blocks).toMatchObject([
    { type: "heading", props: { level: 2 } },
    { type: "checkListItem", props: { checked: true }, children: [{ type: "bulletListItem" }] },
    { type: "codeBlock", props: { language: "js" } },
    { type: "table", content: { rows: [{}, {}] } },
  ]);
  expect(blocks.every((b: { id: string }) => b.id)).toBe(true);
});

it.each([
  "2 * 3 * 4 and *not italic*",
  "snake_case __init__ `tick` ~~x~~",
  "# not a heading",
  "1. not a list",
  "- not a list",
  "[note]: not a definition",
  "[x](y) &amp; <br> C:\\*",
  "a\n---",
])("keeps %j as plain text", async (value) => {
  const markdown = await documentToMarkdown(save(paragraph(value)));
  const [first, ...rest] = JSON.parse(await markdownToDocument(markdown));
  expect(rest).toEqual([]);
  expect(first).toMatchObject({ type: "paragraph", content: [{ text: value }] });
});

it("survives old, empty, and broken content", async () => {
  expect(await documentToMarkdown(null)).toBe("");
  expect(await documentToMarkdown("[]")).toBe("");
  expect(await documentToMarkdown("old\nplain text")).toBe("old\n\nplain text");
  expect(await documentToMarkdown('[{"type":"paragraph"')).toBe('[{"type":"paragraph"');
  expect(await documentToMarkdown("[1, 2]")).toBe("[1, 2]");
  expect(
    await documentToMarkdown(
      save(
        { type: "mystery", content: [text("kept")] },
        { type: "paragraph" },
        { type: "table", content: { rows: [{ cells: [[text("old")], "cell"] }] } },
      ),
    ),
  ).toBe("kept\n\n| old | cell |\n| --- | --- |");
});

const pasted = block("image", undefined, { url: "data:image/png;base64,AAAA", name: "shot.png", previewWidth: 300 });

it("never shows the data of pasted images, and puts them back", async () => {
  const content = save(paragraph("before"), pasted);
  const markdown = await documentToMarkdown(content);
  expect(markdown).toBe(`before\n\n![shot.png](embedded:${pasted.id})`);

  const replaced = JSON.parse(await markdownToDocument(markdown.replace("before", "after"), content));
  expect(replaced[1]).toEqual(JSON.parse(JSON.stringify(pasted)));
  await expect(markdownToDocument(markdown)).rejects.toThrow("is not in this text");
});

it("turns new media from the web into links, and keeps what was there", async () => {
  const old = save(
    block("image", undefined, { url: "https://a.dev/logo.png", name: "logo", previewWidth: 99 }),
    block("videoEmbed", undefined, { url: "https://youtu.be/abc", caption: "" }),
  );
  const added = "![x](https://evil.dev/a.png?q=secret)\n\n![v](https://youtu.be/new)\n\n- ![](//evil.dev/b.mp4)";
  const markdown = `${await documentToMarkdown(old)}\n\n${added}`;

  const kept = JSON.parse(await markdownToDocument(markdown, old));
  expect(kept.slice(0, 2)).toEqual(JSON.parse(old));
  for (const result of [
    JSON.stringify(kept.slice(2)),
    await markdownToDocument(markdown),
    await appendMarkdown(null, added),
    await replacePassage(save(paragraph("here")), "here", added),
  ]) {
    expect(result).not.toMatch(/"type":"(image|video|videoEmbed|audio|file)"/);
    expect(result).toContain('"href":"https://evil.dev/a.png?q=secret"');
  }
  // An existing image can't be pointed somewhere else either.
  expect(await replacePassage(old, "a.dev/logo", "evil.dev/logo")).not.toContain('"type":"image"');
});

it("appends without changing a byte of what is there", async () => {
  const content = save(paragraph("colored", { textColor: "red" }), pasted, paragraph(""));
  const appended = await appendMarkdown(content, "## New\n\n- item");
  expect(appended.startsWith(content.slice(0, -1))).toBe(true);
  expect(JSON.parse(appended)).toHaveLength(5);
  expect(await documentToMarkdown(await appendMarkdown("plain", "more"))).toBe("plain\n\nmore");
  expect(await documentToMarkdown(await appendMarkdown(null, "more"))).toBe("more");
  expect(await appendMarkdown(content, " ")).toBe(content);
});

it("replaces a passage only when it occurs exactly once", async () => {
  const content = save(paragraph("price 10"), paragraph("price 20"));
  await expect(replacePassage(content, "price", "x")).rejects.toThrow("more than once");
  await expect(replacePassage(content, "price 30", "x")).rejects.toThrow("not found");
  await expect(replacePassage(content, "Price 10", "x")).rejects.toThrow("not found");
  expect(await documentToMarkdown(await replacePassage(content, "price 10", "price 11"))).toBe(
    "price 11\n\nprice 20",
  );
});

it("leaves everything around a replaced passage as it was", async () => {
  const child = paragraph("child");
  const blocks = [
    pasted,
    block("bulletListItem", [text("red ", { textColor: "red" }), text("plain")], { textColor: "blue" }, [child]),
    block("numberedListItem", [text("one")]),
    block("numberedListItem", [text("two!")]),
  ];
  const content = save(...blocks);

  const inPlace = structuredClone(blocks) as any[];
  inPlace[1].content[0].text = "green ";
  expect(await replacePassage(content, "red ", "green ")).toBe(save(...inPlace));

  const rewritten = JSON.parse(await replacePassage(content, "- red plain", "- **new**\n- added"));
  expect(rewritten.map((b: any) => b.type)).toEqual([
    "image",
    "bulletListItem",
    "bulletListItem",
    "numberedListItem",
    "numberedListItem",
  ]);
  expect(rewritten[1]).toMatchObject({ id: blocks[1].id, props: { textColor: "blue" } });
  expect(rewritten[2].children).toEqual([JSON.parse(JSON.stringify(child))]);

  const removed = JSON.parse(await replacePassage(content, "1. one\n2. two!", ""));
  expect(removed).toEqual(JSON.parse(save(...blocks.slice(0, 2))));

  const second = JSON.parse(await replacePassage(content, "two!", "**two**"));
  expect(second[3].props.start).toBeUndefined();
  expect(await documentToMarkdown(JSON.stringify(second))).toContain("1. one\n2. **two**");
});

it("edits nested items across siblings only", async () => {
  const content = await markdownToDocument("- a\n  - b\n  - c\n    - d\n- e");
  const edited = await replacePassage(content, "b\n  - c", "**B**\n  - *C*");
  expect(await documentToMarkdown(edited)).toBe("- a\n  - **B**\n  - *C*\n    - d\n- e");
  expect(JSON.parse(edited)[0].id).toBe(JSON.parse(content)[0].id);
});
