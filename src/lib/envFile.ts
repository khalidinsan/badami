// Safe without quotes in .env parsers and in a shell
const PLAIN_VALUE = /^[\w./:@%+,=~-]*$/;

function quote(value: string): string {
  if (PLAIN_VALUE.test(value)) return value;
  // Single quotes keep everything as it is, including line breaks
  if (!value.includes("'")) return `'${value}'`;
  return `"${value.replace(/[\\"$`]/g, "\\$&")}"`;
}

/** Text of a .env file. */
export function formatEnvFile(variables: { key: string; value: string }[]): string {
  return variables.map(({ key, value }) => `${key}=${quote(value)}\n`).join("");
}
