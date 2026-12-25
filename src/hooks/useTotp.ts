import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { toByteArray } from "./useCredentials";

interface TotpCode {
  code: string;
  remaining_seconds: number;
  period: number;
}

interface UseTotpOptions {
  encryptedSecret: unknown;
  iv: unknown;
  digits: number;
  period: number;
  algorithm: string;
}

/** The current code of a stored TOTP secret, refreshed when its period ends. */
export function useTotp({ encryptedSecret, iv, digits, period, algorithm }: UseTotpOptions) {
  const [code, setCode] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(period);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let expiresAt = 0;

    const fetchCode = async () => {
      expiresAt = Infinity; // One request at a time
      try {
        const result = await invoke<TotpCode>("totp_generate_code", {
          encryptedSecret: toByteArray(encryptedSecret),
          iv: toByteArray(iv),
          digits,
          period,
          algorithm,
        });
        if (cancelled) return;
        expiresAt = Date.now() + result.remaining_seconds * 1000;
        setCode(result.code);
        setRemainingSeconds(result.remaining_seconds);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setCode(null);
        setError(err);
      }
    };

    const tick = () => {
      if (Date.now() >= expiresAt) fetchCode();
      else if (expiresAt !== Infinity) {
        setRemainingSeconds(Math.ceil((expiresAt - Date.now()) / 1000));
      }
    };
    fetchCode();
    const timer = setInterval(tick, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [encryptedSecret, iv, digits, period, algorithm, attempt]);

  return { code, remainingSeconds, error, retry: () => setAttempt((n) => n + 1) };
}
