import { useCallback, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export interface PasswordOptions {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  numbers: boolean;
  symbols: boolean;
  excludeAmbiguous: boolean;
}

interface GeneratedPassword {
  password: string;
  strength: string;
}

const DEFAULT_OPTIONS: PasswordOptions = {
  length: 20,
  uppercase: true,
  lowercase: true,
  numbers: true,
  symbols: true,
  excludeAmbiguous: false,
};

export function usePasswordGenerator() {
  const [options, setOptions] = useState(DEFAULT_OPTIONS);
  const [result, setResult] = useState<GeneratedPassword | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latestOptions = useRef(DEFAULT_OPTIONS);
  const latestRequest = useRef(0);

  /** Make a new password, after changing options if any are given. */
  const generate = useCallback(async (changes?: Partial<PasswordOptions>) => {
    const next = { ...latestOptions.current, ...changes };
    latestOptions.current = next;
    setOptions(next);
    const request = ++latestRequest.current;
    try {
      const { excludeAmbiguous, ...rest } = next;
      const generated = await invoke<GeneratedPassword>("generate_password", {
        options: { ...rest, exclude_ambiguous: excludeAmbiguous },
      });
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
