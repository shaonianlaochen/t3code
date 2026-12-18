# Local distribution

Lio (小璃) is an unofficial fork of T3 Code. The source license and upstream
trademarks remain governed by [LICENSE](../../LICENSE) and
[TRADEMARK.md](../../TRADEMARK.md). Keep these notices and dependency licenses
with local artifacts.

Use [the distribution definition](../../packages/shared/src/distribution.json)
for the product name, CLI spelling and module labels. Keep the runtime ID,
scheme and profile namespace stable when changing display strings. The public
npm package named `lio` is unrelated. Never use `npx lio` to run this project.
Use an absolute path to the locally built executable whenever another command
could shadow it.

## Profile and coexistence

The normal server uses port 43773 and stores state under `~/.slwb/userdata`.
Use a fresh directory with `--base-dir` or `SLWB_HOME` for a separate install.
Never copy the ownership marker into an existing profile. Keep upstream
installations separate, including their databases, browser origins, credentials,
SSH tools and WSL homes. Pair explicitly with an existing server if needed.
Use a separate Web hostname because cookies are shared across ports.

## Local checks

With the workspace dependencies installed, run these checks from the repository root.

```sh
node scripts/check-distribution.ts
node scripts/check-distribution.ts web apps/web/dist
node scripts/check-distribution.ts inspect "$ARCHIVE" "$INDEPENDENT_SHA256"
```

The last command checks a regular file against an independently obtained hash.
It cannot establish the publisher's identity. Record the commit, runtime ID,
version, target OS and architecture, digest and test results together. Keep the
previous verified artifact and its own profile available for rollback.

The local channel has no authorized online installer, updater, service manager
or public signing identity. The [Docker recipe](../../distribution/Dockerfile)
uses the extracted Linux x64 archive as its build context. It starts the bundled
server directly. The third-party Setup supervisor is excluded pending source,
license and update-control verification. Do not publish that image or mount
existing volumes. Windows signing and coexistence checks, Android signed-package
inspection, legacy upgrade and queued work, real-device network and background
notification tests remain release requirements.
