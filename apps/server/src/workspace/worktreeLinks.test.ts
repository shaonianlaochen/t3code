import { expect, it } from "@effect/vitest";
import { WorktreeLinks } from "./worktreeLinks.ts";

it("distinguishes colliding slots, full-width identities and changed link metadata", () => {
  const links = new WorktreeLinks();
  // 316 and 967 start in slot 75159. The next pair is indistinguishable as doubles.
  const ids = [316n, 967n, 1n << 53n, (1n << 53n) + 1n, (1n << 64n) - 1n];
  for (const id of ids) expect(links.record(id, 2n, 512)).toBe("first");
  expect(links.shared).toBe(2560);
  expect(links.record(967n, 3n, 512)).toBe("changed");
  expect(links.record(967n, 2n, 0)).toBe("changed");
  for (const id of ids.toReversed()) expect(links.record(id, 2n, 512)).toBe("alias");
  expect(links.shared).toBe(0);
  expect(links.record(967n, 2n, 512)).toBe("changed");
  for (const id of [0n, -1n, 1n << 64n]) {
    expect(links.record(id, 2n, 512)).toBe("changed");
    expect(links.record(10n, id, 512)).toBe("changed");
  }
  expect(links.record(10n, (1n << 53n) + 1n, 512)).toBe("first");
  expect(links.record(10n, 1n << 53n, 512)).toBe("changed");
});

it("still recognizes existing aliases and single links at the exact index limit", () => {
  const links = new WorktreeLinks();
  for (let i = 1; i <= 200_000; i++) links.record(BigInt(i), 2n, 512);
  expect(links.shared).toBe(200_000 * 512);
  expect(links.record(200_001n, 2n, 512)).toBe("limit");
  expect(links.record(200_002n, 1n, 512)).toBe("first");
  expect(links.record(200_000n, 2n, 512)).toBe("alias");
  expect(links.record(1n, 2n, 512)).toBe("alias");
  expect(links.shared).toBe(199_998 * 512);
});
