import { useCallback, useRef, useState } from "react";
import {
  DEFAULT_PASSWORD_OPTIONS,
  generatePassword,
  type GeneratedPassword,
  type PasswordOptions,
} from "@/lib/credentialSecret";

export function usePasswordGenerator() {
  const [options, setOptions] = useState(DEFAULT_PASSWORD_OPTIONS);
  const [result, setResult] = useState<GeneratedPassword | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latestOptions = useRef(DEFAULT_PASSWORD_OPTIONS);
  const latestRequest = useRef(0);

  /** Make a new password, after changing options if any are given. */
  const generate = useCallback(async (changes?: Partial<PasswordOptions>) => {
    const next = { ...latestOptions.current, ...changes };
    latestOptions.current = next;
    setOptions(next);
    const request = ++latestRequest.current;
    try {
      const generated = await generatePassword(next);
      if (request !== latestRequest.current) return;
      setResult(generated);
      setError(null);
    } catch (err) {
      if (request !== latestRequest.current) return;
      // The old password doesn't match the options any more
      setResult(null);
      setError(err);
    }
  }, []);

  return { options, result, error, generate };
}
