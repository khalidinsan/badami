import { describe, expect, it, vi } from "vitest";
import { describeAiError } from "@/lib/aiErrors";
import { AiError } from "@/lib/aiTransport";

vi.stubGlobal("navigator", { onLine: true });

const http = (status: number, error: object) => AiError.from(error, "Request failed", status);

describe("describeAiError", () => {
  it.each([
    [http(401, { type: "authentication_error", message: "invalid x-api-key" }), /key was rejected/],
    [http(429, { code: "insufficient_quota", type: "insufficient_quota", message: "You exceeded your current quota" }), /No credit/],
    [http(400, { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." }), /No credit/],
    [http(402, { code: 402, message: "Insufficient credits" }), /No credit/],
    [http(429, { type: "rate_limit_error", message: "Rate limited" }), /Too many requests/],
    [http(404, { type: "not_found_error", message: "model: claude-x" }), /Model not found/],
    [http(400, { code: 400, message: "foo/bar is not a valid model ID" }), /Model not found/],
    [http(400, { code: "context_length_exceeded", message: "Too many tokens" }), /too long/],
    [http(400, { type: "invalid_request_error", message: "prompt is too long: 210000 tokens > 200000 maximum" }), /too long/],
    [AiError.from({ type: "overloaded_error", message: "Overloaded" }, ""), /having problems/],
    [new AiError("Could not reach api.openai.com: dns error", { code: "network" }), /Couldn't reach/],
    [new AiError("The reply reached the length limit.", { code: "length" }), /cut off/],
    [new Error("Something else"), /reply failed/],
  ])("explains %s", (err, title) => {
    expect(describeAiError(err).title).toMatch(title);
  });
});
