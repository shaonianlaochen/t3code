// Start off until the saved connection-traces preference loads.
let sending = false;
let revision = 0;

export const connectionTracesEnabled = () => sending;
export function setConnectionTracesEnabled(enabled: boolean): void {
  revision++;
  sending = enabled;
}

// Shared across mounts. An opt-out takes effect even when persistence fails.
export async function saveConnectionTracesPreference(
  enabled: boolean,
  save: () => Promise<{ readonly _tag: "Success" | "Failure" }>,
): Promise<boolean> {
  const current = ++revision;
  sending = false;
  try {
    const result = await save();
    if (result._tag !== "Success") return false;
    if (current === revision) sending = enabled;
    return true;
  } catch {
    return false;
  }
}

// Imported lazily so the persistence graph never runs ahead of the imports `index.ts` orders first.
void import("../../persistence/imperative")
  .then(({ loadPreferences }) => loadPreferences())
  .then((preferences) => {
    if (revision === 0) sending = preferences.connectionTracesEnabled === true;
  })
  .catch((error: unknown) => {
    console.warn("[tracing] could not read the connection traces setting", error);
  });
