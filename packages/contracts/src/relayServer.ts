import * as Schema from "effect/Schema";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";

import { RelayApi as ClientApi } from "./relay.ts";

export const RelayMobileTelemetrySignal = Schema.Literals(["logs", "metrics", "traces"]);
export type RelayMobileTelemetrySignal = typeof RelayMobileTelemetrySignal.Type;

// expo-observe appends `<easProjectId>/v1/<signal>` to its endpoint URL and cannot send credentials.
const RelayMobileTelemetryParams = Schema.Struct({
  projectId: Schema.String.check(Schema.isGUID()),
  signal: RelayMobileTelemetrySignal,
});
const RelayMobileTelemetryGroup = HttpApiGroup.make("mobileTelemetry")
  .add(
    HttpApiEndpoint.post("ingest", "/v1/mobile/observe/:projectId/v1/:signal", {
      params: RelayMobileTelemetryParams,
    }),
  )
  .annotate(OpenApi.Description, "Receive mobile app telemetry from expo-observe.");

// Older mobile builds still post here. Keep the receiver out of client bundles.
export const RelayApi = ClientApi.add(RelayMobileTelemetryGroup);
