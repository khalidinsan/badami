import { describe, expect, it } from "vitest";
import { formatEnvFile } from "@/lib/envFile";

const line = (value: string) => formatEnvFile([{ key: "KEY", value }]);

describe("formatEnvFile", () => {
  it("leaves simple values unquoted", () => {
    expect(line("postgres://db.example.com:5432/app")).toBe(
      "KEY=postgres://db.example.com:5432/app\n",
    );
    expect(line("")).toBe("KEY=\n");
  });

  it("quotes values that a parser would cut or expand", () => {
    expect(line("a # b")).toBe("KEY='a # b'\n");
    expect(line('p"a$s\\')).toBe("KEY='p\"a$s\\'\n");
    expect(line("line 1\nline 2")).toBe("KEY='line 1\nline 2'\n");
  });

  it("escapes inside double quotes when the value has a single quote", () => {
    expect(line("it's \"$5\" \\ `x`")).toBe('KEY="it\'s \\"\\$5\\" \\\\ \\`x\\`"\n');
  });
});
