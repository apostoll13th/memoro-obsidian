# Device state format contract (T185)

Device state is private to this Linux installation, outside the vault. It is not a Memoro
protocol version or Obsidian plugin version. Each file has its own strict version:

| File | Current format | Upgrade |
| --- | --- | --- |
| installation.json | 1 | Unchanged installation UUID |
| vault-<path-hash>.json | 1 active / 2 retired | Explicit move retires the former path |
| outbox-<vault-id>.json | 4 | Reads legacy v1/v2/v3, writes v4 |
| notes-<vault-id>.json | 2 | Reads legacy v1, writes v2 |
| follows-<vault-id>.json | 1 | Unchanged enrollment/pending consent format |

Outbox v2 formalizes the 0.2.0 entries/owner/heads shape, including owner grantedScopes.
Notes v2 formalizes identityMode. Earlier 0.2.0 development builds wrote these extensions
under v1; migration accepts that known shape as well as original v1 defaults. Every
command/receipt/vault/duplicate-identity check runs before migration writes.

The note registry has a dedicated 2,427,152-byte UTF-8 limit: the previous 2 MiB
budget plus 33 bytes of `identityMode` metadata for each of at most 10,000 notes.
Reads, normalized migration output and ordinary writes share this ceiling. A migration
that would exceed it refuses before creating a backup or replacing the authoritative
file. Previously migrated v2 registries within this ceiling can reopen without rewriting
or confirming any identity. Other state files retain their existing limits.

Migration creates a private, durable <file>.v<previous-version>-backup-<uuid> JSON recovery copy before
atomically publishing the new file with fsync. It preserves pending and sent command IDs,
command bodies, receipts and note IDs. T177 deliberately invalidates legacy head/digest caches. It does not grant consent or confirm
a prior-session note. A backup contains original parsed JSON, not necessarily original
whitespace. Failed replacement may leave an extra backup; do not clean these automatically.

Unknown versions or invalid contents are rejected; no empty-state fallback or overwrite
is permitted. Existing v1-only plugin builds reject v2 at their strict version check.
Reinstall a compatible build to access current state. Never change the version number
by hand: fields and semantics may be incompatible.

## Downgrade and recovery

1. Disable the plugin and close other instances using its device state.
2. Copy the entire private installation state directory to a private recovery location.
3. Prefer reinstalling the last compatible build; this preserves current pending work.
4. Restoring a v1 backup is an explicit rollback to the moment before migration, not a
   conversion of newer state. Compare/export newer queued operations first. Lost-response
   operations must be checked in Memoro; restoring old tracking does not undo server work.
5. A matching pre-upgrade snapshot of all affected files is required for a deliberate
   old-build rollback. Do not mix a stale notes file with a newer queue or consent file.
   Current-only approvals/commands cannot safely be reconstructed by editing JSON.
6. Keep the newer-state copy until all operations are reconciled. Delete obsolete
   migration backups explicitly; they may contain private approved note text.

T181 introduced outbox v3 with bounded delivered-observation evidence: connection, epoch,
note, enrollment, identity mode, digest and acknowledged Source version. A digest covers
saved text, title, path and identity mode. Acknowledgement publishes evidence/head and
retires the observation in one atomic file replacement. Explicit capture receipts remain
until cleared; unknown/sent observations are not discarded. The former v3 V1/v2 migration reconstructed
evidence from matching acknowledged observations before retiring those rows, retaining
a v1/v2 backup. Evidence is capped at 10,000 identities; eviction can require a later
safe observation, never suppress an unknown command. V2 is not an extensible unversioned
envelope. API v1 fixtures and pinned protocol files remain
unchanged by T185. Native upgrade/downgrade rehearsal is pending an owner signal.

## Explicit vault move (T184)

Recovery requires an explicit original-not-copy confirmation and the previous absolute
path on this installation. That path must be absent. The destination must have no saved
outbox, note registry or follow state; this operation never merges independent identities.
After local controllers retire and release ownership, both vault leases are acquired and
bindings revalidated. Queue/registry/follow files keep their UUID and bytes unchanged.

Private before-move backups of both bindings precede writes. The old binding becomes a
strict v2 moved tombstone with the approved target path hash, durably, before the target
v1 binding adopts its UUID/endpoint. An interrupted move can resume only at that target.
The former path fails closed even if a directory is recreated there; old v1-only builds
also reject its version. No automatic identity inference, note edits or credential transfer
occurs. Reload the plugin after an attempt, pair again and confirm note identities.

Keep before-move copies for explicit recovery. Do not restore both paths as active or
edit a tombstone version to bypass it. A rollback requires closing all instances and
reconciling current deliveries before restoring one authoritative binding. Native move,
copy and relink validation remains pending an owner signal.


## Capture observation boundary (T177 / ADR-0028)

Outbox v4 retains entry/command/receipt/owner shapes and migrates v1–v3 through a private
backup. It clears heads and delivered evidence, preserving every queued entry, sent flag,
and immutable receipt. Previously confirmed legacy rows may be cleared explicitly to free
capacity; migration never silently discards an unresolved operation.

Capture acknowledgement invalidates only the matching connection/epoch/note head. Its
receipt remains the saved excerpt version; it must not seed an offline base. The next
capture reads the origin endpoint. Offline capture of an existing note without a reliable
head requires reconnect; an explicitly new note identity may still start with a null base.
Observation acknowledgement retains normal atomic head/evidence publication and retirement.

Bounded legacyObservationIds metadata marks pre-upgrade observation commands. Their delayed
receipt may retire delivery uncertainty, but cannot restore delivered-digest evidence and
suppress the required repair observation. A newly created observation establishes evidence;
markers are removed with their queue entries. On reconnect, existing consent/identity checks
and request pacing still apply. Confirmed same-text v4 observations do not repeat on restart.
V4 writes are rejected by older plugins; use the deliberate full-state backup procedure above
for downgrade, preserving and reconciling all newer sent work first. Native rehearsal pending.
