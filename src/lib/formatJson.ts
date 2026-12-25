/**
 * Indent JSON without changing any value. `JSON.parse` plus `stringify` would
 * round numbers above 2^53, drop duplicate keys, and rewrite escapes.
 * Returns null when the text is not JSON.
 */
export function formatJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }

  let out = "";
  let depth = 0;
  const newline = () => "\n" + "  ".repeat(depth);
  // A string, a bracket or separator, or a number / true / false / null
  const tokens = text.match(/"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "{" || token === "[") {
      const next = tokens[i + 1];
      if (next === "}" || next === "]") {
        out += token + next;
        i++;
      } else {
        depth++;
        out += token + newline();
      }
    } else if (token === "}" || token === "]") {
      depth--;
      out += newline() + token;
    } else if (token === ",") {
      out += "," + newline();
    } else if (token === ":") {
      out += ": ";
    } else {
      out += token;
    }
  }
  return out;
}
