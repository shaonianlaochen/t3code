import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { InstallT3Commands } from "./InstallT3Commands";

it("offers only direct pairing without the upstream installers", async () => {
  await using screen = await render(<InstallT3Commands command="t3 pair" />);
  expect(screen.container.textContent).toContain("t3 pair");
  expect(screen.container.textContent).not.toMatch(/t3\.codes|curl|irm|npx|connect/i);
  expect(screen.container.querySelectorAll("button")).toHaveLength(1);
});
