# Memoro integration for Obsidian

Private development repository for a desktop Obsidian client of the Memoro local API.
Write notes in Obsidian, send selected material to Memoro, and practice recall with
a link back to the original note.

## Status

The Linux plugin shell and durable delivery queue are available for disposable-vault
testing. Selection capture and optional hidden-answer preview are implemented with the paired
Memoro working tree. This is still a private development build. There is no published release or community listing.
Run `npm ci` and `npm run check` to validate and build the private development shell;
see [handoff](docs/HANDOFF.md) for current evidence and remaining acceptance.

- Repository: https://github.com/apostoll13th/memoro-obsidian
- Default branch: main. Working branch: feature/obsync.
- Proposed display name: Memoro; proposed plugin ID: memoro-sync. Availability unverified.
- Initial target: Obsidian desktop and Memoro on the same computer.
- License/public visibility: not selected for distribution; decide in T150.

## Canonical plan and contract

The Memoro repository owns milestone/task numbers and the versioned API specification:

- [M22–M24 plan and T132–T152 acceptance](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/04-planning/OBSIDIAN_SYNC_PLAN.md)
- [Proposed ADR-0015](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/adr/0015-obsidian-integration.md)
- [Installation, development and publication guide](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/03-development/OBSIDIAN_PLUGIN_GUIDE.md)

T133 freezes the contract before runtime work. Runtime releases must pin a protocol
version and immutable contract-fixture revision instead of consuming moving branches.

## Planned implementation

T136 owns TypeScript/Obsidian API build setup, connection settings, commands and tested
manifest compatibility. T137 owns the durable operation queue. T138–T140 own selection
capture, status, navigation and real two-app acceptance. M23 adds opt-in note updates;
M24 owns compatibility, release assets and distribution. See [handoff](docs/HANDOFF.md).

## Installation model

Manual beta installation will copy main.js, manifest.json and optional styles.css into
`<vault>/.obsidian/plugins/memoro-sync/` (or the configured alternative config folder),
then reload and enable the plugin. A local development build produces main.js;
verified downloadable release artifacts are not available yet.
Directory installation becomes possible only after release/submission/review.

No real vault content, credentials, pairing tokens, private paths or user screenshots
belong in this repository. First fixtures must use a disposable synthetic vault.

## Local queue recovery

Open the command palette and select **Memoro: Open delivery queue**. Approved text
is stored outside the vault in the plugin's Linux device state directory (0700,
files 0600). No access tokens are persisted. A full queue rejects new operations
before claiming they are queued; clear confirmed entries or export/discard explicitly.

After restarting either app, pair again. Matching connection/workspace identities
can recover pending receipts and replay the original command. An operation from a
previous workspace/connection is never silently retargeted. **Cancel unsent** is
available only before the first send. **Discard local tracking** does not undo or
cancel an operation in Memoro; check Memoro before intentionally creating it again.
**Export JSON** downloads the approved text and tracking information; keep it private.

Only one plugin instance can open a vault's device-local queue. Close the other
instance and reload; process exit/crash releases ownership automatically. A storage
failure freezes writes until reload, which reopens the authoritative saved queue.

## Capture a selection

Connect both apps, select text in a Markdown editor and run **Memoro: Send selection
to Memoro**. Review the exact snapshot, optionally narrow the hidden answer or turn
off target creation, then approve. Open **Memoro: Open delivery queue** to check the
receipt and choose **Open in Memoro** or **Return to source**. Passages are limited
to 16 KiB; context is at most 256 Unicode characters per side. No note is edited.
After restart, explicitly confirm the same-note association or enroll a different
note; a path is never silently treated as identity. Live rename preserves the mapping.

## Note status and source-only capture

**Memoro: Show current note status** displays current linked-document and due-target
counts from Memoro, with explicit refresh and bounded document pages. **Memoro: Save
selection as source only** keeps provenance without creating learning material or
scheduling state. Open actions remain separate from delivery retries. A matching
receipt is shown as **Saved in Memoro**; unknown outcomes are shown only when no
confirmation has been recovered. The local queue's last delivery is not learning truth.


## Verified T140 candidate

The private Linux manual candidate pins plugin `a88650d` to Memoro `ae5947f`.
Both implementation CI runs passed; full Memoro Electron acceptance is 57/57 and
the extracted plugin ZIP passed offline/restart/lost-response recovery and review.
[Candidate manifest and hashes](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/04-planning/T140_CANDIDATE.json)
and [installation/evidence](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/04-planning/T140_CLOSEOUT.md)
distinguish this private local artifact from a public release or directory listing.
Whole-note following remains T142 and later implementation work.
