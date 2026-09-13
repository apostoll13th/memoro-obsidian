# Memoro integration for Obsidian

Private planning repository for a desktop Obsidian client of the Memoro local API.
Write notes in Obsidian, send selected material to Memoro, and practice recall with
a link back to the original note.

## Status

T132 planning/bootstrap is complete. There is no plugin runtime, manifest, compiled
main.js, package.json, release, or community listing yet. This repository cannot be
installed into Obsidian until T136/T140 deliver and verify the first build.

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
then reload and enable the plugin. Compiled artifacts are not available yet.
Directory installation becomes possible only after release/submission/review.

No real vault content, credentials, pairing tokens, private paths or user screenshots
belong in this repository. First fixtures must use a disposable synthetic vault.
