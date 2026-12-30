import type { TotpInput } from "@/stores/credentialStore";

export type TotpOptions = Partial<Omit<TotpInput, "secret">>;

export const TOTP_ALGORITHMS = ["SHA1", "SHA256", "SHA512"];

export function checkTotp({ digits, period, algorithm }: Omit<TotpInput, "secret">) {
  if (![6, 7, 8].includes(digits)) throw new Error("TOTP digits must be 6, 7, or 8.");
  if (!Number.isInteger(period) || period < 1 || period > 300) {
    throw new Error("The TOTP period must be from 1 to 300 seconds.");
  }
  if (!TOTP_ALGORITHMS.includes(algorithm)) {
    throw new Error(`The TOTP algorithm must be one of: ${TOTP_ALGORITHMS.join(", ")}`);
  }
}

/** Read a setup key or an otpauth:// link. The errors don't repeat it. */
export function parseTotp(text: string, options: TotpOptions = {}): TotpInput {
  const link = /^otpauth:\/\/(\w+)\/[^?]*\?(.*)$/i.exec(text.trim());
  if (link && link[1].toLowerCase() !== "totp") {
    throw new Error("That otpauth:// link isn't for TOTP codes.");
  }
  const params = new URLSearchParams(link?.[2]);
  const secret = (link ? (params.get("secret") ?? "") : text).replace(/[\s=-]/g, "").toUpperCase();
  if (!/^[A-Z2-7]{8,}$/.test(secret)) {
    throw new Error("The setup key isn't valid. It has letters and the digits 2 to 7.");
  }
  const totp = {
    // The backend refuses keys under 16 bytes. HMAC pads keys with zeros, and "A" is
    // zero, so this gives the same codes.
    secret: secret.padEnd(26, "A"),
    digits: Number(params.get("digits") ?? options.digits ?? 6),
    period: Number(params.get("period") ?? options.period ?? 30),
    algorithm: (params.get("algorithm") ?? options.algorithm ?? "SHA1").toUpperCase(),
  };
  checkTotp(totp);
  return totp;
}
