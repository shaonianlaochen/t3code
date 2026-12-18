import { expect, it, vi } from "vite-plus/test";
import { findEnvironmentUpdate, supportsEnvironmentUpdate } from "./environment-maintenance";

it("ignores old update capabilities without checking the official feed", async () => {
  using fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
  expect(supportsEnvironmentUpdate({ serverSelfUpdate: "boot-service" })).toBe(false);
  expect(await findEnvironmentUpdate("1.0.0", new AbortController().signal)).toBeNull();
  expect(fetchSpy).not.toHaveBeenCalled();
});
