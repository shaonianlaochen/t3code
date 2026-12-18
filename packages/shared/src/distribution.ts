import definition from "./distribution.json" with { type: "json" };

// Display strings can change without changing any OS registration or storage key.
export const { brand, runtime, release } = definition;
export const cliShimMarker = `Managed CLI shim for ${runtime.id}.`;
export const isCliShim = (body: string) => {
  const header = body.split(/\r?\n/, 2);
  return (
    (header[0] === "#!/bin/sh" && header[1] === "# " + cliShimMarker) ||
    (header[0] === "@echo off" && header[1] === "rem " + cliShimMarker)
  );
};
export const homeDirectoryName = `.${runtime.namespace}`;
export const desktopScheme = (development: boolean) =>
  development ? `${runtime.namespace}-dev` : runtime.namespace;
export const appSchemes = [
  desktopScheme(false),
  desktopScheme(true),
  `${runtime.namespace}-preview`,
];
export const attribution = "Unofficial fork of T3 Code. Not affiliated with T3 Tools, Inc.";

// No online installer or service manager is trusted in the local channel.
// Re-enabling Connect alone never enables release operations.
export const trustedUpdates =
  release.channel !== "local" &&
  release.automaticUpdates &&
  Boolean(release.repository && release.signer && release.assetsApproved);
