import { expect, it } from "vite-plus/test";
import { layoutHistory } from "./layout";
it("keeps every parent lane across an octopus merge and a page boundary", () => {
  const commits = [
    ["tip", "left", "right", "third"],
    ["left", "base"],
    ["right", "base"],
    ["third", "base"],
    ["base"],
  ].map(([hash, ...parents]) => ({ hash: hash!, parents, time: 0, subject: "", shortened: false }));
  const first = layoutHistory(commits.slice(0, 2));
  const full = layoutHistory(commits);
  expect(full.rows.slice(0, 2)).toEqual(first.rows);
  expect(full.rows[1]?.edges).toHaveLength(3);
  expect(first.tail).toEqual(full.rows[2]?.edges);
  expect(full.tail).toEqual([]);
  expect(full.width).toBe(3);
});
