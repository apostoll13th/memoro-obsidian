# Implementation handoff

## Source and candidate licensing (2026-12-10)

The plugin source, documentation and npm metadata now use Apache-2.0. Builds embed
the project license and notice and Zod’s MIT license in standalone `main.js`.
The candidate ZIP ships all three texts. Earlier private candidate checksums and
installed-host evidence refer to their original artifacts. Private manual delivery
and the deferred community directory submission remain tracked under T150/T152.

## Startup metadata inventory work (2026-12-08)

T147's real December 1 installed-host startup recorded 19,777 generation changes
for 10,000 notes and 100 IDs in 47,805 ms, including host indexing. The plugin
formerly read all metadata synchronously before its cancellable uniqueness pass
on every invalidation. A single event-loop scheduled pass now consumes only the
latest requested generation, with one active pass at a time. Metadata reads run
inside the existing 100-note cancellation batches. Every invalidation clears the
property proof immediately; a modify without a ready metadata event drops the
pending request. Shutdown/recovery retires scheduled and active work. No consent
or observation admission changes follow from inventory completeness.

A synthetic host using the normal plugin onload and registered event handlers at
10,000 files/100 IDs measured 340,000 metadata reads and 34 concurrent unfinished
passes for 34 startup notifications on the base. The same burst now makes one
pass, 10,000 reads and no whole-vault metadata read before yielding. During a
later active pass followed by eight additional notifications, cumulative work
is 20,100 reads in three passes (one active at any time), compared with 430,000
reads in 43 passes on the base. No note body was read in the measurement. Tests
also exercise immediate revoke, modify cancellation, incomplete and duplicate
metadata, the count cap, shutdown, existing queued/remote permission ordering,
and a valid later refresh. The full plugin check passed 161 tests, typecheck,
lint and build; both immutable upstream protocol pins pass. Evidence is in
`~/.local/state/memoro/orchestration/20261208-two-hours/inventory-work/`.
Installed-host performance and paired candidate acceptance remain open.


## Private follow-state read correction (2026-12-08)

Existing null follow state is preserved on disk. Only a missing file initializes an empty state. Regression checks cover missing and malformed state and durable reopen. The full plugin check passed 156 tests. The [release pair](RELEASE_PAIR.json) pins the candidate. See the package receipts for installed-host coverage.

## Private Follow state refusal correction (2026-12-08)

On base `105fd69a`, a stored JSON `null` was interpreted as an absent Follow
store, allowing the next ordinary consent preparation to overwrite it. Only the
absence sentinel returned by the existing private JSON reader now initializes
an empty store. Existing values must pass the established v1 envelope validation
before any Follow store or ordinary consent write can proceed. No format migration
or protocol change is needed.

The focused regression on the base reproduced both the unexpected successful load
and replacement of the original `null` bytes during `prepare`. All six cases pass
with the correction: existing null (including whitespace), unsupported version,
invalid envelope, scalar, invalid JSON and genuine absence followed by durable
preparation, reopen and rename. Refused fixtures retain the original bytes and
contain no additional files. The full offline `npm run check` passed all 156 tests
in 12 files, typecheck, lint and build. Both immutable upstream protocol pins pass.
Evidence: `~/.local/state/memoro/orchestration/20261208-two-hours/follow/` in
`regression-red.log`, `regression-green.log`, `plugin-check.log` and `protocol-pin.log`.
This is a local source correction for independent review. The December 1 release
pair metadata and frozen ZIP still identify their original candidate. No native
Obsidian launch, packaging, delivery or promotion occurred. Installed-host and
owner acceptance remain open.


## Private note registry correction (2026-12-01)

The registry can reopen a v2 file written by the earlier migration above 2 MiB. The registry reader, migration and normal writes share a 2,427,152-byte ceiling. The 9,000-record case retained its identities, session confirmation semantics and migration backup. The full plugin check passed 150 tests. The [release pair](RELEASE_PAIR.json) identifies the candidate. Installed-host migration and final owner acceptance remain open.

## ADR-0028 amendment correction (2026-09-27)

First capture acknowledgement establishes the initial cached head; later captures retain
it. New-note offline captures depend on the first queued capture until its receipt arrives.
Acknowledgement durably binds unsent dependents before first POST; sent bodies never change.
Queue order and existing fields express the dependency, so v4 format and v3 migration remain
unchanged. Cancelling an unsent predecessor promotes the next; uncertain sent predecessors
cannot be discarded while dependents remain. Legacy receipt replay cannot repopulate cleared
head evidence. A newer authoritative head survives old receipt replay. Migrated unsent
null-base work with no trusted head queries the origin before first send; already sent
bodies still use status/replay unchanged. The regression fails without this reconciliation
(/tmp/adr28-plugin-legacy-red.log).

Fast evidence: original implementation failed three regressions (head retention, offline
capture after acknowledgement, new-note series). Final `npm run check`: 69 tests / 10 files,
typecheck/lint/build pass. Additional tests cover persisted ordering, cancellation, lost
response recovery through the worker, legacy replay, v3 migration and raw Markdown context.
Logs: /tmp/adr28-plugin-red.log and /tmp/adr28-plugin-final-check.log. Frozen protocol/fixtures
are unchanged. Updated committed pair/candidate metadata follows this implementation commit.
No Electron/Obsidian/native/stress run; final paired acceptance remains pending.

## Approved stabilization handoff (2026-09-25)

The canonical owner-approved plan and acceptance criteria live in Memoro
[TASK_GRAPH.md](../../memoro/knifefish/docs/04-planning/TASK_GRAPH.md#product-stabilization--owner-approved-plan-2026-09-25)
(local sibling checkout), also available in the private
[Memoro repository](https://github.com/apostoll13th/memoro/blob/feature/obsync/docs/04-planning/TASK_GRAPH.md#product-stabilization--owner-approved-plan-2026-09-25)
once the planning changes are pushed. Do not duplicate acceptance criteria here.

- T177 is paired work: capture receipt meaning, acknowledged note head and next base
  must agree between server and plugin. ADR/protocol compatibility review precedes
  edits; frozen v1 fixtures stay immutable; update pins against committed peers.
- First-wave T185 → T181: version device state before persisting delivery evidence;
  bound acknowledged observations and pace restart reconciliation against API limits.
- T182: truthful connection state; T183: explicit pairing scopes and disconnect;
  T184: moved-vault identity and orphan-enrollment recovery. Implementation and outstanding native gates are recorded below.
- T147/T148/T151 final candidate acceptance follows M25–M28 fixes. Rebuild/pin changed
  candidates; old evidence remains scoped to its original commits. Native/heavy runs
  require an explicit milestone signal with bounded scenarios; this plan is not permission.
- Owner selected private repository and manual installation. Public listing T152 is
  deferred; no public license selection, tag or release is part of this work.

Validation of this handoff: documentation links/whitespace only; no code or app tests.


## T149–T152 private release preparation (2026-09-20)

Candidate version 0.2.0 is distinct from the immutable T140 0.1.0 archive. Packaging uses
an explicit file allowlist, fixed ZIP metadata, exact Git pair and SHA256SUMS. A clean tree
and matching manifest/package/versions are required. CI produces a private artifact after
fast checks; no apps, tags, GitHub releases or directory submissions are triggered.
INSTALL_PRIVATE documents exact snapshot scope, optional property writes, loopback network,
queue retention, disconnect/removal and support without collecting personal note content.
The bundled Zod MIT notice is retained; the project remains private/UNLICENSED under the
owner-selected private manual-install scope. Main M23_M24_ACCEPTANCE.md is the T147/T148/T151
execution and learner checklist. Those evidence gates are pending, not automatically closed
by a successful package build. Local packaging was verified twice with identical ZIP bytes and checksum/content validation.
Final Main review keeps old reference pins visible in Updates after Source acceptance;
RELEASE_PAIR points to that corrected implementation. Draft reviews: Memoro #2 and plugin #1.

## T146 bounded approval and triage (2026-09-20)

A fixed note/folder/tag selection previews at most ten saved files/4 MiB, with path-prefix
exclusions before reading. Existing registry identities need explicit confirmation; stable
property notes use individual Follow. Each file is revalidated before permission creation.
Partial success is explicit and lost enrollment replies recover through individual Follow.
Previewed destination connection/epoch is fenced in both individual and bulk dialogs.
No new note is followed merely because its folder/tag later changes. Metadata is not
mirrored into Memoro folders/decks/tags. Main adds keyset Incoming/Updates library filters.
Fast check passed 30 tests/5 files; no native large-vault or modal/a11y test was launched.

## T145 identity/recovery follow-up (2026-09-20)

Follow preview supports explicit relinking after workspace epoch/connection replacement,
recovery from a unique stable property after registry loss, and a separate independent-copy
identity action through the public property API. Old pending permission tracking requires
an explicit discard warning; old delivery commands never change owner/body. Rename updates
local navigation hints without rewriting permission intent. Deletion/recreation invalidates
live identity and retains Memoro data. Incomplete/colliding metadata cannot grant delivery.

Fast plugin check passes 29 tests/5 files; Main storage regression covers origin metadata
transition with the same Source and rejects old enrollment IDs after restore. No native
rename/delete/reinstall test was run; T147 records that separate acceptance gate.

## Current T142 implementation (2026-09-20)

Opt-in Follow/Stop following sends saved whole Markdown (including properties, without
embed expansion). Main and plugin separately approve observe scope; each note then
requires exact saved preview approval. Registry mode requires session identity confirmation.
An optional public processFrontMatter action adds the stable ID; bounded complete metadata
inventory pauses duplicates and unverified property identities. Lost permission replies
retain durable commands. Background work only coalesces unsent observations; sent/capture
bodies stay immutable. Base conflicts remain queued for explicit resolution.

Main implementation is pinned in PROTOCOL_PIN.enrollmentExtension; T140 wire bytes/pin
remain unchanged. Fast plugin check passed 27 tests/5 files; subsequent producer fixes
passed typecheck/lint, affected follow/outbox tests and build. Main HTTP/storage fixtures
cover scoped access, grant/revoke/replay, version fences, backup and unchanged learning rows.
No native app/E2E/stress tests were run: T147 still needs an explicit owner signal.
Modal/public property API behavior requires that native acceptance; do not describe the
M23 milestone as fully validated. T143 learner change proposals follow next.


Updated: 2026-09-14. T136 Linux plugin shell is complete; T137 durable outbox is complete; T138 selection-to-learning is next.

## Current T136 evidence

A local private development shell now builds main.js with a desktop-only manifest,
connection modal/settings, two commands, one status bar, device-local identity and
memory-only session credentials. It is not a published release. Memoro T133–T135
are implemented in the paired working tree; the protocol pin is provisional until
an immutable release revision is recorded.

Manual pairing initially failed with HTTP 400: spreading DeviceState sent extra
filesystem/settings fields to Main's strict schema. Explicit request projection
fixes this; a real-DeviceState regression failed before the fix and now passes.
Plugin npm run check/build passes (8 tests in 2 files). The Memoro
scripts/research/t136-obsidian-plugin-probe.mjs --connection-only mode passes against
packaged Obsidian 1.13.4 and real Memoro for three pairing/reload cycles: stable
identities, two commands and one status bar per load, forgotten session credentials,
no plugin vault data and no user notes written. This is native transport/lifecycle
evidence, not modal UI automation. The owner confirmed connection/reload works and authorized continuation.

T137 now provides OutboxStore, OutboxWorker and the delivery-queue modal, with an
exclusive Linux abstract-socket owner (Memoro ADR-0021). Commands and sent markers
are fsynced before dispatch, receipts are validated and persisted, retries are bounded
and old connection/epoch work remains frozen. A sent command cannot be labelled
cancelled; explicit local tracking discard warns about possible remote completion.
Export contains approved text and no session credentials. Limits are 100 retained
entries/16 MiB and the existing 2 MiB HTTP command envelope.

Plugin check/build passes 17 tests / 3 files, including real process-crash lease
recovery, ambiguous storage failure, restart replay, response loss, cancellation,
late responses, count/byte bounds and retry amplification. Main check passes
522 tests / 92 files. The current production server does not advertise capture;
queued unsent commands must not bypass capability negotiation. T138+ selection
preview, capture/status/navigation remain unimplemented.

## Historical T132 handoff

The following section describes the original documentation-only bootstrap:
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

Native Obsidian 1.13.4 + Memoro queue smoke passed three pair/reload cycles with
one pending immutable command retained and capability gating respected. There are
now three commands and one status bar per load. Modal UI automation remains separate.

## T138 complete (2026-09-14)

The plugin now has four commands, including Send selection to Memoro. It previews a
bounded exact scalar selection, supports optional hidden answer/no-target passage,
confirms device-registry identity, reads the scoped origin head and queues approval.
Queue receipts expose Open in Memoro (separate idempotent navigation) and Return to
source (validated same-vault identity, explicit confirmation after restart). Main owns
all Source/document/target/receipt writes and retains raw bytes while mapping normalized
Source locator coordinates. No external scheduler or history writes are introduced.

Check/build: 19 tests / 4 plugin files, Memoro 528 tests / 93 files, 12/12 targeted
Electron tests. The native Obsidian 1.13.4/Main pipeline smoke verifies one target,
one receipt/reference, replay without duplicates, real editor opening and receipt
retention across three plugin reloads. Optional owner capture-modal retest is pending;
this is not release certification. T139 status/source-only actions are next.

## T139 complete (2026-09-14)

Six commands now include current-note status and source-only capture. The status
modal uses one scoped bounded note-view query, shows linked/due counts and local
last delivery, replaces 40-document pages, and offers capture/open actions. One
plugin owner closes its modal and queue-modal children on unload/replacement;
late reads cannot overwrite another note view. Scheduler ownership remains Main.

Validation: plugin check/build 21 tests / 4 files, Main check 531 / 93; native Linux
capture/source-only/status/open/three-reload smoke passed with one learning target,
zero History/State writes, six commands and one status bar. Source-only receipts
have no document and expose no misleading Open in Memoro document action.
The owner's actual queue had one confirmed capture, no unconfirmed sent commands;
the normal notice's unnecessary uncertainty wording is corrected. The manual T138
launcher/artifact is kept separate from subsequent builds. T140 is next.

## T140 offline recovery progress (2026-09-14)

The local outbox envelope now preserves a non-secret approved destination and up to
10,000 observed origin heads. Receipt and head updates are atomic. Existing envelope
files default missing metadata safely. Offline approval retains the original binding
and base; explicit disconnect clears approval, unload preserves it. Only transport
failure permits fallback; protocol/authentication errors do not. Main rejects stale
bases/epochs rather than silently retargeting an intent.

Check/build: 23 tests / 4 files. Real Obsidian 1.13.4/Linux X11 plus Main passed offline
modal approval, process crash/restart, injected lost commit response, result opening,
one deliberate Good rating and return to the original note. One controller delivery
caused two identical native-transport HTTP attempts and one persistent effect; no
learning History/State existed before Good. The probe uses the installed command and
modal button handler, not automated Ctrl+P. Owner manual capture already succeeded.
Main's full Electron acceptance and immutable artifact pins remain open in T140.

Owner pause, 2026-09-14: record evidence and resume tomorrow. Main's initial aggregate
Electron run was 55/57; both failing tests passed in isolation with explicit
1920x1080x24 Xvfb geometry, with no baseline/code change. Repeat the full run before
closing T140, then prepare exact cross-repository pins and a matched private candidate.
Keep the owner's verified T138 manual installation separate until then. Continue
T141–T147 only after the vertical-slice gate, followed by Linux T148–T152. Public
distribution/license decisions are not implied by permission to implement/test.


## T140 immutable implementation pin (2026-09-20)

Memoro implementation commit: `ae5947f33ba91c5830dbf096f680ee346d23d5cd`. PROTOCOL_PIN.json now references this
committed schema/fixture; the vendored bytes are identical. check-protocol-pin.mjs
verifies both local digests on every check; an optional Memoro checkout argument
verifies the pinned Git objects as well. The candidate manifest records this repository's
commit externally to avoid a self-referential commit hash. CI runs the same check/build.

Native validation uses an isolated C-locale profile and records loaded API version
1.13.4, Electron 43.1.1 and Chromium 150.0.7871.114. The installed owner vault remains
untouched. Candidate packaging and final acceptance evidence live in Memoro's
docs/04-planning/T140_CLOSEOUT.md once the final aggregate gate passes.


## T140 complete / T141 specified (2026-09-20)

Implementation pair: Memoro ae5947f33ba91c5830dbf096f680ee346d23d5cd and plugin
a88650de63c954373223e8c5b2d07f6077fd8979. Both publication CI runs passed. The
manual-install ZIP and matched sources are in the owner's t140-20260920 artifacts;
Memoro docs/04-planning/T140_CANDIDATE.json records hashes and validation.
An extracted ZIP passed the native two-app probe. Later handoff-only commits do not
change this immutable candidate.

Memoro T141 now specifies the whole-note enrollment/identity lifecycle in
docs/features/OBSIDIAN_LINKED_NOTES.md and ADR-0022. Next: T142, with new per-note
permission storage, explicit scope checks, frozen enrollment routes and resource budgets
before following is advertised. No watcher or automatic full-note transfer exists yet.


## T162 owner test policy (2026-09-20)

App-launch/native two-app/screenshot/stress validation is now opt-in per task/suite.
Do not infer authorization from old T140/T148 gates or commit/push instructions.
Default to relevant fast checks, compact log summaries and no unchanged reruns.
Documentation changes require only whitespace/link/config validation. Plugin CI
check/build remains automatic and does not launch apps. Follow the shared Memoro
TESTING.md execution policy; skipped heavy checks are not successful test evidence.

## T185 implemented (2026-09-25)

Outbox and note registry now use explicit format 2 with validated legacy-v1 migration.
A durable private v1 JSON backup precedes atomic replacement. Pending/sent work and note
identity survive; unknown versions fail without overwriting files. Installation/vault
and follow formats remain v1 because their shapes are unchanged. See
[device format and downgrade contract](DEVICE_STATE_FORMATS.md). T181 must explicitly
version its new persisted delivery evidence rather than silently extending v2.

Fast npm run check: 34 tests / 6 files, typecheck/lint/build pass. Native upgrade rehearsal
is pending. Existing packaged candidate/pair is historical; this commit is not a newly
accepted install candidate. Next: T181 bounded observation delivery.


## T181 delivery evidence implemented; pacing pending (2026-09-25)

Outbox format 3 atomically records delivered digest/head bound to connection/epoch/note/
enrollment/identity and retires confirmed observe_note entries. Explicit capture receipts
and uncertain sent bodies remain. Legacy acknowledged observations are migrated with a
private old-format backup. Queue overflow has an actionable message.

Fast checks cover 102 edits without queue growth, persisted evidence, mismatched receipts,
identity boundaries, full-queue refusal and a restarted observer making zero requests for
unchanged confirmed content. API pacing/retry for changed 100-note restart remains to be
implemented before T181 is complete. Native/scale acceptance remains T147 by owner signal.


## T181 pacing implemented (2026-09-25)

Authenticated requests share a monotonic rolling 100-per-minute admission budget, leaving
headroom below Memoro's global 120/minute limit; info/pair bypass admission. The original
one-minute BUSY/429 cooldown is superseded by the repeat-review correction below:
consecutive BUSY responses back off 1/2/4/8/16/32/60 seconds with success reset. Outbox preserves the same sent command and resumes automatically without
exhausting normal transport retry attempts; the observer retains dirty notes and schedules
their continuation instead of treating overload as identity/consent failure. Retired
responses cannot install a cooldown for a replacement connection.

Fast tests cover 100 changed notes / 200 origin+delivery requests plus pairing, repeated
overload beyond the ordinary retry budget, and dirty-note continuation without another
vault edit. T181 implementation is complete; T147 native/scale acceptance remains pending.
Multiple vaults/processes share the server's global budget, so server BUSY can still occur;
each instance backs off rather than claiming a reserved server quota.


## T182 implemented (2026-09-25)

Connected sessions downgrade to error on HTTP 401, transport loss/refusal and watchdog
timeout. Tokens are cleared and pending requests are retired; stale replies cannot
downgrade a replacement connection. Saved owner/command IDs remain for explicit
reconnection and receipt-first recovery. Only explicit socket refusal/unreachable evidence
marks a first request as not delivered; lost replies remain outcome unknown.

Outbox waits for reconnection without discarding or replacing the saved command. The
lost-response regression now reconnects explicitly and recovers the receipt with one POST
total. Temporary HTTP INTERNAL retry and BUSY admission remain distinct. Fast plugin check
passes 45/6 plus build; native disconnect/reconnect status-bar acceptance is pending.

## T183 implemented (2026-09-25)

Pairing prefills the actual granted observe scope from the current session or persisted
owner. Capabilities never imply permission; unknown grants remain off. Existing queued-work
scope-change guard is preserved. Both disconnect command and settings action require an
explicit modal confirmation describing retained queue data, uncertain sent work, paused
following and possible relinking. Approval is tied to the displayed connection state and
cannot revoke a subsequently paired session. Missing tokens report local-only disconnect
rather than pretending revocation succeeded.

Fast check: 50 tests/7 files, typecheck/lint/build pass. Controller/modal tests cover grant
prefill and re-pair requests, cancel, double approval, retired modal and stale connection.
Native pairing/confirmation UI acceptance remains pending.


## T184 enrollment replacement portion implemented (2026-09-25)

Enroll as a different note now durably unfollows the old enrollment before assigning a
new local note ID. Sent/unsent unresolved note deliveries and pending conflicting consent
operations block replacement; another connection/epoch cannot retire the old owner.
Lost unfollow responses reuse the same pending command after restart. Closing the preview
or changing file/connection ownership cannot proceed to identity replacement on a late
result. Saved Memoro material remains; successful unfollow frees the old enrollment slot.

Fast check: 52/7 plus typecheck/lint/build. Explicit moved/renamed-vault recovery remains
open; T184 is not complete. No native vault or modal test was launched.

## T184 moved-vault recovery implemented (2026-09-25)

The explicit recovery command confirms original-not-copy ownership, refuses an existing
old path or destination state, locks both identities, and transfers only path bindings.
Old queue/registry/follow bytes remain unchanged, including unknown sent commands. Durable
old-path retirement prevents accidental reuse by a copy; interrupted transfers resume only
at the approved target. Private binding backups remain for deliberate recovery. Controllers
retire before transfer; reload, pairing and note confirmation are required afterwards.

Fast check: 55 tests/8 files plus typecheck/lint/build; identity tests cover unchanged queue
bytes, copies, held leases, destination state, retired writers and interrupted recovery.
T184 implementation is complete; native move/copy/relink and enrollment UI acceptance remain
pending. No native apps were launched. See the canonical plan and ADR-0015 T184 amendment.


## T177 protocol decision pending (2026-09-25)

Memoro commit e9aa26b proposes ADR-0028 at
../../memoro/knifefish/docs/adr/0028-capture-observation-boundary.md. Keep receipt version
meaning and frozen v1 fixtures; distinguish capture-reference observation baselines on
the server, invalidate cached capture heads, and migrate outbox to v4 with private backup
and bounded legacy observation reconciliation. Owner approval is pending; no paired runtime
change is implemented yet. Do not independently patch acknowledgement or update immutable
pins as if this decision were already accepted. T178 proceeds independently in Memoro.

## T177 decision accepted (2026-09-25)

The owner explicitly accepted ADR-0028; Memoro records acceptance in e5f026c. This
supersedes the pending gate above. Paired implementation is authorized: immutable v1
receipt semantics/fixtures, capture head invalidation, outbox v4 migration with backup
and bounded reconciliation, plus new Memoro capture-reference baselines. Runtime changes
and replacement immutable peer pins are still pending; do not claim candidate acceptance.
No native test execution was authorized by this decision.


## T177 plugin implementation (2026-09-25)

Paired server implementation: Memoro 59cd7d0c5cad8d03621d4a1cfe36b3021ce5188e,
schema 19 capture baselines. Capture acknowledgements now invalidate cached heads instead
of treating excerpt receipt versions as observations. The capture dialog uses a tested
base resolver: fetch the origin online, require reconnect offline without a trusted head,
and ignore retired preview replies. Outbox v4 migrates v1–v3 with a private backup, retains
all queue bodies/receipts, and clears unreliable head/digest caches. Legacy observation IDs
prevent delayed old receipts from suppressing the required new repair observation.

Fast npm run check: 60 tests / 9 files, typecheck/lint/build and existing pin checks passed.
Red regressions reproduced poisoned capture heads and v3 evidence retention; confirmed
reconciliation runs once after migration and not on an unchanged v4 restart. That test now
reopens FollowStore, rather than accidentally relying on a disposed owner. No apps launched.
Immutable paired pins will be refreshed in a following metadata commit; native paired,
upgrade/downgrade and final candidate acceptance remain pending. No public release or push.


T177 immutable pair: Memoro 59cd7d0c5cad8d03621d4a1cfe36b3021ce5188e and plugin 4be78d35baf77a5b12740aebda9ad17cd61fb882.
PROTOCOL_PIN and RELEASE_PAIR now identify these implementations; byte-for-byte upstream
verification covers protocol and enrollment schemas/fixtures. Protocol v1 files and receipt
meaning are unchanged. This supersedes the old pair for future candidate builds without
relabeling historical native evidence. No new install archive or native acceptance claimed.


## T194 CI upstream verification (2026-09-25)

CI now separates local checks from immutable upstream verification. Trusted push/manual
runs require MEMORO_READ_TOKEN (upstream Contents read-only), fetch the pinned Memoro
commit and compare all vendored schema/fixture bytes before packaging. PRs never receive
that token or produce a verified candidate. Missing access/commit is a failure, not a
skipped success. See CI_PRIVATE_UPSTREAM.md for configuration and evidence boundaries.
Fast check: 62 tests / 10 files plus types/lint/build; actual local pinned Memoro schema
and enrollment comparisons pass. Remote CI has not run and no apps were launched.

## Owner follow-up 2026-09-27 — D1

Implemented; native pending. A non-retryable validated HTTP rejection of the first POST
allows explicit discard of the blocking capture. Dependent messages identify its command
and error. Discard clears head evidence atomically; the next unsent capture queries the
origin before first send. Unknown outcomes retain the guard. Rejection evidence is session
local and is retired before retry: restart or an earlier uncertain delivery does not prove
non-commit merely because a later status/authentication request failed. No v4 format change.
Red: /tmp/r3-d1-red.log; green: outbox/boundary 24 tests (/tmp/r3-d1-green.log).
Full check is deferred to the end of this group under the owner's execution budget.

## P2/T182 correction (2026-09-27)

Implemented; native pending. Network errors/watchdog timeouts degrade display but retain
session token and owner in memory. Retry queued work or Reconnect saved session performs
an authenticated read before restoring Connected. A current 401 retires the token; late
replaced-owner replies cannot erase newer credentials. Explicit disconnect, unload and new
pairing still retire their old session intentionally. Three red regressions, 35 focused
connection/outbox tests green (/tmp/r3-token-{red,green}.log). No token is persisted.

## P2/T181 correction (2026-09-27)

Implemented; native pending. Budget rejection asks Retry in N seconds without promising
queue admission. Repeated BUSY responses now yield shared exponential cooldown 1/2/4/8/16/32/60 seconds,
reset by a successful response. The server uses protocol BUSY, not HTTP 429. Info/pairing bypass the local admission budget. Durable queue
and observation owners still resume their own saved work. Two red regressions; 51 focused
connection/follow/outbox tests pass (/tmp/r3-budget-client-{red,green}.log).

D1 final check: a definitive first-delivery 401 retains its rejection message even while
connection state degrades; explicit discard leaves the dependent unsent and awaiting
re-pairing/head lookup. Regression red then 18 outbox tests green
(/tmp/r3-rejection-message-{red,green}.log). Unknown outcomes still cannot use this path.

## Final correction pair (2026-09-27)

Owner steps 1–3 implemented; native pending. Final plugin check passes 76 tests / 10 files, typecheck, lint and build (/tmp/r3-p3-plugin-check.log). Memoro implementation is pinned to 3a8d142; plugin runtime to b392cfd. RELEASE_PAIR and PROTOCOL_PIN record immutable SHAs. Candidate metadata uses the subsequent metadata commit as pluginCommit. No native execution, public release or push performed. Wait for owner review.

## Repeat review 2026-09-27

P3 dependent head race: implemented; native pending. Before markSent, an unsent null-base
capture binds the latest remembered head, including one learned while an origin lookup was
in flight. Sent bodies remain immutable. Regression red, 19 outbox tests green
(/tmp/r4-head-{red,green}.log). Final full check/pair refresh follows remaining corrections.

P3 BUSY pacing: red/green connection regression verifies progression, cap, admission
during cooldown, reset after success and pairing bypass. /tmp/r4-busy-{red,green}.log.
Implemented; native pending. HTTP 429 remains defensive compatibility, with the same
backoff; no protocol change.

P3 session feedback: reconnect 401 explicitly requests pairing; failed read-only session
checks say Memoro is unavailable, without implying a write may have committed. Singular
second and settings guidance corrected. Four red cases, 25 connection tests green
(/tmp/r4-text-{red,green}.log). Implemented; native pending.

Deferred P3-a: Obsidian net::ERR_* failures lacking a structured errno remain conservatively
unknown; classify only after native transport evidence. Deferred P3-b: follow permission
prefill after explicit disconnect needs a separate lifecycle review; preserve explicit
consent and do not silently restore observe grants. Neither is claimed fixed.

Missing D1 coverage added: first POST watchdog, transport, 5xx and invalid response keep
discard blocked; Retry retires proof even if a later POST is definitively rejected again.
All 24 outbox tests pass (/tmp/r4-unknown-tests.log). These scenarios already passed the
implementation; they are added coverage, not claimed pre-fix failures.

## Repeat-review final validation (2026-09-27)

Full npm run check passed once: 87 tests / 10 files, types, lint, build
(/tmp/r4-plugin-check.log). Memoro full check passed once: 768 tests / 123 files,
types/lint and both architecture passes (/tmp/r4-main-check.log).
Pair: Memoro bb6a55e; plugin implementation 35fd628. Final metadata commit and candidate
record full immutable SHAs; upstream pins and archive checksums are verified separately.
Implemented; native pending. Stop for owner review. No native/T190/T196, push or public release.

## Owner item 41 — automatic observer reconciliation (2026-11-28)

Implemented producer reconciliation item 1 of Memoro's
`docs/04-planning/OBSIDIAN_FOLLOW_MANAGEMENT_DESIGN.md`. Each automatic saved-text
read first queries the existing active-enrollment GET, including after reconnect
and for unchanged delivered text. The active enrollment must match the locally
approved vault, note, epoch, ID, revision and identity mode. Only the current
connection session, local generation, current FollowStore record and file identity
may proceed after the GET, saved read or origin lookup. A stopped/superseded or
changed permission pauses observation without changing local approval or adopting
new grants. Unavailable/invalid responses retain dirty work for retry via existing
observer events or reconnect. The shared request budget and BUSY continuation are
preserved. Explicit capture and Follow approval remain available.

Fast evidence: focused follow suite 29 tests; full `npm run check` 102 tests / 10
files, local protocol hashes, typecheck, lint and build pass. A fake-clock
100-note observer pass finishes across existing request-budget windows. The
observer does not edit existing unsent or sent tracking when permission is absent.
The next slice must reconcile queued observation delivery independently, including
status-first handling of sent commands; the current queue admission callback is
still local-only. Permission-command receipt reconciliation and broader status UX
remain open. No native Obsidian, live vault, install, distribution or release run;
paired item 41 acceptance and native gates remain pending.

## Owner item 41 — queued observation reconciliation (2026-11-28)

Implemented Producer reconciliation item 2. The outbox keeps local eligibility for
selection and separately verifies the matching current active enrollment immediately
before each first observation POST or replay. The verification is specific to the
queued body, connected session, current FollowStore approval, identity proof and local
generation. A changed or cancelled body is reselected and verified independently.
The pre-POST sent marker is still durable. Existing sent entries first query command
status; a matching receipt settles an observation even if its permission has since
stopped. An absent receipt and stopped/superseded or changed enrollment pauses the
original command. An unavailable or invalid response does not establish revocation.
Verification pauses can be retried explicitly or rechecked on reconnect, status-first
for sent commands. Queue controls retain export, cancel-unsent, discard tracking and
manual status recovery. Capture delivery remains independent of observe permission.
Coalescing now requires the same enrollment ID and identity mode within the existing
owner/note boundary, preserving paused unsent tracking from a previous grant when a
fresh explicit Follow creates a new operation. Delivered-digest suppression still
works for the new grant with older unsent tracking present.

Fast evidence: full `npm run check` passed 126 tests / 10 files, local pin checks,
typecheck, lint and build. The final refinement added one same-ID reconnect regression
and repeated relevant checks: 78 tests / 2 files, typecheck, lint and build pass.
Tests restore real persisted queues; they cover unsent and uncertain replay, receipt
recovery after Stop, replacement/revision/mode mismatch, unavailable status and
permission lookup, retry/reconnect, late owner/generation/identity/body changes,
re-follow retention and independent observation/capture. The 100-note budget test
passes with the additional delivery GETs and real status-first fallback responses.
Protocol pins and device-state versions are unchanged. Permission-command receipt
reconciliation and broader status UX remain open; independent review and paired native
qualification are pending. No native app, live vault, installation, distribution or
release run.

## Owner item 41 — permission recovery and visible status (2026-11-28)

Implemented Producer reconciliation items 3–4. Individual Follow, stable-identity
transition, explicit Stop and bulk approval use the same permission-command recovery
owner. The exact pending command is replayed and a valid historical receipt is
recorded in the existing FollowStore before the current enrollment GET. The receipt
cannot authorize observation on its own. Current approval, connection session, local
generation and file identity must still match. A stopped/superseded or changed grant
remains inactive without adopting a replacement. A failed current query retains the
acknowledged historical record; a failed permission command retains the pending
intent. A confirmed absence after an uncertain Stop is shown separately from the
unconfirmed command outcome. Explicit Stop no longer silently removes unsent queue
tracking. Sent tracking remains receipt-first and immutable.

The existing Follow modal opens with metadata-only permission status; saved Markdown
is read only after explicit **Preview saved note** and checked again on fresh approval.
Recover/discard pending permission tracking is explicit, including same-owner pending
commands. **Verify approved permission and resume** checks the existing approval and
local identity without creating a grant. **Refresh follow permission** is read-only
in Follow and note status. Session-local current status is exact-grant/context-bound
and shared with the matching queue row; it is retired on reconnect. A stopped old
approval is retained even when an explicitly different-note capture proceeds after
verified absence and all pending tracking has been resolved.

Fast evidence: full `npm run check` passed 140 tests / 11 files, local pin checks,
typecheck, lint and build. Final targeted refinement passed 69 follow/modal tests,
typecheck, lint and build. Tests restore permission intent from disk,
recover historical Follow and identity receipts after Stop/replacement, distinguish
unconfirmed Stop from current absence, exercise unavailable/refused lookup and later
retry, generation fences, explicit fresh approval and read-only UI actions. No
protocol/schema/device-state format change. Native/paired acceptance and independent
review remain pending. No live apps or vaults, installation, distribution or release.

## Owner item 41 — queue status layout (2026-11-29)

The before-commit paired native run on desktop 58cdad3 and plugin de4e612
reached actual Stop, SCOPE_DENIED and the status-first Retry pause, then
timed out awaiting a visible delivery-queue description. A bounded synthetic
Setting DOM probe using the installed Obsidian 1.13.4 CSS reproduced a
zero-width description at both 1280×1024 and 360×900. Stacked entry info and
wrapping action controls restored positive description widths and visible
status without changing the queue state or retry semantics. The modal's
render regression verifies the layout and the exact old operation's action
labels across rerender. Actual native before-commit acceptance of the new
artifact remains pending. The previously accepted after-commit branch stays
bound to its original artifact and evidence.

## T150 private install guide alignment (2026-11-29)

The owner selected private/manual distribution; T152 public listing is deferred.
README and INSTALL_PRIVATE now distinguish the existing private installable ZIP
from its immutable protocol/peer metadata and the private E2E-only management
window. They document verified archive intake, ordinary integration and plugin
commands, 401 and unknown-outcome queue recovery, consent/identity protection,
and local disable/uninstall retention.

The unchanged ZIP remains package commit `24bf8d41f2cb6f748b88ba0a9da866037dfcf217`,
implementation `5865e4b3ed50170280b2be7db12e3789547c3ada`, paired Memoro source
`ede9d58984a27c65d0df9bb86f2d8c2bd504f82e` and immutable v1 contract
`bb6a55e1f604d499fd954a948b13cb921c448ec6`. SHA-256
`6118120c87a19b62749e86275d8e867432db8d0e9be8a912b8756230490816b4`.
The guide is a docs-only companion to this archive; the archive's embedded
documentation and package metadata remain historical immutable bytes.
No new candidate was built. T150 editorial/static checks are recorded in the
review evidence directory; independent review and T151 clean-vault install,
upgrade, recovery and uninstall rehearsal remain outstanding. No native run,
installation, publication, public license change or owner vault access.

## T148 delivery queue keyboard focus (2026-11-29)

The previously corrected 24bf8d4 package's actual pending-Stop queue has
visible, non-clipped status, but its full-content rerender removes the
currently focused Retry button and the opener captured by a nested discard
confirmation. A browserless real DOM regeneration probe reproduced both
detached-node cases; the installed Obsidian 1.13.4 Modal implementation only
restores a still-connected prior focus element.

The local correction restores focus only from the previously focused queue
action to the same command/action after render (safe Export fallback when that
action disappears), associates controls with their note and current status,
and restores the current opener on nested close without stealing focus from
an open child. Keep tracking remains first/safe. Discard confirmation now
retires on close and prevents duplicate or late approval; no queue ownership,
delivery/receipt semantics or persisted format changed. Focused modal, outbox,
connection and disconnect tests 55/55, typecheck, scoped lint, build and real
browserless DOM counterexample/correction passed. Browserless host focus is
modeled; physical keyboard, theme, narrow geometry and installed-host focus
remain T148 native qualification. No new ZIP, repin or native launch.

## T149 local keyboard candidate preparation (2026-11-29)

The T148 keyboard implementation is 4bafe389635bbc33645c796581d5d9de28796e7d.
A separate metadata/docs commit identifies it without moving the immutable
protocol v1 or Memoro peer, version 0.2.0 or minimum Obsidian 1.13.4. The
installation guide verifies the matching separately delivered checksum manifest
and candidate metadata; no ZIP embeds its own hash. Earlier native before- and
after-commit Stop evidence on desktop E2E 58cdad3 remains bound to original
package source 24bf8d4 and its earlier ZIP. The new keyboard source has focused
tests and browserless DOM proof. Actual installed-host keyboard, light/dark,
narrow, private manual and packaged pair gates remain pending. Local candidate
hashes and reproducibility evidence are kept with the separately delivered
archive/manifest, not asserted by an embedded self-referential digest. No
release, installation, version or protocol change.

## T148 narrow discard confirmation (2026-11-29)

The actual private keyboard run on package 4ca198b (ZIP SHA-256
eb2fea29f0cd8c45ac42a4aa50b3d5c605e21147d08aecbdb92c364d86667570)
and Desktop E2E 58cdad3 passed all six keyboard/status/focus observations,
normal closure and the stopped-A/independent-B receipt and SQLite oracle.
The 392×896 dark discard confirmation screenshot nevertheless revealed a
horizontal scrollbar and a clipped destructive control. That evidence stays
bound to the original package.

The discard confirmation now allows its two ordinary host Setting buttons to
wrap within the available row, with space for focus rings and wrapping text.
Keep tracking remains first and safe; the explicit warning action and existing
current-opener restoration, pending identity and receipt semantics are unchanged.
Focused tests cover the applied layout and the existing cancellation/approval
paths. Actual installed-host geometry and keyboard qualification of this new
package require the targeted fresh-vault rerun; no earlier artifact's evidence
is inherited as a pass. T147 scale, wider T148 compatibility and learner
acceptance, T151 manual rehearsal and packaged pair acceptance remain separate.

## T150 manual installation and update guidance (2026-12-08)

The private guide now reads the paired source/version from verified candidate
metadata, describes ordinary global Sources separately from development-gated
contextual acquisition and progressive review, and gives the correct parent
directory for archive extraction. A closed-instance same-version update/reinstall
procedure preserves private state, original identifiers and sent/uncertain
tracking and explains offline receipt display and deliberate rollback. Developer
state-format details remain in the source repository; the installed guide is
self-contained for the maintenance route.

The candidate packager rewrites only checkout-relative README entry points for
the existing archive layout and rejects dangling packaged relative links. No
runtime, protocol, device-state format, version, release-pair metadata or archive
member layout changes. Native upgrade, learner and paired-package acceptance
remain separate.
