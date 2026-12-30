import { expect, test } from "vitest";
import { isTerminalReply, pastedLines, reportedFolder } from "../terminalText";

test("tells answers of the terminal from what the user types", () => {
  // Cursor position, device, mode, focus, mouse, colour
  for (const reply of ["\x1b[12;40R", "\x1b[?1;2c", "\x1b[>0;276;0c", "\x1b[0n", "\x1b[?2026;2$y", "\x1b[I", "\x1b[O", "\x1b[<0;10;5M", "\x1b[<0;10;5m", "\x1b[M #!", "\x1b]11;rgb:0a0a/1212/2929\x1b\\", "\x1bP1$r0m\x1b\\"]) {
    expect(isTerminalReply(reply), JSON.stringify(reply)).toBe(true);
  }
  // Text, Ctrl+C, arrows, Alt+arrow, F5, Delete, Escape, Alt+P, Alt+], a paste
  for (const input of ["a", "\x03", "\x1b[A", "\x1bOA", "\x1b[1;3D", "\x1b[15~", "\x1b[3~", "\x1b", "\x1bP", "\x1b]", "\x1b[200~ls\x1b[201~"]) {
    expect(isTerminalReply(input), JSON.stringify(input)).toBe(false);
  }
});

test("reads the folder that a shell reports", () => {
  expect(reportedFolder("file://web1/var/www/my%20shop")).toBe("/var/www/my shop");
  expect(reportedFolder("file:///")).toBe("/");
  for (const bad of ["", "/var/www", "file://web1", "http://web1/x", "file://web1/%zz", "file://web1/a%0Arm%20-r"]) {
    expect(reportedFolder(bad), bad).toBeNull();
  }
});

test("counts pasted lines without the line break at the end", () => {
  expect(pastedLines("ls -la\n")).toBe(1);
  expect(pastedLines("a\r\nb\rc\n\n")).toBe(3);
});
