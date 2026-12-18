#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Offline check must run without network access.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import { brand, runtime, release, trustedUpdates } from "@t3tools/shared/distribution";
import config from "../packages/shared/src/distribution.json" with { type: "json" };
import cli from "../apps/server/package.json" with { type: "json" };
import desktop from "../apps/desktop/package.json" with { type: "json" };

const root = NodePath.resolve(import.meta.dirname, "..");
const read = (path: string) => NodeFS.readFileSync(NodePath.join(root, path), "utf8");
function requireCondition(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}
export function checkDistribution() {
  requireCondition(
    !config.connect &&
      release.channel === "local" &&
      !release.repository &&
      !release.signer &&
      !release.assetsApproved &&
      !release.automaticUpdates &&
      !trustedUpdates,
    "No public channel has been authorized",
  );
  requireCondition(
    runtime.namespace === "slwb" &&
      runtime.id === "io.github.shaonianlaochen.workbench" &&
      runtime.homeVariable === "SLWB_HOME",
    "Review existing installation identity before changing it",
  );
  requireCondition(
    cli.private &&
      Object.keys(cli.bin).join() === brand.command &&
      desktop.productName === brand.name,
    "Package identities disagree",
  );
  const gnome = (file: string) => read("apps/desktop/gnome-extension/" + file);
  const capture = gnome("captureService.js");
  requireCondition(
    [gnome("bundle.json"), gnome("metadata.json")].every(
      (json) => JSON.parse(json).uuid === "snap-shot@" + runtime.id,
    ) &&
      ["", ".dev"].every((suffix) => capture.includes(`"${runtime.id}${suffix}.SnapShot"`)) &&
      !capture.includes("com.t3tools.T3Code"),
    "The GNOME extension must only accept this installation's desktop IDs",
  );
  requireCondition(
    !read("apps/server/scripts/cli.ts").includes('"publish"'),
    "Unexpected npm publication command",
  );
  const docker = read("distribution/Dockerfile");
  const compose = read("distribution/compose.yaml");
  requireCondition(
    docker.includes(`/${brand.command}"]`) &&
      docker.includes(runtime.id) &&
      docker.includes(`"${runtime.port}"`) &&
      docker.includes("USER t3") &&
      docker.includes("COPY node_modules ./node_modules") &&
      /^FROM [^\s]+@sha256:[0-9a-f]{64}$/m.test(docker),
    "Docker identity or pin missing",
  );
  requireCondition(
    compose.includes(`127.0.0.1:${runtime.port}:${runtime.port}`) &&
      compose.includes("pull_policy: never") &&
      !compose.includes(":/home/t3"),
    "Unsafe volume or network defaults",
  );
  for (const file of ["scripts/install.sh", "scripts/install.ps1", "scripts/npm-launcher/t3.mjs"]) {
    const script = read(file);
    requireCondition(
      script.includes("installation is disabled") &&
        !/https?:|curl |wget |fetch\(|Invoke-WebRequest/i.test(script),
      file,
    );
  }
  for (const file of [
    "apps/server/src/cloud/pinnedRuntime.ts",
    "apps/server/src/cloud/npmRelease.ts",
    "apps/server/src/cloud/selfUpdate.ts",
    "apps/desktop/src/updates/DesktopUpdates.ts",
  ])
    requireCondition(read(file).includes("!trustedUpdates"), file);
  requireCondition(
    read(".github/workflows/release.yml").includes("if: github.repository == 'pingdotgg/t3code'"),
    "Upstream release workflow must remain scoped",
  );
}

export function checkWebArtifact(directory: string) {
  const file = (name: string) => NodePath.join(directory, name);
  for (const name of ["LICENSE", "TRADEMARK.md"])
    requireCondition(
      NodeFS.readFileSync(file(name), "utf8") === read(name),
      "Missing upstream notice " + name,
    );
  const html = NodeFS.readFileSync(file("index.html"), "utf8");
  const manifest = JSON.parse(NodeFS.readFileSync(file("manifest.webmanifest"), "utf8"));
  requireCondition(
    html.includes(`<title>${brand.name}`) && !/T3 Code|__PRODUCT_NAME__|__NAMESPACE__/.test(html),
    "Incorrect Web branding",
  );
  requireCondition(
    manifest.id === "/" + runtime.namespace &&
      manifest.name === brand.name &&
      manifest.icons.length === 0,
    "Incorrect PWA identity",
  );
  for (const item of [
    ".well-known/assetlinks.json",
    ".well-known/apple-app-site-association.json",
    "favicon.ico",
    "apple-touch-icon.png",
  ])
    requireCondition(!NodeFS.existsSync(file(item)), "Unexpected upstream asset " + item);
}

export function inspectArtifact(file: string, expectedDigest: string) {
  const info = NodeFS.lstatSync(file);
  requireCondition(
    info.isFile() && info.size > 0 && /^[0-9a-f]{64}$/.test(expectedDigest),
    "Expected an independent SHA-256 and a regular local file",
  );
  const sha256 = NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex");
  requireCondition(sha256 === expectedDigest, "Digest mismatch");
  return {
    id: runtime.id,
    channel: release.channel,
    name: NodePath.basename(file),
    size: info.size,
    sha256,
  };
}

if (import.meta.main) {
  checkDistribution();
  const [mode, file, digest, ...extra] = process.argv.slice(2);
  if (mode === "web" && file && !digest) checkWebArtifact(file);
  else if (mode === "inspect" && file && digest && !extra.length)
    console.log(JSON.stringify(inspectArtifact(file, digest)));
  else if (mode !== undefined)
    throw new Error("Expected web <directory> or inspect <file> <independent SHA-256>");
}
