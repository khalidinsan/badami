import { parseLine } from "./parse";
import type { Destination, Draft, Meaning, ParseContext, ParsedLine, Token, TokenKind } from "./types";

export const EMPTY_DRAFT: Draft = {
  line: "",
  ignored: [],
  picked: {},
  note: null,
  files: [],
  destination: null,
  source: "typed",
  editedAt: null,
};

/** The line with a part that was picked away, such as "No date": its words are plain words again. */
function titleWithout(kinds: TokenKind[], draft: Draft, parsed: ParsedLine, context: ParseContext): string {
  const ignored = [...draft.ignored];
  let refused: Token | undefined;
  while ((refused = parsed.tokens.find((token) => kinds.includes(token.kind)))) {
    ignored.push(refused.text);
    parsed = parseLine(draft.line, { ...context, ignored });
  }
  return parsed.title;
}

/** What a draft means: the line as it is read, with the values picked in the chips over it. */
export function readDraft(
  draft: Draft,
  projects: ParseContext["projects"],
  now?: Date,
): { parsed: ParsedLine; meaning: Meaning } {
  const { line, ignored } = draft;
  const picked = { ...draft.picked };
  // The project may be deleted while the draft waits. An empty list is not loaded yet.
  if (picked.projectId && projects.length > 0 && !projects.some((p) => p.id === picked.projectId)) {
    delete picked.projectId;
  }
  const context = { projects, now };
  const parsed = parseLine(line, { ...context, ignored });

  const said: Pick<Meaning, "date" | "time" | "repeat" | "priority" | "projectId"> = {
    date: null,
    time: null,
    repeat: null,
    priority: null,
    projectId: null,
  };
  for (const token of parsed.tokens) {
    if (token.kind === "date") {
      said.date = token.date;
      said.time = token.time;
      said.repeat = token.repeat;
    } else if (token.kind === "priority") said.priority = token.priority;
    else said.projectId = token.projectId;
  }

  const { date, time, repeat } =
    picked.date === undefined ? said : (picked.date ?? { date: null, time: null, repeat: null });
  const priority = picked.priority === undefined ? said.priority : picked.priority;
  const projectId = picked.projectId === undefined ? said.projectId : picked.projectId;

  const byRule: Destination = date || projectId || priority ? "task" : "shelf";
  // A page has to be in a project
  const destination =
    draft.destination === "page" && !projectId ? byRule : (draft.destination ?? byRule);

  const refused: TokenKind[] = [];
  if (picked.date === null) refused.push("date");
  if (picked.priority === null) refused.push("priority");
  if (picked.projectId === null) refused.push("project");
  const title = refused.length ? titleWithout(refused, draft, parsed, context) : parsed.title;

  return { parsed, meaning: { title, date, time, repeat, priority, projectId, destination } };
}
