import { useGT } from "gt-react-native";
import { useSyncExternalStore } from "react";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import {
  saveConnectionTracesPreference,
  subscribeToTraceConsent,
  traceConsent,
} from "./diagnosticsSetting";
import { resolveTracingConfig } from "./tracing";

export const connectionTracesAvailable = resolveTracingConfig() !== null;

export function ConnectionTracesSwitch() {
  const consent = useSyncExternalStore(subscribeToTraceConsent, traceConsent, traceConsent);
  const gt = useGT();

  return (
    <>
      <SettingsSwitchRow
        icon="point.3.connected.trianglepath.dotted"
        label={gt("Send connection traces")}
        disabled={consent === "loading" || consent === "saving"}
        value={consent === "on"}
        onValueChange={(value) => void saveConnectionTracesPreference(value)}
      />
      {consent === "enableFailed" || consent === "disableFailed" ? (
        <Text className="px-2 text-sm text-foreground-muted">
          {gt("Could not save this setting. Traces are off for this session. Try again.")}
        </Text>
      ) : null}
      {consent === "disableFailed" ? (
        <Button
          tone="text"
          label={gt("Try again")}
          onPress={() => void saveConnectionTracesPreference(false)}
        />
      ) : null}
    </>
  );
}
