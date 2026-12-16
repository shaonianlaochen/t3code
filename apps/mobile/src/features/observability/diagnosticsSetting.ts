import * as SecureStore from "expo-secure-store";

// A missing record must revoke permission. Never migrate the old preference:
// either copy of that shared document may contain an already revoked grant.
const key = "t3code.connection-traces.consent.v1";
const grant = "granted";
type Consent = "loading" | "off" | "on" | "saving" | "enableFailed" | "disableFailed";
let state: Consent = "loading";
const listeners = new Set<() => void>();
let writes = Promise.resolve();
let revision = 0;

export const traceConsent = () => state;
export const connectionTracesEnabled = () => state === "on";
export function subscribeToTraceConsent(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(next: Consent) {
  state = next;
  for (const notify of listeners) notify();
}

async function hydrate() {
  let enabled = false;
  try {
    enabled = (await SecureStore.getItemAsync(key)) === grant;
  } catch {
    // Locked or inaccessible secure storage is not proof of consent.
  }
  if (revision === 0) publish(enabled ? "on" : "off");
}
void hydrate();

export function saveConnectionTracesPreference(enabled: boolean): Promise<void> {
  const current = ++revision;
  publish("saving");
  writes = writes.then(async () => {
    try {
      if (enabled) await SecureStore.setItemAsync(key, grant);
      else await SecureStore.deleteItemAsync(key);
      const saved = await SecureStore.getItemAsync(key);
      if (saved !== (enabled ? grant : null)) throw new Error("Consent write was not confirmed");
      if (current === revision) publish(enabled ? "on" : "off");
    } catch {
      if (enabled) {
        // The write may have succeeded even if its confirmation failed.
        await SecureStore.deleteItemAsync(key).catch(() => undefined);
      }
      if (current === revision) publish(enabled ? "enableFailed" : "disableFailed");
    }
  });
  return writes;
}
