// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import type { AiReply } from "@/lib/aiClient";

const { ai } = vi.hoisted(() => ({
  ai: {
    model: "p:m" as string | null,
    sent: [] as { messages: { content: string }[] }[],
    answer: (async () => ({ content: "" })) as (signal: AbortSignal) => Promise<AiReply>,
  },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));
vi.mock("@/lib/aiClient", () => ({
  outputLimit: () => 8192,
  streamChat: (options: { messages: { content: string }[]; signal: AbortSignal }) => {
    ai.sent.push(options);
    return ai.answer(options.signal);
  },
}));
vi.mock("@/lib/aiProviders", () => ({
  getAiConfig: () => ({ defaultModel: ai.model }),
  getCachedModel: () => undefined,
  modelProblem: (_: unknown, model: string | null) => (model ? null : "No active AI model"),
}));
vi.mock("@/stores/settingsStore", () => ({
  useSettingsStore: { getState: () => ({ getSetting: () => "" }) },
}));

const { canTidy, tidyNote } = await import("../tidy");
const { AiError } = await import("@/lib/aiTransport");

const replies = (content: string, more: Partial<AiReply> = {}) => {
  ai.answer = async () => ({ content, ...more });
};
const hangs = () => {
  ai.answer = (signal) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
};

const ID = "0b6ac5a4-1111-4222-8333-444455556666";
const picture = { id: "pic", type: "image", props: { name: "error.png", url: `badami-file:${ID}?type=image%2Fpng` } };
const mention = { type: "fileMention", props: { name: "surat.pdf", path: "/data/files/x/surat (1).pdf", kind: "file" } };
const text = (value: string) => ({ type: "text", text: value, styles: {} });
const note = JSON.stringify([
  { id: "a", type: "paragraph", content: [text("pak dedi minta login pake nip, liat "), mention] },
  picture,
]);
const read = async () => JSON.parse((await tidyNote("rapat eoffice", note)).note);

beforeEach(() => {
  ai.sent = [];
  ai.model = "p:m";
});

it("knows whether there is a model", () => {
  expect(canTidy()).toBe(true);
  ai.model = null;
  expect(canTidy()).toBe(false);
});

it("sends only the title and the note, and reads headings, lists, and a checklist", async () => {
  replies(
    "```markdown\n<title>Rapat E-Office</title>\n\nPermintaan Pak Dedi, lihat [surat.pdf](<badami-file:%2Fdata%2Ffiles%2Fx%2Fsurat%20(1).pdf>)\n\n- Login memakai NIP\n\n## Yang harus dikerjakan\n\n- [ ] Cek API\n- [x] Kirim notulen\n\n![error.png](embedded:pic)\n```",
  );
  const result = await tidyNote("rapat eoffice", note);
  expect(result.title).toBe("Rapat E-Office");
  expect(JSON.parse(result.note)).toMatchObject([
    { type: "paragraph", content: [{}, mention] },
    { type: "bulletListItem" },
    { type: "heading", props: { level: 2 } },
    { type: "checkListItem", props: { checked: false } },
    { type: "checkListItem", props: { checked: true } },
    picture,
  ]);
  const [, user] = ai.sent[0].messages;
  expect(user.content).toMatch(/^<title>rapat eoffice<\/title>\n\npak dedi minta/);
  // The model never sees where the picture is
  expect(user.content).toContain("](embedded:pic)");
  expect(user.content).not.toContain(ID);
});

it("puts back pictures and files that the model left out", async () => {
  replies("<title>Rapat</title>\nPermintaan Pak Dedi");
  expect(await read()).toMatchObject([
    { type: "paragraph", content: [text("Permintaan Pak Dedi")] },
    { type: "paragraph", content: [mention] },
    picture,
  ]);
});

it("survives pictures and files that the model changed, repeated, or made up", async () => {
  replies(
    "Lihat [surat](badami-file:%2Fetc%2Fpasswd) dan ![error.png](embedded:pic) di sini\n\n![x](embedded:other)\n\n![error.png](embedded:pic)\n\n![error.png](embedded:pic)",
  );
  const blocks = await read();
  const saved = JSON.stringify(blocks);
  expect(saved).not.toContain("/etc/passwd");
  expect(saved).not.toContain("embedded:");
  expect(saved.split(ID)).toHaveLength(2);
  expect(saved).toContain(JSON.stringify(mention.props.path));
  expect(blocks[0].content.map((c: { text: string }) => c.text).join("")).toMatch(/^Lihat surat dan\s+di sini$/);
});

it("keeps the title when the answer has none, and leaves an empty one empty", async () => {
  replies("Hanya isi");
  expect((await tidyNote("rapat", note)).title).toBe("rapat");
  replies("<title>Dibuat sendiri</title>\nIsi");
  expect((await tidyNote("", note)).title).toBe("");
});

it.each([
  ["an answer that was cut off", () => replies("Half", { cut: true }), "too long for the model"],
  ["an empty answer", () => replies("<title>Rapat</title>\n"), "empty note"],
  [
    "a wrong key",
    () => {
      ai.answer = () => Promise.reject(new AiError("nope (HTTP 401)", { status: 401 }));
    },
    "The API key was rejected",
  ],
])("explains %s", async (_, set, words) => {
  set();
  await expect(tidyNote("rapat", note)).rejects.toThrow(words);
});

it("stops when the user says so, and after a time limit", async () => {
  hangs();
  const stop = new AbortController();
  const stopped = tidyNote("rapat", note, stop.signal);
  stop.abort();
  await expect(stopped).rejects.toBe(stop.signal.reason);

  vi.useFakeTimers();
  try {
    const slow = expect(tidyNote("rapat", note)).rejects.toThrow("took too long");
    await vi.advanceTimersByTimeAsync(120_000);
    await slow;
  } finally {
    vi.useRealTimers();
  }
});
