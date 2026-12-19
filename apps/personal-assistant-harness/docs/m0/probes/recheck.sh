#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"/..
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
for f in recovery memory policy; do
  python3 -B "probes/$f.py" > "$d/$f.txt"
  diff -u <(grep -v '^warm n=' "evidence/$f.txt") <(grep -v '^warm n=' "$d/$f.txt")
  echo "PASS $f"
done
bash probes/t3.sh "${2:-/workspace/t3code-personal-assistant}" "${3:-/workspace/t3code}" > "$d/t3.txt"
diff -u evidence/t3.txt "$d/t3.txt"
echo 'PASS pinned T3'
python3 -ISB probes/waku.py "$1" > "$d/waku.txt"
diff -u evidence/waku.txt "$d/waku.txt"
echo 'PASS pinned Waku'
