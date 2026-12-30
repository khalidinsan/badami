import { AiError } from "@/lib/aiTransport";
import { errorText } from "@/lib/errors";

export interface AiFailure {
  title: string;
  /** What to do about it */
  detail: string;
  /** The fix is in Settings → AI assistant */
  settings?: boolean;
}

/** Explain a failed AI request in terms the user can act on. */
export function describeAiError(err: unknown): AiFailure {
  const text = errorText(err);
  const { status, code = "" } = err instanceof AiError ? err : new AiError(text);
  const matches = (pattern: RegExp) => pattern.test(`${code} ${text}`);

  if (code === "config") {
    return { title: "AI isn't set up yet", detail: text, settings: true };
  }
  if (code === "length") {
    return {
      title: "The reply was cut off",
      detail: "The model reached its output limit before it answered. Ask for less at a time, or choose another model.",
    };
  }
  if (code === "network") {
    return navigator.onLine
      ? { title: "Couldn't reach the AI provider", detail: text }
      : { title: "You're offline", detail: "Connect to the internet, then try again." };
  }
  // Before the rate limit: OpenAI also answers 429 when the credit is used up.
  if (
    status === 402 ||
    matches(/insufficient_quota|credit balance|insufficient (credit|balance|fund)|exceeded your current quota/i)
  ) {
    return {
      title: "No credit or quota left with this provider",
      detail: "Top up your account at the provider, or choose a model from another one.",
    };
  }
  if (
    status === 401 ||
    matches(/authentication_error|invalid_api_key|(invalid|incorrect) (x-)?api[ -]key/i) ||
    (status === 403 && matches(/permission|api[ -]key/i))
  ) {
    return {
      title: "The API key was rejected",
      detail: "Check the provider's API key in Settings, then try again.",
      settings: true,
    };
  }
  if (status === 429 || matches(/rate_limit/i)) {
    return {
      title: "Too many requests",
      detail: "The provider is limiting requests. Wait a moment, then try again.",
    };
  }
  if (
    status === 413 ||
    matches(/context_length|context (length|window|size)|maximum context|prompt is too long|input is too long/i)
  ) {
    return {
      title: "This chat is too long for the model",
      detail: "Start a new chat, or choose a model with a larger context.",
    };
  }
  if (
    status === 404 ||
    matches(/model_not_found|model\b.*(not found|does not exist|not a valid)|not a valid model/i)
  ) {
    return {
      title: "Model not found",
      detail: `Choose another model, or check the provider in Settings. ${text}`,
      settings: true,
    };
  }
  if ((status && status >= 500) || matches(/overloaded|server_error|api_error/i)) {
    return {
      title: "The provider is having problems",
      detail: `Try again in a moment. ${text}`,
    };
  }
  return { title: "The reply failed", detail: text };
}
