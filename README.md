# Memoro integration for Obsidian

Private development repository for a desktop Obsidian client of the Memoro local API.
Write notes in Obsidian, send selected material to Memoro, and practice recall with
a link back to the original note.

## Install the private candidate

Start with the [private installation, privacy and recovery guide](docs/INSTALL_PRIVATE.md)
(`INSTALL.md` inside the candidate ZIP).
Obtain the 0.2.0 ZIP, matching separate SHA256SUMS and candidate.json, and the
matching approved Memoro build through the private project.
Use a disposable vault for qualification; the ZIP is not a Memoro OS installer.

## Status

The 0.2.0 private candidate implements selection capture, source-only capture, explicit
whole-note following, bounded folder/tag approval, durable queue recovery and stable-identity
relinking. Memoro owns learner-reviewed source updates and all learning history. Linux desktop
only; there is no published release or community listing. M23 native/scale and learner
acceptance are still pending; fast checks are not a substitute for those gates.

For developers working in the source repository, see [implementation evidence](docs/HANDOFF.md),
the immutable peer pair in [RELEASE_PAIR.json](docs/RELEASE_PAIR.json) and
[protocol pin](docs/PROTOCOL_PIN.json). Run `npm ci` then `npm run check` for fast validation. From a clean committed checkout, `npm run package:candidate` builds a fixed-time
ZIP, matching loose assets, candidate metadata and SHA256SUMS under `dist/` (Node >=24 and
Python 3 required for packaging). Repeating with the same commit/toolchain produces the same
archive. [Private CI upstream setup](docs/CI_PRIVATE_UPSTREAM.md) is required for
upstream-verified CI candidates; PR checks alone validate local hashes. CI builds private candidates only; it never launches apps or publishes a release.

- Repository: https://github.com/apostoll13th/memoro-obsidian
- Default branch: main. Working branch: feature/obsync.
- Display name: Memoro; plugin ID: memoro-sync. Community directory availability is unverified.
- Initial target: Obsidian desktop and Memoro on the same computer.
- Distribution: private repository and manual installation (owner decision, T150).
  Public listing is deferred (T152).

## License

The plugin source and documentation use the [Apache License 2.0](LICENSE). The
[NOTICE](NOTICE) identifies the project. The bundled Zod library retains its MIT
license. The candidate ZIP and standalone `main.js` include both licenses and
the project notice.

## Canonical plan and contract

The Memoro repository owns milestone/task numbers and the versioned API specification:

- [M22–M24 plan and T132–T152 acceptance](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/04-planning/OBSIDIAN_SYNC_PLAN.md)
- [Accepted ADR-0015](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/adr/0015-obsidian-integration.md)
- [T150/T152 acceptance and publication boundaries](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/04-planning/M23_M24_ACCEPTANCE.md#t150t152-publication-boundaries)
- [Installation, development and publication guide](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/03-development/OBSIDIAN_PLUGIN_GUIDE.md)

T133 froze the v1 contract before runtime work. Runtime releases must pin a protocol
version and immutable contract-fixture revision instead of consuming moving branches.

## Implementation boundaries

The plugin owns explicit capture/follow approval and its device-local delivery queue.
Memoro owns sources, version comparisons, learner-controlled changes, scheduling and history.
T142–T146 are implemented with fast regression evidence. T147–T151 still require authorized
native/scale, compatibility, learner and clean-vault validation before release acceptance.
T152 public submission is deferred by the owner. Private installation and further acceptance
are separate from public distribution.

## Installation model

For a fresh manual installation, extract the archive's top-level `memoro-sync` directory
into `<vault>/.obsidian/plugins/` (or the configured alternative config folder's plugins
directory), so main.js and manifest.json are in the same `memoro-sync` directory.
Then reload and enable the plugin. For an existing installation, follow the manual
update and reinstall steps in the private guide linked above. A local development build
produces main.js. Private candidate files are generated under dist. Public release assets are
not available.
The current archive does not include styles.css. Community directory installation is not available.

No real vault content, credentials, pairing tokens, private paths or user screenshots
belong in this repository. First fixtures must use a disposable synthetic vault.

## Local queue recovery

Open the command palette and select **Memoro: Open delivery queue**. Approved text
is stored outside the vault in the plugin's Linux device state directory (0700,
files 0600). No access tokens are persisted. A full queue rejects new operations
before claiming they are queued; clear confirmed captures or export/discard explicitly.
Confirmed whole-note observations retire automatically after durable delivery evidence is
saved. Unchanged confirmed notes do not resubmit after restart. A budget refusal before
queue admission asks you to retry; only already queued work and approved observations
have automatic retry owners. Waiting does not cancel sent commands or revoke permission.

After restarting either app or an authorization failure, pair again. After transport loss,
use **Reconnect saved session** (or **Retry same operation** in the queue); the session token
remains in memory until authorization is refused. A 401 requires fresh explicit pairing.
The status bar leaves Connected immediately; saved commands remain in the delivery queue.
Matching connection/workspace identities can recover pending receipts and replay the original command. An operation from a
previous workspace/connection is never silently retargeted. **Cancel unsent** is
available only before the first send. **Discard local tracking…** does not undo or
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


## Historical T140 candidate

The private Linux manual candidate pins plugin `a88650d` to Memoro `ae5947f`.
Both implementation CI runs passed; full Memoro Electron acceptance is 57/57 and
the extracted plugin ZIP passed offline/restart/lost-response recovery and review.
[Candidate manifest and hashes](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/04-planning/T140_CANDIDATE.json)
and [installation/evidence](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/04-planning/T140_CLOSEOUT.md)
distinguish this private local artifact from a public release or directory listing.
That historical artifact predates whole-note following. See the current private guide above.
