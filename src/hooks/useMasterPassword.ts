import { useState } from "react";
import { useCredentialStore } from "@/stores/credentialStore";

type RekeyArgs = Parameters<ReturnType<typeof useCredentialStore.getState>["rekeyVault"]>[0];

/** Set, change, or remove the master password, with a flag while it runs. */
export function useMasterPassword() {
  const [processing, setProcessing] = useState(false);

  const rekey = async (args: RekeyArgs) => {
    setProcessing(true);
    try {
      return await useCredentialStore.getState().rekeyVault(args);
    } finally {
      setProcessing(false);
    }
  };

  return { processing, rekey };
}
