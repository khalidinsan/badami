import { useCallback, useRef } from "react";
import { create } from "zustand";
import {
  DEFAULT_PASSPHRASE_OPTIONS,
  DEFAULT_PASSWORD_OPTIONS,
  generatePassphrase,
  generatePassword,
  type GeneratedPassword,
  type PassphraseOptions,
  type PasswordOptions,
} from "@/lib/credentialSecret";
import { useCredentialStore } from "@/stores/credentialStore";

export type GeneratorKind = "password" | "passphrase";
const KEPT = 10;

/** What was chosen last, and what was taken, until the app closes or the vault locks. */
const useGeneratorStore = create<{
  kind: GeneratorKind;
  password: PasswordOptions;
  passphrase: PassphraseOptions;
  recent: { value: string; at: number }[];
  result: GeneratedPassword | null;
  error: unknown;
}>(() => ({
  kind: "password",
  password: DEFAULT_PASSWORD_OPTIONS,
  passphrase: DEFAULT_PASSPHRASE_OPTIONS,
  recent: [],
  result: null,
  error: null,
}));

useCredentialStore.subscribe((state, before) => {
  if (state.vaultStatus === "locked" && before.vaultStatus !== "locked") {
    useGeneratorStore.setState({ recent: [], result: null });
  }
});

export function usePasswordGenerator() {
  const { kind, password, passphrase, recent, result, error } = useGeneratorStore();
  const latestRequest = useRef(0);

  /** Make a new one, after changing the options if any are given. */
  const generate = useCallback(
    async (changes: {
      kind?: GeneratorKind;
      password?: Partial<PasswordOptions>;
      passphrase?: Partial<PassphraseOptions>;
    } = {}) => {
      useGeneratorStore.setState((s) => ({
        kind: changes.kind ?? s.kind,
        password: { ...s.password, ...changes.password },
        passphrase: { ...s.passphrase, ...changes.passphrase },
      }));
      const chosen = useGeneratorStore.getState();
      const request = ++latestRequest.current;
      try {
        const made =
          chosen.kind === "password"
            ? await generatePassword(chosen.password)
            : await generatePassphrase(chosen.passphrase);
        if (request === latestRequest.current) useGeneratorStore.setState({ result: made, error: null });
      } catch (err) {
        // The old one doesn't match the options any more
        if (request === latestRequest.current) useGeneratorStore.setState({ result: null, error: err });
      }
    },
    [],
  );

  /** Remember one that was copied or used, in case the site didn't take it. */
  const keep = useCallback((value: string) => {
    useGeneratorStore.setState((s) => ({
      recent: [{ value, at: Date.now() }, ...s.recent.filter((r) => r.value !== value)].slice(0, KEPT),
    }));
  }, []);

  return { kind, password, passphrase, recent, result, error, generate, keep };
}
