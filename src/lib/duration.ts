/** Minutes in "45", "45m", "1h 30m" or "1.5h". Undefined when it is not a duration. */
export function parseDuration(input: string): number | undefined {
  const text = input.trim();
  if (/^\d+$/.test(text)) return Number(text);
  const match = /^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/i.exec(text);
  if (!match || (!match[1] && !match[2])) return undefined;
  return Math.round(Number(match[1] ?? 0) * 60) + Number(match[2] ?? 0);
}

export function formatDuration(minutes: number | null | undefined): string {
  if (!minutes) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h > 0 && `${h}h`, m > 0 && `${m}m`].filter(Boolean).join(" ");
}
