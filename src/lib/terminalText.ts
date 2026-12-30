import type { Terminal } from "@xterm/xterm";

/**
 * Whether the terminal itself wrote this: an answer about its cursor or
 * colours, a mouse event, or a change of focus. Only the shell that asked may
 * get it, so it is not typed into other panes.
 */
export const isTerminalReply = (data: string) =>
  /^\x1b(?:\[[?>=]?[\d;]*(?:[Rcnt]|\$y)$|\[[IO]$|\[<|\[M|[\]P].)/.test(data);

/** The folder in `OSC 7`, which many shells send with each prompt: `file://host/folder`. */
export function reportedFolder(data: string): string | null {
  const path = /^file:\/\/[^/]*(\/.*)$/.exec(data)?.[1];
  if (!path) return null;
  try {
    const folder = decodeURIComponent(path);
    // It ends up in a command.
    return /[\x00-\x1f\x7f]/.test(folder) ? null : folder;
  } catch {
    return null;
  }
}

/** Lines that would each run as a command. A line break at the end doesn't count. */
export const pastedLines = (text: string) => text.trim().split(/\r\n?|\n/).length;

/**
 * Undo what a program left behind when the connection dropped, such as the
 * screen of an editor or a hidden cursor, then write `message`. The scrollback
 * stays.
 */
export function leaveProgram(term: Terminal, message: string) {
  // Ends an escape sequence that was cut off, before looking at the state.
  term.write("\x18", () => {
    const leaveScreen = term.buffer.active.type === "alternate" ? "\x1b[?1049l" : "";
    const mouseOff = [9, 1000, 1002, 1003, 1005, 1006].map((mode) => `\x1b[?${mode}l`).join("");
    term.write(`${leaveScreen}\x1b[!p${mouseOff}\x1b[0 q\r\n\x1b[2m[${message}]\x1b[0m\r\n`);
  });
}

/** Everything in the terminal, with wrapped lines joined again */
export function terminalText(term: Terminal): string {
  const buffer = term.buffer.normal;
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i);
    if (!line) continue;
    const wraps = buffer.getLine(i + 1)?.isWrapped ?? false;
    const text = line.translateToString(!wraps);
    if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
