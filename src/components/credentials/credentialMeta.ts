import {
  AtSign,
  BadgeCheck,
  Braces,
  Database,
  Globe,
  KeyRound,
  Smartphone,
  SquarePen,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { CredentialType, UrlMatch } from "@/types/credential";

interface TypeMeta {
  icon: LucideIcon;
  /** On a badge */
  label: string;
  /** On a filter chip */
  plural: string;
  /** In the form and the details */
  name: string;
  badge: "default" | "secondary" | "almond";
}

export const TYPE_META: Record<CredentialType, TypeMeta> = {
  web_login: { icon: Globe, label: "Login", plural: "Logins", name: "Web login", badge: "secondary" },
  app_account: { icon: Smartphone, label: "App", plural: "Apps", name: "App account", badge: "secondary" },
  api_key: { icon: Zap, label: "API key", plural: "API keys", name: "API key or token", badge: "almond" },
  database: { icon: Database, label: "Database", plural: "Databases", name: "Database", badge: "secondary" },
  email: { icon: AtSign, label: "Email", plural: "Email", name: "Email account", badge: "secondary" },
  license: { icon: BadgeCheck, label: "License", plural: "Licenses", name: "License key", badge: "secondary" },
  secure_note: { icon: SquarePen, label: "Note", plural: "Notes", name: "Secure note", badge: "secondary" },
  env_vars: { icon: Braces, label: "Env", plural: "Env variables", name: "Environment variables", badge: "default" },
  server_access: { icon: KeyRound, label: "Server", plural: "Servers", name: "Server access", badge: "default" },
};

/** When a saved address fills, for choosing and for reading */
export const MATCH_META: Record<UrlMatch, { name: string; text: string }> = {
  domain: { name: "Whole site", text: "Fills on this site and its subdomains" },
  host: { name: "This host only", text: "Fills only on exactly this host and port" },
  exact: { name: "This page only", text: "Fills only on exactly this page" },
  never: { name: "Never", text: "Never fills, only kept here" },
};

export const TYPE_ENTRIES = Object.entries(TYPE_META) as [CredentialType, TypeMeta][];
