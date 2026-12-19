import { expect, it } from "@effect/vitest";
import { WorktreeDirectories } from "./worktreeDirectories.ts";

it("preserves pending paths and enumeration hints across growth and reuse", () => {
  const stack = new WorktreeDirectories();
  try {
    const pending = [
      { directory: "C:\\树\\📁\\e\u0301", size: 1n, small: true },
      { directory: "/unknown/\ud800", size: 0n, small: false },
      { directory: "/deep/" + "目录/".repeat(4000), size: 65536n, small: true },
      { directory: "/large", size: 65537n, small: false },
    ];
    for (const { directory, size } of pending) stack.push(directory, size);
    for (const { directory, small } of pending.toReversed()) {
      expect(stack.pop()).toEqual({ directory, small });
      stack.push("next", -1n);
      expect(stack.pop()).toEqual({ directory: "next", small: false });
    }
    expect(stack.pop()).toBeUndefined();
  } finally {
    stack.dispose();
  }
});
