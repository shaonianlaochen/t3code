#!/usr/bin/env bash
set -euo pipefail

# Verify dual-quota web unit tests, lint, antigravity-quota Python tests,
# and build web + server, then push the current branch (no force push) to origin.
#
# Usage:
#   ./scripts/verify-and-push-fork.sh [branch-name]
#   PUSH=0 ./scripts/verify-and-push-fork.sh   # run checks only

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

TARGET_BRANCH="${1:-$(git rev-parse --abbrev-ref HEAD)}"
if [[ "$TARGET_BRANCH" == "HEAD" || "$TARGET_BRANCH" == "main" ]]; then
  echo "Refusing to push detached HEAD or main directly. Pass an explicit development branch." >&2
  exit 1
fi

echo "==> [1/4] Lint modified dual-quota web files"
corepack pnpm exec vp lint \
  apps/web/src/components/chat/ThreadDetailsUsage.logic.ts \
  apps/web/src/components/chat/ThreadDetailsUsage.tsx \
  apps/web/src/components/chat/ThreadDetailsUsage.logic.test.ts

echo "==> [2/4] Run ThreadDetailsUsage unit tests"
corepack pnpm --filter @t3tools/web exec vp test run src/components/chat/ThreadDetailsUsage.logic.test.ts

echo "==> [3/4] Run antigravity-quota Python unit tests"
(
  cd tools/antigravity-quota
  python3 -m unittest discover -s tests -v
)

echo "==> [4/4] Build @t3tools/web and t3 server (concurrency-limited)"
corepack pnpm exec vp run --concurrency-limit 2 --filter @t3tools/web --filter t3 build

if [[ "${PUSH:-1}" == "0" ]]; then
  echo "Checks passed (PUSH=0, skipping git push)."
  exit 0
fi

echo "==> Pushing ${TARGET_BRANCH} to origin (non-force)"
git push -u origin "HEAD:refs/heads/${TARGET_BRANCH}"
