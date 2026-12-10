# Private manual-install candidate

Linux desktop only, with Obsidian 1.13.4 or later and Memoro on the same computer.
The owner selected private/manual distribution (T150). Community directory publication
is deferred (T152). Start with a disposable vault and library for the remaining acceptance
checks. Do not replace an existing Memoro library or plugin device state just to test.

## Get and verify the files

Ask the private project maintainer for the matching Memoro artifact and the 0.2.0
manual-install candidate:

- Archive: `memoro-sync-0.2.0-candidate.zip`, plus the matching separate
  `SHA256SUMS` and `candidate.json` delivered by the private maintainer.
- The candidate metadata names the exact packaging commit (`pluginCommit`) and
  implementation (`pluginImplementationCommit`). This distinction matters when two
  private candidates share version 0.2.0.
- Paired Memoro source and version: read `memoroCommit` and `memoroVersion` in the
  verified `candidate.json` and check that they agree with
  [RELEASE_PAIR.json](RELEASE_PAIR.json).
  Use the matching Memoro artifact approved by the maintainer. Displayed app versions
  alone cannot identify a particular private candidate.
- [PROTOCOL_PIN.json](PROTOCOL_PIN.json) records the separate, immutable v1
  contract and fixtures.

The peer metadata and protocol v1 pin identify the reviewed source contract. They do
not establish that every Memoro 0.1.0 package or the complete M23–M24 workflow is qualified.
Use only the exact approved Memoro build supplied for your rehearsal. The separate private
E2E management window (Connections, Revoke and Followed notes lists) is not exposed by
ordinary exact32 Desktop startup; the normal integration, pairing, plugin-side Follow/Stop
and Disconnect controls are the routes described here. The ordinary Sources workspace
exposes global Source version inspection, comparison and explicit decisions.
Contextual source acquisition/editor evidence and progressive review remain
development-gated. Full learner and paired recovery acceptance remains separate.
Ordinary HTTP pairing requires no development environment switch.

Earlier actual private native Stop qualification applies to its exact previous artifact.
The queue keyboard-focus correction in this candidate has focused source/DOM evidence;
actual installed-host keyboard and manual acceptance remain pending.

Verify the ZIP before extracting it. Obtain the matching checksum manifest from the
private maintainer alongside this particular archive. In the download directory:

```sh
grep -E '^[0-9a-f]{64}  memoro-sync-0\.2\.0-candidate\.zip$' SHA256SUMS | sha256sum -c -
grep -E '^[0-9a-f]{64}  candidate\.json$' SHA256SUMS | sha256sum -c -
```

Both checks must report OK; stop if a checksum is missing or differs. Read the verified
`candidate.json` and compare its source/peer metadata with the maintainer's approved
candidate. If all loose assets are supplied, `sha256sum -c SHA256SUMS` verifies the full
set. Do not reuse the checksum manifest from a different candidate with the same version.
The ZIP's own hash is kept outside the archive so that this guide can be embedded without
a circular checksum.

## Install and pair

1. For a fresh installation, extract the archive's top-level `memoro-sync` directory
   into the vault's `<vault>/<config-folder>/plugins/` directory. The usual config
   folder is `.obsidian`. The resulting path is
   `<vault>/<config-folder>/plugins/memoro-sync/main.js`, with manifest.json alongside.
   For an existing installation, follow the
   [manual update procedure](#manually-update-or-reinstall-a-private-candidate).
2. Reload Obsidian and enable Memoro in Community plugins. For the private exact32
   qualification build, use the maintainer's matching approved isolated launcher with
   its disposable library and Electron profile. The bare AppImage refuses ordinary
   startup without those owned qualification paths. Do not point this candidate at an
   existing library. The ZIP contains the plugin, not a Memoro OS installer.
3. In Memoro, open the application menu (gear at the bottom of the sidebar),
   choose **Obsidian** under Workspace and select **Enable local integration**. For whole-note
   following, select **Allow following individually approved whole notes** before
   **Create pairing code**. Otherwise pair for capture and status only.
4. In Obsidian, run **Memoro: Connect to Memoro**, copy the local endpoint and enter the
   one-use pairing code. For following, also select **Allow following individually approved
   notes**, then **Connect**. Resolve unresolved queue work before changing scopes or
   authorizing a replacement connection. Treat the code as private.
5. Select text and run **Memoro: Send selection to Memoro** for a bounded passage, or
   **Memoro: Save selection as source only**. For following, run **Memoro: Follow or stop
   following current note**, select **Preview saved note**, and approve the exact snapshot
   and destination. Following sends the entire saved Markdown and future saves, including
   frontmatter. Attachments, images, math and transclusions are not expanded into faithful
   rich content.
6. Run **Memoro: Open delivery queue** to check the receipt. Use the recovery actions below
   after a lost reply before creating a replacement capture.

## Manually update or reinstall a private candidate

1. Verify the new archive and candidate.json against the matching SHA256SUMS and
   approved pair as above. Two private candidates may both display 0.2.0. Record
   the verified `pluginCommit` and ZIP checksum. Extract the verified archive into
   a private staging directory containing one `memoro-sync` directory with
   main.js and manifest.json at its root.
2. In the existing vault, open **Memoro: Open delivery queue**. Keep confirmed
   receipts and unresolved operations for recovery. If needed, export the queue
   privately. Disable Memoro in Community plugins and allow the disabled choice
   to persist. Quit Obsidian completely and close all other instances using the
   device state before making a backup or replacing files.
3. With all instances closed, make a private copy of the complete device state at
   `$XDG_STATE_HOME/memoro-obsidian` or `~/.local/state/memoro-obsidian`, and the
   previously installed plugin directory. Preserve private permissions and keep
   the prior verified ZIP. These copies may contain approved note text.
4. Replace the known old plugin files with the exact files from staging, including
   metadata, documentation, `LICENSE`, `NOTICE` and the `THIRD_PARTY_LICENSES`
   directory. If unexpected files exist, preserve them and inspect the directory
   before proceeding.
   Keep the same plugin directory and vault identity. Only change plugin files.
   The resulting layout is `<vault>/<config-folder>/plugins/memoro-sync/main.js`
   with manifest.json alongside.
5. Reopen Obsidian and explicitly enable Memoro in Community plugins. Before
   pairing, open the delivery queue. An existing **Saved in Memoro** receipt can
   be read offline. A sent operation without a receipt remains uncertain.
   **Return to source** lets you explicitly confirm the same linked note after
   restart. Review the retained tracking before intentionally sending or
   discarding any operation. An upgrade alone requires no new capture or retry.
6. Quit and reopen once more to verify the enabled choice and retained tracking.
   Pair with the approved workspace when ready. If the original connection is
   unavailable, resolve old tracking as described in Recovery and support. A
   changed connection never silently retargets the old command.

For recovery from a failed update, prefer reinstalling the last compatible
verified plugin files and using their matching approved Memoro build, while preserving
current device state. Restoring a
pre-upgrade device-state copy is a deliberate rollback to the earlier state.
Export and reconcile newer queued work and sent commands first. Restore a
matching complete state copy only with all instances closed. Keep the newer copy
until work is reconciled. Never mix newer queue or consent files with older note
identities or edit state version fields to force a downgrade. A local restore
does not undo an operation in Memoro.

## Storage, privacy and removal

Network requests are only to the explicit 127.0.0.1 Memoro endpoint; there is no cloud
sync, telemetry or rating endpoint. Approved snapshot text, its note identity, title and path
hint, and the metadata needed for status/permission requests are sent to Memoro. Bulk selection
is a fixed preview, not permission for future folder contents. No Memoro database is
opened by the plugin. Main's SQLite database and owned snapshots remain authoritative.

Tokens live in process memory. Durable approved text/queue/identity metadata live outside
the vault in `$XDG_STATE_HOME/memoro-obsidian` or `~/.local/state/memoro-obsidian` (private
file permissions, not encryption). Memoro backups include saved source text/origins/receipts,
not live tokens. Queue exports contain approved text and must be handled as private data.
Optional stable identity adds a `memoro_id` property through Obsidian's public API; the default
registry mode writes no note properties and requires identity confirmation after restart.

### Stop, disconnect, disable or remove

- To stop new observations of a particular note, open **Memoro: Follow or stop following
  current note** and select **Stop following**. A confirmed stop retains already saved
  material, learning history and earlier receipts; pending local tracking may still need
  reconciliation. Stop is not removal of a Source or learning target.
- To remove connection access, run **Memoro: Disconnect and revoke Memoro access** and
  confirm **Disconnect and revoke**. The plugin asks Memoro to revoke the connection when
  its session token is available. If no token is available or revocation cannot be confirmed,
  disconnect is local only. Use **Disable integration** in Memoro to close the listener and
  invalidate all session credentials; this is not a per-vault revoke and retains durable
  connection and follow records. It also interrupts other clients.
- Disabling Memoro in Obsidian's Community plugins or uninstalling the plugin stops its local
  controller, observer and queue worker. This is not a confirmed server revoke and neither
  action deletes saved learning material, local queue/identity state or any optional
  `memoro_id` properties. Resolve/clear confirmed work or export pending tracking privately
  before uninstalling. Remove only the installed plugin files in the correct vault's
  memoro-sync directory after disabling. Keep the device state for recovery; deleting it
  separately loses local queue and identity evidence. The plugin has no automatic purge.
- Do not downgrade Memoro's schema in place. Retain a verified compatible pre-upgrade
  backup. The version-matched developer document `docs/DEVICE_STATE_FORMATS.md`
  is available in the private source repository or from the maintainer.

## Recovery and support

Open **Memoro: Open delivery queue**. **Saved in Memoro** means a matching committed
receipt was recovered. **Cancel unsent** is available only before the first send marker.
If a command was sent or its reply was lost, use **Check status** or **Retry same
operation** under the original connection and workspace; its outcome may be unknown.
**Discard local tracking…** does not cancel or undo a remote operation. Export JSON
before discarding uncertain work; the export contains approved text, so keep it private.
**Clear confirmed** frees queue space without deleting material in Memoro.

After transport loss, use **Reconnect saved session** while the original session token
remains in memory. A 401 retires that token and requires fresh explicit pairing. Restarting
either app also requires pairing. The original operation is never silently reassigned to
a new actor or restored workspace. If the old owner cannot be authorized, check saved
material in Memoro and export or explicitly discard local tracking before intentionally
creating a new operation. Known-unsent and unknown/sent are different states.

| Problem | Action |
| --- | --- |
| Follow unavailable | Enable observe permission in Main and plugin; resolve old queue before takeover |
| Wrong workspace/epoch | Explicitly relink after resolving/exporting/discarding previous-owner tracking |
| Note moved while disabled | Confirm registry identity or relink a unique stable property |
| Duplicate memoro_id | Choose the original and give the copy an independent identity explicitly |
| Source changed in the meantime | Compare latest state; do not rewrite the old queued command's base |
| Queue full | Resolve/clear saved entries or export/discard tracking with the outcome warning |
| Permission reply lost | Reopen individual Follow and select Recover pending permission. A historical receipt and the current grant are checked separately |
| Follow stopped or superseded | Review current permission with Refresh follow permission. Fresh Follow requires a new saved preview and explicit approval; paused queue entries can be exported or resolved individually |
| Current permission unavailable | Reconnect and refresh. Verify approved permission and resume checks the existing local approval and note identity |
| Partial folder/tag success | Completed notes stay followed; recover pending notes individually |

For reports include app/plugin versions, candidate SHA, OS, exact action and redacted error.
Do not attach a vault, token, queue export or personal source text by default. Use the
existing private project for support. The plugin uses the Apache License 2.0. The ZIP
contains `LICENSE`, the project `NOTICE` and Zod’s MIT license in
`THIRD_PARTY_LICENSES/zod.txt`.

### Pairing scopes

Allow following is prefilled only from previously granted scopes, never from server
capabilities. Review the toggle before pairing; changing grants while unresolved queue
work exists is refused. If the owner changes, previously queued work keeps its original
connection and workspace. Resolve it using the recovery actions above.

## Recover an original moved or renamed vault

Before pairing or capturing at its new path, run **Memoro: Recover a moved vault**.
Enter its previous absolute path and confirm that this is the original, not a copy.
The old path must no longer exist. Close other plugin instances holding either queue.
Disconnect first if the new location is already connected.

Recovery reuses saved identities and queued operations without copying their contents.
It refuses to overwrite any state already saved under the new identity; reconcile that
work separately. Reload the plugin after the attempt, pair again, and confirm linked notes.
If interrupted, retry at the same new path. The former location stays retired, so a later
copy there cannot silently inherit approved work. Recovery retains private binding
backups. Before any rollback, reconcile outstanding operations and restore only one
active binding. Never edit binding version fields. The developer document named in
Storage, privacy and removal describes the full binding format. This is a Linux-only
device-local operation.
