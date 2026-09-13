# Implementation handoff

Updated: 2026-09-13. Completed task: T132 (repository/bootstrap documentation).
Next dependency: Memoro T133 (accept ADR-0015 and freeze integration contract).
Next plugin runtime task: T136, dependent on T133 and the T135 local API.

## What exists

README, agent instructions, this handoff and ignore/editor configuration only.
No runtime is installed, no Obsidian vault is enrolled, no listener/token is created.
No source code was copied from the sample plugin; no dependency license was assumed.

## Decisions required before runtime

- Scoped vault/note identity, duplicate/copy recovery and approved frontmatter writes.
- Selected snapshot coordinate/representation contract and source binding.
- Protocol version/schemas, paired workspace epoch, receipts and queue retention.
- Device-local credential storage, pairing/revocation, safe native HTTP behavior.
- Limits, supported versions, expected API capabilities and immutable fixture sharing.

## Later release checklist

T149 establishes independently pinned dependencies and npm check/build scripts, release
assets and CI (T136 supplies the initial development scripts). T150 selects a license
and public visibility with the owner. T151 proves a downloaded-artifact install.
T152 submits through the current Community directory after account linkage.

The canonical installation/publication guide is linked from README.md. Its sources were
checked on 2026-09-13: current dedicated Obsidian submission docs specify the Community
directory, while the sample README still mentions a historical obsidian-releases PR.
Recheck the dedicated docs when actually shipping. No publication has occurred.
