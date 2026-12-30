import { errorText, rawErrorText } from "@/lib/errors";

/** Error text for the user, without the prefixes that only the code needs. */
export function serverErrorText(error: unknown): string {
  return withoutCode(errorText(error));
}

const withoutCode = (text: string) => text.replace(/^(FILE_CHANGED|FILE_EXISTS|SESSION_LOST|CANCELED):\s*/, "");

export interface Refusal {
  /** What is wrong and what to do next */
  text: string;
  /** The untouched message, when `text` says it in other words */
  raw?: string;
}

/** Why something didn't work, in plain words. What Badami doesn't know stays as it came. */
export function explainRefusal(
  error: unknown,
  { username, action = "write" }: { username?: string; action?: "read" | "write" } = {},
): Refusal {
  const raw = withoutCode(rawErrorText(error));
  const msg = raw.toLowerCase();
  const who = username ? `The user ${username}` : "This user";
  if (msg.includes("permission denied") || msg.includes("access denied")) {
    return {
      text:
        action === "read"
          ? `${who} may not open this. Sign in as a user who may.`
          : `${who} may not write here. Choose another folder, or sign in as a user who may.`,
      raw,
    };
  }
  if (msg.includes("no space left") || msg.includes("disk quota")) {
    return { text: "There is no room left on the server. Delete something there, then try again.", raw };
  }
  if (msg.includes("no such file")) {
    return { text: "It isn't there any more. Refresh the folder, then try again.", raw };
  }
  const text = serverErrorText(error);
  return text === raw ? { text } : { text, raw: raw || undefined };
}

/**
 * Maps raw Rust/SSH/FTP error messages to user-friendly descriptions.
 */
export function classifyConnectionError(error: unknown): { title: string; detail: string } {
  const text = serverErrorText(error);
  const msg = text.toLowerCase();

  if (msg.includes("host key verification failed")) {
    return {
      title: "Host key not trusted",
      detail: text,
    };
  }

  // Connection refused / unreachable
  if (msg.includes("connection refused")) {
    return {
      title: "Connection refused",
      detail: "The server refused the connection. Check that the host and port are correct and the SSH/FTP service is running.",
    };
  }

  if (msg.includes("no such host") || msg.includes("name or service not known") || msg.includes("nodename nor servname")) {
    return {
      title: "Host not found",
      detail: "Could not resolve the hostname. Check the server address for typos.",
    };
  }

  if (msg.includes("timed out") || msg.includes("timeout")) {
    return {
      title: "Connection timed out",
      detail: "The connection timed out. The server may be unreachable, or a firewall may be blocking the port.",
    };
  }

  if (msg.includes("network is unreachable") || msg.includes("host unreachable") || msg.includes("no route to host")) {
    return {
      title: "Host unreachable",
      detail: "Cannot reach the server. Check your internet connection and the server address.",
    };
  }

  // Authentication errors
  if (msg.includes("auth") && (msg.includes("fail") || msg.includes("denied"))) {
    return {
      title: "Login not accepted",
      detail: "The server rejected the credentials. Check the username, password, or key.",
    };
  }

  if (msg.includes("password required")) {
    return {
      title: "Password missing",
      detail: "No password found in keychain. Edit the server and save a password.",
    };
  }

  if (msg.includes("pem") && (msg.includes("required") || msg.includes("invalid") || msg.includes("decode"))) {
    return {
      title: "Key problem",
      detail: "The key is missing or invalid. Check the key file path and format.",
    };
  }

  // Permission errors
  if (msg.includes("permission denied") || msg.includes("access denied")) {
    return {
      title: "Permission denied",
      detail: "You don't have permission to perform this action on the server.",
    };
  }

  // SSH handshake
  if (msg.includes("handshake")) {
    return {
      title: "SSH handshake failed",
      detail: "Could not negotiate with the server. The server may use an unsupported protocol version.",
    };
  }

  // SFTP subsystem
  if (msg.includes("sftp subsystem")) {
    return {
      title: "SFTP not available",
      detail: "The server does not support the SFTP subsystem. Check the server configuration.",
    };
  }

  // Disconnected
  if (msg.includes("connection to the server was lost") || msg.includes("disconnect") || msg.includes("broken pipe") || msg.includes("connection reset")) {
    return {
      title: "Disconnected",
      detail: "The connection was lost. The server may have dropped the connection.",
    };
  }

  // No such file
  if (msg.includes("no such file") || msg.includes("not found")) {
    return {
      title: "Not found",
      detail: "The requested file or directory does not exist on the server.",
    };
  }

  // Generic fallback
  return {
    title: "Something went wrong",
    detail: text,
  };
}
