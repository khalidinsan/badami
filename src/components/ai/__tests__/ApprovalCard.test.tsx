// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalCard } from "@/components/ai/ApprovalCard";
import type { Approval } from "@/lib/aiTools/types";

let host: HTMLElement;
let root: Root;
let now = 0;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  now = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(approval: Partial<Approval>) {
  const onAnswer = vi.fn();
  act(() =>
    root.render(
      <ApprovalCard
        approval={{ title: "Run this?", confirmLabel: "Allow", ...approval }}
        onAnswer={onAnswer}
      />,
    ),
  );
  now += 1_000;
  return onAnswer;
}

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
const click = (label: string) => act(() => button(label).click());

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ApprovalCard", () => {
  it("answers null when refused, without what was typed", () => {
    const onAnswer = render({ inputs: [{ key: "password", label: "Password", secret: true }] });
    type(host.querySelector("input")!, "hunter2");
    click("Not now");
    expect(onAnswer.mock.calls).toEqual([[null]]);
  });

  it("shows all of the code", () => {
    const code = Array.from({ length: 500 }, (_, i) => `rm -rf /srv/${i}`).join("\n");
    render({ code });
    expect(host.querySelector("pre")!.textContent).toBe(code);
  });

  it("allows once, however often it is clicked", () => {
    const onAnswer = render({});
    click("Allow");
    click("Allow");
    expect(onAnswer.mock.calls).toEqual([[{ inputs: {}, remember: false }]]);
  });

  it("ignores a click that was meant for the previous card", () => {
    const onAnswer = render({ destructive: true });
    now -= 900;
    click("Allow");
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("needs every required input, and masks the secret ones", () => {
    const onAnswer = render({
      inputs: [
        { key: "user", label: "User", optional: true },
        { key: "password", label: "Password", secret: true },
      ],
    });
    const [user, password] = host.querySelectorAll("input");
    expect([user.type, password.type]).toEqual(["text", "password"]);
    expect(button("Allow").disabled).toBe(true);
    type(password, "hunter2");
    click("Allow");
    expect(onAnswer).toHaveBeenCalledWith({ inputs: { password: "hunter2" }, remember: false });
  });

  it("keeps the line breaks of a pasted private key, still masked", () => {
    const onAnswer = render({ inputs: [{ key: "key", label: "Private key", secret: true }] });
    const key = "-----BEGIN KEY-----\nabc\n-----END KEY-----\n";
    act(() => {
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      host
        .querySelector("input")!
        .dispatchEvent(Object.assign(paste, { clipboardData: { getData: () => key } }));
    });
    expect(host.querySelector("textarea")!.className).toContain("text-security:disc");
    click("Allow");
    expect(onAnswer).toHaveBeenCalledWith({ inputs: { key }, remember: false });
  });

  it("remembers only when the user asks for it", () => {
    const onAnswer = render({ remember: { key: "server:1:read", label: "Allow in this chat" } });
    act(() => host.querySelector<HTMLElement>("[role=checkbox]")!.click());
    click("Allow");
    expect(onAnswer).toHaveBeenCalledWith({ inputs: {}, remember: true });
  });

  it("doesn't run something destructive by pressing Enter in a field, and never takes focus", () => {
    const onAnswer = render({
      destructive: true,
      inputs: [{ key: "name", label: "Name", optional: true }],
    });
    expect(document.activeElement).toBe(document.body);
    act(() => {
      host
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onAnswer).not.toHaveBeenCalled();
  });
});
