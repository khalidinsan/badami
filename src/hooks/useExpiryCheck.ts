import { useEffect } from "react";
import dayjs from "dayjs";
import { notifyOncePerDay } from "@/hooks/useReminderChecker";
import { useCredentialStore } from "@/stores/credentialStore";

const CHECK_INTERVAL_MS = 60 * 60_000;
const NOTICE_DAYS = 30;

interface Expiring {
  name: string;
  expires_at: string | null;
}

/** Local calendar days until the date. Negative once it has passed. */
function daysUntil(date: string): number {
  return dayjs(date).startOf("day").diff(dayjs().startOf("day"), "day");
}

async function checkExpiry(credentials: Expiring[]) {
  const expiring = credentials
    .filter((c) => c.expires_at)
    .map((c) => ({ name: c.name, days: daysUntil(c.expires_at!) }))
    .filter((c) => c.days <= NOTICE_DAYS)
    .sort((a, b) => a.days - b.days);
  if (expiring.length === 0) return;

  const describe = ({ name, days }: { name: string; days: number }) =>
    `${name} (${days < 0 ? "expired" : days === 0 ? "today" : `${days}d`})`;
  const more = expiring.length > 3 ? ` and ${expiring.length - 3} more` : "";
  await notifyOncePerDay(
    "expiry",
    expiring.length === 1 ? "A credential expires soon" : "Credentials expire soon",
    () => expiring.slice(0, 3).map(describe).join(", ") + more,
  );
}

/** Sends one notice a day about credentials that expired or soon will. Main window only. */
export function useExpiryCheck() {
  const loaded = useCredentialStore((s) => s.loaded);

  useEffect(() => {
    if (!loaded) {
      void useCredentialStore.getState().loadAllCredentials();
      return;
    }
    const check = () => {
      checkExpiry(useCredentialStore.getState().credentials).catch((err) =>
        console.error("Expiry check failed:", err),
      );
    };
    check();
    const interval = setInterval(check, CHECK_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [loaded]);
}

/** Count credentials that are expired or expire within 30 days. */
export function getExpiryBadgeCount(credentials: { expires_at: string | null }[]): number {
  return credentials.filter((c) => c.expires_at && daysUntil(c.expires_at) <= NOTICE_DAYS).length;
}
