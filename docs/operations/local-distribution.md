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

## Rehearse a history import

Use only a **synthetic, offline** snapshot in an isolated workspace. This tool
preserves searchable history separately from executable state. The server
does not load this archive into chat or resume sessions from it. To access an
existing environment, pair explicitly with its original server.

Supply a detached directory containing only the current V2 database
(`statev2.sqlite`, migration 120), its matching committed WAL if needed,
and an optional `attachments` directory with exactly the referenced files,
including files submitted in answers to questions.
Capture these together. Never strip sidecars from a running installation.
Use fixtures without private data. The tool rejects known credential fields
but cannot classify arbitrary message text or attachment contents. Do not
supply a home directory, settings, logs, credentials or live data.

From the repository root, choose an absent target in an existing private
directory. Keep both locations offline and under exclusive control throughout.
Review the preview counts and use its receipt for the import. Repeat the
preview if the snapshot or import rules change. Unknown event types or
versions stop the import, including legacy events outside the supported set.

```sh
node apps/server/scripts/migrate-history.ts --mode preview --source "$SNAPSHOT" --target "$NEW_HOME"
node apps/server/scripts/migrate-history.ts --mode import --source "$SNAPSHOT" --target "$NEW_HOME" --receipt "$PREVIEW_RECEIPT"
```

The new home has a fresh environment ID. Inspect `history/history.sqlite`
read-only. Task, workflow and pending request summaries live in
`history_activity` without runnable instructions. Live task queues, client
grants, provider sessions and secrets stay out. Historical paths and
instance IDs are references only. Never rename the archive to
`statev2.sqlite`. Keep the original snapshot.

The preview's `pendingTranscripts` count includes legacy threads without a
V2 creation event and threads still waiting for their transcript. To search
their completed user and assistant messages, join `history_legacy_search`
to `projection_thread_messages` by rowid. Search V2 messages separately
through `orchestration_v2_message_search`. Each index uses its own rowids.

If interrupted, retry with the same inputs. Publication renames one completed
directory. An unchanged repeat returns its existing import receipt. A hard
stop may leave an unpublished private staging directory for manual review.
Use the **import** receipt to roll back an unchanged target.

```sh
node apps/server/scripts/migrate-history.ts --mode rollback --target "$NEW_HOME" --receipt "$IMPORT_RECEIPT"
```

Rollback moves the whole new directory to `preserved` inside the reported
backup folder next to the target. If either side has new writes, stop and
reconcile separately. No command replaces an existing installation or
reverses database migrations.
