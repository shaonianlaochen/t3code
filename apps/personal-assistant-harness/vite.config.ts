import { defineConfig } from "vite-plus";
import { thirdPartyLicensesPlugin } from "../../scripts/lib/third-party-licenses.ts";
import manifest from "./package.json" with { type: "json" };

const { name, version, engines } = manifest;
export default defineConfig({
  pack: {
    entry: ["src/bin.ts", "src/demo.ts"],
    platform: "node",
    target: "node24",
    outDir: "dist",
    clean: true,
    deps: { alwaysBundle: (id) => !id.startsWith("node:"), onlyBundle: false },
    define: {
      "process.env.WS_NO_BUFFER_UTIL": "true",
      "process.env.WS_NO_UTF_8_VALIDATE": "true",
    },
    banner: { js: "#!/usr/bin/env node\n" },
    copy: [
      "README.md",
      { from: "data-licenses/*.txt", to: "dist/data-licenses" },
      { from: "src/memory/cow.txt", to: "dist/memory" },
      "../../LICENSE",
      { from: "examples/mock.toml", to: "dist/examples" },
    ],
    plugins: [
      thirdPartyLicensesPlugin({
        bundleName: "personal-assistant-harness",
        configFile: new URL("../../third-party-licenses.config.json", import.meta.url),
        packageManifests: [],
      }),
      {
        name: "assistant:standalone",
        generateBundle() {
          this.emitFile({
            type: "asset",
            fileName: "package.json",
            source:
              JSON.stringify(
                {
                  name,
                  version,
                  private: true,
                  engines,
                  type: "module",
                  bin: { "assistant-harness": "./bin.mjs" },
                },
                null,
                2,
              ) + "\n",
          });
        },
      },
    ],
  },
});
