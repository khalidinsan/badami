export const WHO = ["owner", "group", "public"] as const;
export const RIGHTS = ["read", "write", "execute"] as const;
export type Who = (typeof WHO)[number];
export type Right = (typeof RIGHTS)[number];

const bitOf = (who: Who, right: Right) => (4 >> RIGHTS.indexOf(right)) << (6 - 3 * WHO.indexOf(who));

export const hasRight = (mode: number, who: Who, right: Right) => (mode & bitOf(who, right)) !== 0;
export const toggleRight = (mode: number, who: Who, right: Right) => mode ^ bitOf(who, right);

/** 0o755 as "755", and 0o2755 as "2755" */
export const toOctal = (mode: number) => (mode & 0o7777).toString(8).padStart(3, "0");

/** Null while the text isn't three or four octal digits. */
export const fromOctal = (text: string): number | null =>
  /^[0-7]{3,4}$/.test(text) ? parseInt(text, 8) : null;
