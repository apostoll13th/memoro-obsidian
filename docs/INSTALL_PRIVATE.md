# Private manual-install candidate

Linux desktop only. This build is not listed in the Community directory and has not
completed M23 native/usability acceptance. Keep your normal vault untouched while testing.
The manifest minimum is Obsidian 1.13.4; that runtime verified the earlier capture candidate,
not all new following behavior. Use the paired Memoro commit in candidate.json.

1. Verify SHA256SUMS next to the archive (`sha256sum -c SHA256SUMS`).
2. Extract the ZIP into a disposable vault's configured plugin folder. The result must be
   `<vault>/<config-folder>/plugins/memoro-sync/main.js` plus manifest.json, not a double
   nested memoro-sync directory. The usual config folder is `.obsidian`.
3. Reload Obsidian, enable the plugin in Community plugins, and launch the matching
   Memoro development build. Source inspection currently needs MEMORO_SOURCE_PROVENANCE=1.
   This archive contains the plugin, not a Memoro OS installer.
4. In Memoro, enable local Obsidian integration, create a one-use code and copy its local
   endpoint. Pair in Obsidian. Whole-note following requires explicit permission in both
   apps; changing scopes may require replacing the old connection after resolving its queue.
5. Use Send selection for a bounded passage. Use Follow for the entire saved Markdown and
   future saves, including frontmatter. Follow opens permission status without reading
   the note. Select **Preview saved note**, then approve the exact snapshot and destination.
   Attachments, images, math and transclusions are not expanded into faithful rich content.
6. Open delivery queue to distinguish queued/outcome unknown from Saved in Memoro. After a
   lost reply, retry/check the same operation rather than creating another capture.
7. Stop following revokes new note observations while retaining saved material/history.
   Disconnect revokes the connection when confirmed. Disabling Memoro integration clears
   session credentials. Restarting either app requires pairing again.

## Storage, privacy and removal

Network requests are only to the explicit 127.0.0.1 Memoro endpoint; there is no cloud
sync, telemetry or rating endpoint. Only approved snapshots leave the vault. Bulk selection
is a fixed preview, not permission for future folder contents. No Memoro database is
opened by the plugin. Main's SQLite database and owned snapshots remain authoritative.

Tokens live in process memory. Durable approved text/queue/identity metadata live outside
the vault in `$XDG_STATE_HOME/memoro-obsidian` or `~/.local/state/memoro-obsidian` (private
file permissions, not encryption). Memoro backups include saved source text/origins/receipts,
not live tokens. Queue exports contain approved text and must be handled as private data.
Optional stable identity adds a memoro_id property through Obsidian's public API; the default
registry mode writes no note properties and requires identity confirmation after restart.

Uninstalling the plugin does not delete Memoro learning data or device-local queue files.
Before removing device state, resolve or export pending work and stop following/disconnect;
a local tracking discard does not cancel an operation that may already have committed.
Do not downgrade Memoro's schema in place. Retain a verified compatible pre-upgrade backup.

## Recovery and support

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
Do not attach a vault, token, queue export or personal source text by default. There is no
public support channel or public license selected yet; use the existing private project.

### Pairing and disconnect after stabilization

Allow following is prefilled only from previously granted scopes, never from server
capabilities. Review the toggle before pairing; changing grants while unresolved queue
work exists is refused. Disconnect requires confirmation and retains local queued text.
Already sent operations can still have completed: check the existing command after
reconnecting before creating another. If no session token is available or revocation
fails, disconnect is local only; disable integration in Memoro to end remote access.

## Recover an original moved or renamed vault

Before pairing or capturing at its new path, run **Memoro: Recover a moved vault**.
Enter its previous absolute path and confirm that this is the original, not a copy.
The old path must no longer exist. Close other plugin instances holding either queue.
Disconnect first if the new location is already connected.

Recovery reuses saved identities and queued operations without copying their contents.
It refuses to overwrite any state already saved under the new identity; reconcile that
work separately. Reload the plugin after the attempt, pair again, and confirm linked notes.
If interrupted, retry at the same new path. The former location stays retired, so a later
copy there cannot silently inherit approved work. See DEVICE_STATE_FORMATS.md for retained
binding backups and rollback restrictions. This is a Linux-only device-local operation.
