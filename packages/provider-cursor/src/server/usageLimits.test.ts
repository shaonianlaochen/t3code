import * as TestClock from "effect/testing/TestClock";
import * as Fiber from "effect/Fiber";
import { withUsageRefresh } from "@t3tools/provider-core/server/usageLimits";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { cursorUsageResponseToLimits, readCursorUsageLimits } from "./usageLimits.ts";

describe("Cursor usage limits", () => {
  const checkedAt = "2026-09-16T00:00:00.000Z";

  it("uses the advertised percentages and billing-cycle reset", () => {
    const limits = cursorUsageResponseToLimits(
      {
        billingCycleEnd: "1789876386000",
        planUsage: { totalPercentUsed: 72.4, autoPercentUsed: 69.5, apiPercentUsed: 100 },
      },
      checkedAt,
    );
    expect(limits.windows).toEqual(
      expect.arrayContaining([
        {
          id: "totalPercentUsed",
          kind: "monthly",
          label: "Overall",
          usedPercent: 72.4,
          resetsAt: "2026-09-20T03:53:06.000Z",
        },
        {
          id: "autoPercentUsed",
          kind: "monthly",
          label: "Cursor Models",
          usedPercent: 69.5,
          resetsAt: "2026-09-20T03:53:06.000Z",
        },
        {
          id: "apiPercentUsed",
          kind: "monthly",
          label: "Other Models",
          usedPercent: 100,
          resetsAt: "2026-09-20T03:53:06.000Z",
        },
      ]),
    );
  });

  it("reports the billing-cycle length so pace can be computed", () => {
    const planUsage = { totalPercentUsed: 40, autoPercentUsed: 30, apiPercentUsed: 20 };
    const durations = (billingCycleStart: string | number | undefined, billingCycleEnd: string) =>
      cursorUsageResponseToLimits(
        { billingCycleStart, billingCycleEnd, planUsage },
        checkedAt,
      ).windows.map((window) => window.windowDurationMins);
    expect(durations("1794045847072", "1796637847072")).toEqual([43_200, 43_200, 43_200]);
    expect(durations(1_796_637_847_072, "1799316247072")).toEqual([44_640, 44_640, 44_640]);
  });

  it("omits the cycle length when the start is missing or invalid", () => {
    for (const billingCycleStart of [undefined, "", "0", "not-a-number", "1796637847072"]) {
      expect(
        cursorUsageResponseToLimits(
          {
            billingCycleStart,
            billingCycleEnd: "1796637847072",
            planUsage: { totalPercentUsed: 40 },
          },
          checkedAt,
        ).windows,
      ).toEqual([
        {
          id: "totalPercentUsed",
          kind: "monthly",
          label: "Overall",
          usedPercent: 40,
          resetsAt: "2026-12-07T10:04:07.072Z",
        },
      ]);
    }
  });

  it("retains unified totals for account aggregation", () => {
    const windows = cursorUsageResponseToLimits(
      { planUsage: { totalPercentUsed: 1.77, autoPercentUsed: 1.77 } },
      checkedAt,
    ).windows;
    expect(windows.map((window) => window.id)).toEqual(["autoPercentUsed", "totalPercentUsed"]);
    expect(
      cursorUsageResponseToLimits(
        { planUsage: { totalPercentUsed: 100, apiPercentUsed: 100 } },
        checkedAt,
      ).windows.map((window) => window.id),
    ).toEqual(["apiPercentUsed", "totalPercentUsed"]);
  });

  it("does not invent unused allowance for absent buckets", () => {
    expect(cursorUsageResponseToLimits({ planUsage: {} }, checkedAt).unavailable?.reason).toBe(
      "unsupported",
    );
    expect(
      cursorUsageResponseToLimits({ planUsage: { totalPercentUsed: 0 } }, checkedAt).windows,
    ).toEqual([{ id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 0 }]);
    expect(
      cursorUsageResponseToLimits({ planUsage: { totalPercentUsed: 150 } }, checkedAt).windows,
    ).toEqual([{ id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 100 }]);
  });

  it.effect("shares only matching endpoint and credential in a refresh", () =>
    Effect.gen(function* () {
      let calls = 0;
      const read = (token: string, apiEndpoint = "") =>
        readCursorUsageLimits({ apiEndpoint }, { CURSOR_AUTH_TOKEN: token });
      const limits = yield* withUsageRefresh(
        Effect.all(
          [
            read("one"),
            read("one"),
            read("two"),
            read("one", "https://other.example"),
            read("one", "https://Other.example:443/"),
          ],
          {
            concurrency: "unbounded",
          },
        ),
      ).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            calls++;
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({ planUsage: { totalPercentUsed: 10 } }),
              ),
            );
          }),
        ),
      );
      expect(limits.map((l) => l.windows[0]?.usedPercent)).toEqual([10, 10, 10, 10, 10]);
      expect(calls).toBe(3);
    }),
  );

  it.effect("requires explicit credentials and accepts an auth token", () =>
    Effect.gen(function* () {
      for (const token of [undefined, "explicit-token"]) {
        const limits = yield* readCursorUsageLimits(
          { apiEndpoint: "" },
          token ? { CURSOR_AUTH_TOKEN: token } : {},
        ).pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              expect(token).toBe("explicit-token");
              expect(request.headers.authorization).toBe("Bearer explicit-token");
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json({ planUsage: { totalPercentUsed: 10 } }),
                ),
              );
            }),
          ),
        );
        if (token) expect(limits.windows[0]?.usedPercent).toBe(10);
        else expect(limits.unavailable?.reason).toBe("unsupported");
      }
    }),
  );

  it.effect("reports failed requests without exposing credentials or response bodies", () =>
    Effect.gen(function* () {
      const limits = yield* readCursorUsageLimits(
        { apiEndpoint: "" },
        { CURSOR_AUTH_TOKEN: "private-token" },
      ).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response("private response", { status: 401 }),
              ),
            ),
          ),
        ),
      );
      expect(limits.unavailable).toEqual({
        reason: "probeFailed",
        message: "Cursor could not read usage limits.",
      });
    }),
  );

  it.effect("exchanges an API key to read its account limits", () =>
    Effect.gen(function* () {
      const requests: Array<readonly [string, string | undefined]> = [];
      const read = (blank: boolean) =>
        readCursorUsageLimits(
          { apiEndpoint: "" },
          { CURSOR_API_KEY: "api-key", ...(blank ? { CURSOR_AUTH_TOKEN: " " } : {}) },
        );
      const [limits, other, direct] = yield* withUsageRefresh(
        Effect.all(
          [
            read(false),
            read(true),
            readCursorUsageLimits(
              { apiEndpoint: "" },
              { CURSOR_AUTH_TOKEN: "api-key-access-token" },
            ),
          ],
          { concurrency: 2 },
        ),
      ).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            requests.push([request.url, request.headers.authorization]);
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json(
                  request.url.endsWith("/auth/exchange_user_api_key")
                    ? { accessToken: "api-key-access-token" }
                    : { planUsage: { totalPercentUsed: 37 } },
                ),
              ),
            );
          }),
        ),
      );
      expect(other).toEqual(limits);
      expect(direct).toEqual(limits);
      expect(requests).toEqual([
        ["https://api2.cursor.sh/auth/exchange_user_api_key", "Bearer api-key"],
        [
          "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
          "Bearer api-key-access-token",
        ],
      ]);
      expect(limits.windows[0]?.usedPercent).toBe(37);
    }),
  );

  it.effect("does not send an API key to a custom endpoint", () =>
    Effect.gen(function* () {
      for (const [apiEndpoint, environment] of [
        ["http://localhost:3000", { CURSOR_API_KEY: "api-key" }],
        ["", { CURSOR_API_ENDPOINT: "http://localhost:3000", CURSOR_API_KEY: "api-key" }],
        ["", { CURSOR_API_ENDPOINT: "https://cursor-proxy.example", CURSOR_API_KEY: "api-key" }],
        ["https://cursor-proxy.example", { CURSOR_API_KEY: "api-key" }],
      ] as const) {
        const limits = yield* readCursorUsageLimits({ apiEndpoint }, environment).pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("must not send an API key to a proxy")),
          ),
        );
        expect(limits.unavailable?.reason).toBe("unsupported");
        expect(limits.unavailable?.message).toContain("default Cursor endpoint");
      }
    }),
  );
});

it.effect("does not retry a timed-out dashboard for a late token exchange in the same round", () =>
  Effect.gen(function* () {
    let calls = 0;
    const client = HttpClient.make((request) => {
      if (request.url.endsWith("/auth/exchange_user_api_key"))
        return Effect.sleep("2 seconds").pipe(
          Effect.as(HttpClientResponse.fromWeb(request, Response.json({ accessToken: "same" }))),
        );
      calls++;
      return calls === 1
        ? Effect.never
        : Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({ planUsage: { totalPercentUsed: 9 } }),
            ),
          );
    });
    const direct = readCursorUsageLimits({ apiEndpoint: "" }, { CURSOR_AUTH_TOKEN: "same" });
    const viaKey = readCursorUsageLimits({ apiEndpoint: "" }, { CURSOR_API_KEY: "key" });
    yield* withUsageRefresh(
      Effect.gen(function* () {
        const first = yield* direct.pipe(Effect.forkChild);
        yield* TestClock.adjust("9 seconds");
        const late = yield* viaKey.pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        expect((yield* Fiber.join(first)).unavailable?.reason).toBe("probeFailed");
        const next = yield* Fiber.join(late);
        expect(calls).toBe(1);
        expect(next.unavailable?.reason).toBe("probeFailed");
      }),
    ).pipe(Effect.provideService(HttpClient.HttpClient, client));
    expect(
      (yield* withUsageRefresh(direct).pipe(Effect.provideService(HttpClient.HttpClient, client)))
        .windows[0]?.usedPercent,
    ).toBe(9);
    expect(calls).toBe(2);
  }),
);
