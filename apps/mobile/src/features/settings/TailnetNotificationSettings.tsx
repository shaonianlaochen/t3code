import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { environmentCatalog } from "../../connection/catalog";
import {
  alertErrorAtom,
  alertSettingsAtom,
  liveRouteAtom,
  localNotifications,
  setAlerts,
} from "../agent-awareness/tailnetDelivery";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

function EnvironmentAlerts({ id, label }: { id: EnvironmentId; label: string }) {
  const gt = useGT();
  const route = useAtomValue(liveRouteAtom(id))?.route;
  const selected = useAtomValue(alertSettingsAtom).get(id);
  return (
    <SettingsSwitchRow
      icon="bell.badge"
      label={label}
      subtitle={
        selected && selected !== route?.id
          ? gt("Paused until the selected endpoint reconnects")
          : !route
            ? gt("Connect through Tailscale to enable alerts")
            : route.kind === "vpn"
              ? gt("Shared VPN address. Enable only if {host} is your Tailscale endpoint.", {
                  host: route.address,
                })
              : gt("Connected through {host}", { host: route.address })
      }
      value={selected !== undefined}
      disabled={!route && selected === undefined}
      onValueChange={(value) => void setAlerts(id, value)}
    />
  );
}

export function TailnetNotificationSettings() {
  const gt = useGT();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const error = useAtomValue(alertErrorAtom);
  return (
    <SettingsScreen title={gt("Notifications")}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-5 pt-4"
      >
        <SettingsSection
          title={gt("Tailscale alerts")}
          footer={gt(
            "Alerts use this device’s active connection. If Android suspends the app, unread alerts can arrive after reconnection.",
          )}
        >
          {[...catalog.entries].map(([id, entry]) => (
            <EnvironmentAlerts key={id} id={id} label={entry.target.label} />
          ))}
          {catalog.isReady && catalog.entries.size === 0 ? (
            <Text className="p-4 text-foreground-muted">
              {gt("Pair an environment to enable alerts.")}
            </Text>
          ) : null}
        </SettingsSection>
        {error ? (
          <Text className="text-foreground-muted">
            {gt("Alerts are off. Check notification permission and storage, then try again.")}
          </Text>
        ) : null}
        <SettingsSection>
          <SettingsRow
            label={gt("Android notification channels")}
            icon="bell.badge"
            onPress={() => localNotifications?.openChannels()}
          />
        </SettingsSection>
      </ScreenScrollView>
    </SettingsScreen>
  );
}
