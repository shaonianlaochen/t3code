import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import type { CursorSettings } from "../settings.ts";
import { CURSOR_USAGE_WINDOWS } from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  makeUsageProbe,
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import { DEFAULT_CURSOR_API_ENDPOINT, exchangeCursorApiKey } from "./apiKey.ts";

const CursorUsageResponse = Schema.Struct({
  billingCycleStart: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  billingCycleEnd: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  planUsage: Schema.optional(
    Schema.Struct({
      totalPercentUsed: Schema.optional(Schema.Number),
      autoPercentUsed: Schema.optional(Schema.Number),
      apiPercentUsed: Schema.optional(Schema.Number),
    }),
  ),
});

/** Cursor's dashboard percentages include bonus usage; spend / limit does not. */
export function cursorUsageResponseToLimits(
  response: typeof CursorUsageResponse.Type,
  checkedAt: string,
) {
  const reset = DateTime.make(Number(response.billingCycleEnd));
  const resetsAt =
    Number(response.billingCycleEnd) > 0 && Option.isSome(reset)
      ? DateTime.formatIso(reset.value)
      : undefined;
  const cycleStart = Number(response.billingCycleStart);
  const windowDurationMins =
    resetsAt && cycleStart > 0
      ? Math.round((Number(response.billingCycleEnd) - cycleStart) / 60_000)
      : 0;
  const windows: ServerProviderUsageWindow[] = [];
  if (response.planUsage) {
    for (const { id, label } of CURSOR_USAGE_WINDOWS) {
      const usedPercent = response.planUsage[id];
      if (usedPercent === undefined || !Number.isFinite(usedPercent)) continue;
      windows.push({
        id,
        kind: "monthly",
        label,
        usedPercent: clampPercent(usedPercent),
        ...(resetsAt ? { resetsAt } : {}),
        ...(windowDurationMins > 0 ? { windowDurationMins } : {}),
      });
    }
  }
  return windows.length > 0
    ? makeUsageLimits({ checkedAt, windows })
    : makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
}

// Effect.cached drops interrupted operations. A late join after the caller's deadline
// must see a terminal timeout instead of sending another request with the same token.
function singleAttempt<A, E, R>(request: Effect.Effect<A, E, R>) {
  let started = false;
  return Effect.suspend((): Effect.Effect<A, E | Cause.TimeoutError, R> => {
    if (started) return Effect.fail(new Cause.TimeoutError());
    started = true;
    return request;
  });
}

const shareExchange = makeUsageProbe<
  string,
  Effect.Error<ReturnType<typeof exchangeCursorApiKey>>,
  HttpClient.HttpClient
>();
const readDashboard = Effect.fnUntraced(function* (
  usageUrl: string,
  token: string,
  checkedAt: string,
) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.post(usageUrl).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeaders({
        "connect-protocol-version": "1",
        "x-cursor-client-type": "cli",
      }),
      HttpClientRequest.bodyJsonUnsafe({}),
    ),
  );
  const body = yield* HttpClientResponse.schemaBodyJson(CursorUsageResponse)(
    yield* HttpClientResponse.filterStatusOk(response),
  );
  return cursorUsageResponseToLimits(body, checkedAt);
});
type DashboardRead = ReturnType<typeof readDashboard>;
const shareDashboard = makeUsageProbe<
  Effect.Success<DashboardRead>,
  Effect.Error<DashboardRead> | Cause.TimeoutError,
  HttpClient.HttpClient
>();
export const readCursorUsageLimits = Effect.fn("readCursorUsageLimits")(function* (
  settings: Pick<CursorSettings, "apiEndpoint">,
  environment: NodeJS.ProcessEnv = process.env,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const endpoint = (
    settings.apiEndpoint?.trim() ||
    environment.CURSOR_API_ENDPOINT?.trim() ||
    DEFAULT_CURSOR_API_ENDPOINT
  ).replace(/\/$/, "");
  const authToken = environment.CURSOR_AUTH_TOKEN?.trim() || undefined;
  const apiKey = environment.CURSOR_API_KEY?.trim();
  const usageUrl = `${endpoint}/aiserver.v1.DashboardService/GetCurrentPeriodUsage`;
  return yield* Effect.gen(function* () {
    let token = authToken;
    if (!token && apiKey) {
      if (endpoint !== DEFAULT_CURSOR_API_ENDPOINT) {
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "unsupported",
          message: "Cursor usage for an API key requires the default Cursor endpoint.",
        });
      }
      token = yield* shareExchange(apiKey, singleAttempt(exchangeCursorApiKey(apiKey)));
    }
    if (!token) return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    return yield* shareDashboard(
      [URL.parse(usageUrl)?.href ?? usageUrl, token],
      singleAttempt(readDashboard(usageUrl, token, checkedAt)),
    );
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() =>
      makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Cursor could not read usage limits.",
      }),
    ),
  );
});
