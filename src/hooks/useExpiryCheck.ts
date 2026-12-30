import { useEffect } from "react";
import dayjs from "dayjs";
import { notifyOncePerDay } from "@/hooks/useReminderChecker";
import { useCredentialStore } from "@/stores/credentialStore";

const CHECK_INTERVAL_MS = 60 * 60_000;
const NOTICE_DAYS = 30;

/** Local calendar days until the date. Negative once it has passed. */
function daysUntil(date: string): number {
  return dayjs(date).startOf("day").diff(dayjs().startOf("day"), "day");
}

/** Count the dates that have passed or are within 30 days. */
export function getExpiryBadgeCount(expiryDates: string[]): number {
  return expiryDates.filter((date) => daysUntil(date) <= NOTICE_DAYS).length;
}

async function checkExpiry() {
  const { credentials, expiryDates, vaultConfig } = useCredentialStore.getState();
  const count = getExpiryBadgeCount(expiryDates);
  if (count === 0) return;

  const names = () => {
    // Notices are stored unencrypted, and a master password should hide the names
    if (vaultConfig?.has_master_password !== 0) return "Open Credentials to see which.";
    const expiring = credentials
      .flatMap((c) => (c.expires_at ? { name: c.name, days: daysUntil(c.expires_at) } : []))
      .filter((c) => c.days <= NOTICE_DAYS)
      .sort((a, b) => a.days - b.days);
    const describe = ({ name, days }: { name: string; days: number }) =>
      `${name} ${days < 0 ? "expired" : days === 0 ? "expires today" : `expires in ${days} ${days === 1 ? "day" : "days"}`}`;
    const more = expiring.length > 3 ? ` and ${expiring.length - 3} more` : "";
    return expiring.slice(0, 3).map(describe).join(", ") + more;
  };
  await notifyOncePerDay(
    "expiry",
    count === 1 ? "A credential expires soon" : `${count} credentials expire soon`,
    names,
  );
}

/** Sends one notice a day about credentials that expired or soon will. Main window only. */
export function useExpiryCheck() {
  // Known while the vault is locked too
  const known = useCredentialStore((s) => s.itemCount !== null && s.vaultStatus !== "unknown");

  useEffect(() => {
    if (!known) return;
    const check = () => {
      checkExpiry().catch((err) => console.error("Expiry check failed:", err));
    };
    check();
    const interval = setInterval(check, CHECK_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [known]);
}
