import type { CredentialType } from "@/types/credential";

export interface FieldSchema {
  key: string;
  label: string;
  sensitive: boolean;
  /** placeholder text */
  placeholder?: string;
  /** "text" | "select" | "textarea" */
  inputType?: string;
  /** options for select fields */
  options?: { value: string; label: string }[];
  /** auto-fill into credential.username / url / service_name */
  mapTo?: "username" | "url" | "service_name";
}

const PLATFORM_OPTIONS = [
  { value: "iOS", label: "iOS" },
  { value: "Android", label: "Android" },
  { value: "Desktop", label: "Desktop" },
  { value: "Web", label: "Web" },
];

const DB_TYPE_OPTIONS = [
  { value: "MySQL", label: "MySQL" },
  { value: "PostgreSQL", label: "PostgreSQL" },
  { value: "MongoDB", label: "MongoDB" },
  { value: "Redis", label: "Redis" },
  { value: "Other", label: "Other" },
];

export const CREDENTIAL_FIELD_SCHEMAS: Record<CredentialType, FieldSchema[]> = {
  web_login: [
    { key: "url", label: "Website", sensitive: false, placeholder: "https://dash.cloudflare.com", mapTo: "url" },
    { key: "username", label: "Username or email", sensitive: false, placeholder: "admin@company.com", mapTo: "username" },
    { key: "password", label: "Password", sensitive: true },
  ],
  app_account: [
    { key: "app_name", label: "App name", sensitive: false, placeholder: "My App", mapTo: "service_name" },
    { key: "platform", label: "Platform", sensitive: false, inputType: "select", options: PLATFORM_OPTIONS },
    { key: "username", label: "Username or email", sensitive: false, placeholder: "testuser@example.com", mapTo: "username" },
    { key: "password", label: "Password", sensitive: true },
  ],
  api_key: [
    { key: "service_name", label: "Service name", sensitive: false, placeholder: "Stripe", mapTo: "service_name" },
    { key: "key_name", label: "Key name", sensitive: false, placeholder: "Secret Key" },
    { key: "value", label: "Value", sensitive: true },
  ],
  database: [
    { key: "db_type", label: "Type", sensitive: false, inputType: "select", options: DB_TYPE_OPTIONS },
    { key: "host", label: "Host", sensitive: false, placeholder: "db.example.com" },
    { key: "port", label: "Port", sensitive: false, placeholder: "3306" },
    { key: "database_name", label: "Database name", sensitive: false, placeholder: "mydb" },
    { key: "username", label: "Username", sensitive: false, placeholder: "root", mapTo: "username" },
    { key: "password", label: "Password", sensitive: true },
    { key: "connection_string", label: "Connection string", sensitive: true, placeholder: "mysql://user:pass@host:port/db" },
  ],
  email: [
    { key: "email_address", label: "Email address", sensitive: false, placeholder: "mail@company.com", mapTo: "username" },
    { key: "password", label: "Password", sensitive: true },
    { key: "smtp_host", label: "SMTP host", sensitive: false, placeholder: "smtp.gmail.com" },
    { key: "smtp_port", label: "SMTP port", sensitive: false, placeholder: "587" },
    { key: "imap_host", label: "IMAP host", sensitive: false, placeholder: "imap.gmail.com" },
  ],
  license: [
    { key: "product_name", label: "Product name", sensitive: false, placeholder: "JetBrains IntelliJ IDEA", mapTo: "service_name" },
    { key: "license_key", label: "License key", sensitive: true },
    { key: "registered_to", label: "Registered to", sensitive: false, placeholder: "John Doe" },
    { key: "max_seats", label: "Seats", sensitive: false, placeholder: "1" },
    { key: "purchase_url", label: "Where you bought it", sensitive: false, placeholder: "https://...", mapTo: "url" },
  ],
  secure_note: [
    { key: "content", label: "Content", sensitive: true, inputType: "textarea" },
  ],
  env_vars: [],
  server_access: [
    { key: "host", label: "Host", sensitive: false, placeholder: "192.168.1.100" },
    { key: "port", label: "Port", sensitive: false, placeholder: "22" },
    { key: "username", label: "Username", sensitive: false, placeholder: "root", mapTo: "username" },
    { key: "password", label: "Password or key", sensitive: true },
  ],
};

/** The name of a stored field. The ones of the type have today's name, whatever was stored with them. */
export const fieldLabel = (type: CredentialType, key: string, stored: string) =>
  CREDENTIAL_FIELD_SCHEMAS[type].find((f) => f.key === key)?.label ?? stored;

/** A key for a field that the user added, from its label. */
export function customFieldKey(label: string, taken: string[]): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "field";
  let key = base;
  for (let n = 2; taken.includes(key); n++) key = `${base}_${n}`;
  return key;
}

/** The field values that are also kept on the credential itself, for lists and search. */
export function mappedColumns(
  type: CredentialType,
  values: Record<string, string>,
  /** Kept for types without a field for it. An import can give them one. */
  storedUrl: string | null = null,
) {
  const mapped = (target: FieldSchema["mapTo"]) => {
    const field = CREDENTIAL_FIELD_SCHEMAS[type].find((f) => f.mapTo === target);
    return (field && values[field.key]) || null;
  };
  return {
    username: mapped("username"),
    url: CREDENTIAL_FIELD_SCHEMAS[type].some((f) => f.mapTo === "url") ? mapped("url") : storedUrl,
    service_name: mapped("service_name"),
  };
}
