import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
const { app, listeners } = vi.hoisted(() => {
  const listeners = new Map<string, () => void>();
  const app = {
    currentState: "active",
    addEventListener: (name: string, fn: () => void) => {
      listeners.set(name, fn);
      return { remove: () => listeners.delete(name) };
    },
  };
  return { app, listeners };
});
vi.mock("react-native", () => ({ Platform: { OS: "android" }, AppState: app }));
import { focusedThreadAtom, visibleThreadAtom } from "./visibleThread";

it("requires both screen focus and an active, focused Android window", () => {
  const registry = AtomRegistry.make();
  const stop = registry.mount(visibleThreadAtom);
  const current = () => registry.get(visibleThreadAtom);
  expect(current()).toBeNull();
  registry.set(focusedThreadAtom, "lab");
  expect(current()).toBe("lab");
  listeners.get("blur")!();
  expect(current()).toBeNull();
  app.currentState = "background";
  listeners.get("change")!();
  listeners.get("focus")!();
  expect(current()).toBeNull();
  app.currentState = "active";
  listeners.get("change")!();
  expect(current()).toBe("lab");
  registry.set(focusedThreadAtom, null);
  expect(current()).toBeNull();
  stop();
  registry.dispose();
  expect(listeners.size).toBe(0);
});
