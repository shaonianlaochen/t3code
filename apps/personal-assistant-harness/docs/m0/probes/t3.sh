#!/usr/bin/env bash
set -euo pipefail
T=${1:-/workspace/t3code-personal-assistant}
deps=${2:-/workspace/t3code}
pin=57a9ffbf1087bd304b245610a8de9e2e26193ca1
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
git -C "$T" archive "$pin" packages/contracts packages/shared apps/server/src/mcp/McpInvocationContext.ts apps/server/src/mcp/toolkits/{project/tools,attachment/input}.ts | tar -xC "$d"
mkdir -p "$d/node_modules/@t3tools"
for p in contracts shared; do ln -s "$d/packages/$p" "$d/node_modules/@t3tools/$p"; done
for p in effect remark-parse remark-gfm unified; do ln -s "$(realpath "$deps/packages/shared/node_modules/$p")" "$d/node_modules/$p"; done
cp "$(dirname "$0")"/{t3,launch}.mjs "$d"
cd "$d"
echo "T3=$pin node=$(node --version) effect=$(node -p 'require("./node_modules/effect/package.json").version')"
node --disable-warning=ExperimentalWarning t3.mjs
# Only the original input schema and its imports. No services or handler.
src=apps/server/src/mcp/toolkits/project/tools.ts
{
  sed -n '1,/from "@t3tools\/contracts";/p' "$src"
  echo 'import * as Schema from "effect/Schema";'
  sed -n '/^const ThreadLaunchTool = /,/^  success:/p' "$src" | sed -n '/^  parameters:/,/^  }),$/p' | sed '1s/  parameters:/export default/;$s/,$/;/'
} > "$(dirname "$src")/launch.ts"
node launch.mjs
