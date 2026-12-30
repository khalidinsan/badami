import { isWithin, normalizePath } from "@/lib/remoteFiles";

/** A server doesn't start or doesn't let anyone in without these. */
const SYSTEM = new Set(
  [
    ["/", "/bin", "/boot", "/dev", "/etc", "/home", "/lib", "/lib32", "/lib64", "/libx32"],
    ["/proc", "/root", "/run", "/sbin", "/sys", "/usr", "/var"],
    ["/usr/bin", "/usr/lib", "/usr/lib64", "/usr/local", "/usr/sbin", "/usr/share", "/var/lib"],
  ].flat(),
);

/**
 * Why this path must not be deleted, moved, or changed as a whole. Null when it
 * may be. `home` is the home folder of the user, when it is known.
 */
export function whyProtected(path: string, home: string | null): string | null {
  const normal = normalizePath(path);
  if (SYSTEM.has(normal)) return `${normal} belongs to the system. The server needs it to work.`;
  if (home && home !== "/" && isWithin(home, normal)) {
    return normal === home
      ? `${normal} is your home folder on this server.`
      : `Your home folder is in ${normal}.`;
  }
  return null;
}

/** A folder right under "/", such as /srv, often holds everything of an app. */
export const isTopLevel = (path: string) => normalizePath(path).lastIndexOf("/") === 0;

const LARGE_BYTES = 1024 ** 3;
const LARGE_COUNT = 10_000;

export const isVeryLarge = ({ size, files }: { size: number; files: number }) =>
  size >= LARGE_BYTES || files >= LARGE_COUNT;
