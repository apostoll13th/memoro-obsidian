import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { obsidianCommandSchema, obsidianReceiptSchema, type ObsidianCommand } from './protocol-v1';
import { readPrivateJson, writePrivateJson, assertStateVersion, migratePrivateJson } from './device-state';

const entrySchema = z.strictObject({ command: obsidianCommandSchema, sent: z.boolean(),
  receipt: obsidianReceiptSchema.nullable() });
const ownerSchema = z.strictObject({ connectionId: z.uuid(), workspaceEpoch: z.uuid(), workspaceLabel: z.string().min(1).max(256),
  capabilities: z.array(z.enum(['capture_selection', 'observe_note', 'status'])).max(3),
  grantedScopes: z.array(z.enum(['capture', 'status', 'observe'])).max(3).optional() });
const headSchema = z.strictObject({ connectionId: z.uuid(), workspaceEpoch: z.uuid(), noteId: z.uuid(), sourceVersionId: z.uuid().nullable() });
const deliverySchema = headSchema.extend({ enrollmentId: z.uuid(),
  identityMode: z.enum(['device_registry', 'frontmatter']), digest: z.string().regex(/^[0-9a-f]{64}$/) });
const fileSchema = z.strictObject({ version: z.literal(4), entries: z.array(entrySchema).max(100),
  legacyObservationIds: z.array(z.uuid()).max(100).default([]),
  owner: ownerSchema.nullable().default(null), heads: z.array(headSchema).max(10000).default([]), delivered: z.array(deliverySchema).max(10000).default([]) });
export type OutboxOwner = z.infer<typeof ownerSchema>;
export type OutboxEntry = z.infer<typeof entrySchema>;
export type Receipt = z.infer<typeof obsidianReceiptSchema>;
const MAX_BYTES = 16 * 1024 * 1024;

/** One plugin-load owner; callers must hold the Linux device/vault ownership lease. */
export class OutboxStore {
  private readonly path: string;
  private value: OutboxEntry[];
  private owner: OutboxOwner | null;
  private heads: z.infer<typeof headSchema>[];
  private legacyObservationIds: string[];
  private delivered: z.infer<typeof deliverySchema>[];
  constructor(directory: string, private readonly vaultId: string) {
    this.path = join(directory, `outbox-${z.uuid().parse(vaultId)}.json`);
    const stored = readPrivateJson(this.path, MAX_BYTES);
    assertStateVersion(stored, 'Delivery queue', [1, 2, 3, 4]);
    const legacy = stored !== undefined && (stored as { version: number }).version < 4;
    const parsed = fileSchema.parse(stored === undefined ? { version: 4, entries: [] }
      : legacy ? { ...(stored as object), version: 4 } : stored);
    this.legacyObservationIds = parsed.legacyObservationIds;
    this.value = parsed.entries; this.owner = parsed.owner; this.heads = parsed.heads; this.delivered = parsed.delivered;
    if (new Set(this.heads.map(head => JSON.stringify([head.connectionId, head.workspaceEpoch, head.noteId]))).size !== this.heads.length) throw new Error('Conflicting saved Source heads');
    if (new Set(this.delivered.map(item => JSON.stringify([item.connectionId, item.workspaceEpoch,
      item.noteId, item.enrollmentId, item.identityMode]))).size !== this.delivered.length) {
      throw new Error('Conflicting delivered observation evidence');
    }
    for (const entry of this.value) {
      if (entry.command.origin.vaultId !== vaultId) throw new Error('Outbox vault identity mismatch');
      if (entry.receipt) verifyReceipt(entry.command, entry.receipt);
    }
    if (new Set(this.value.map(entry => entry.command.commandId)).size !== this.value.length) throw new Error('Duplicate outbox identity');
    if (legacy) {
      // Old capture receipts may have poisoned heads. Force one paced reconciliation;
      // preserve all pending/sent bodies and receipts rather than guessing their outcome.
      this.heads = []; this.delivered = [];
      this.legacyObservationIds = this.value.filter(entry => entry.command.operation === 'observe_note').map(entry => entry.command.commandId);
      migratePrivateJson(this.path, stored, { ...parsed, heads: [], delivered: [], legacyObservationIds: this.legacyObservationIds },
        (stored as { version: number }).version);
    }
  }
  hasDeliveredObservation(command: Pick<Extract<ObsidianCommand, { operation: 'observe_note' }>,
    'connectionId' | 'workspaceEpoch' | 'enrollmentId' | 'origin' | 'snapshot'>): boolean {
    return this.delivered.some(item => item.connectionId === command.connectionId
      && item.workspaceEpoch === command.workspaceEpoch && item.noteId === command.origin.noteId
      && item.enrollmentId === command.enrollmentId && item.identityMode === command.origin.identityMode
      && item.digest === observationDigest(command.snapshot, command.origin));
  }
  private updatedDelivery(command: Extract<ObsidianCommand, { operation: 'observe_note' }>, receipt: Receipt) {
    const next = deliverySchema.parse({ connectionId: command.connectionId, workspaceEpoch: command.workspaceEpoch,
      noteId: command.origin.noteId, enrollmentId: command.enrollmentId, identityMode: command.origin.identityMode,
      sourceVersionId: receipt.sourceVersionId, digest: observationDigest(command.snapshot, command.origin) });
    return [...this.delivered.filter(item => item.connectionId !== next.connectionId
      || item.workspaceEpoch !== next.workspaceEpoch || item.noteId !== next.noteId
      || item.enrollmentId !== next.enrollmentId || item.identityMode !== next.identityMode), next].slice(-10000);
  }
  savedOwner(): OutboxOwner | null { return structuredClone(this.owner); }
  rememberOwner(owner: OutboxOwner | null): void {
    const parsed = owner === null ? null : ownerSchema.parse(owner);
    if (JSON.stringify(parsed) !== JSON.stringify(this.owner)) this.save(this.value, parsed);
  }
  rememberedHead(owner: Pick<OutboxOwner, 'connectionId' | 'workspaceEpoch'>, noteId: string): { sourceVersionId: string | null } | undefined {
    const head = this.heads.find(item => item.noteId === noteId && item.connectionId === owner.connectionId && item.workspaceEpoch === owner.workspaceEpoch);
    return head ? { sourceVersionId: head.sourceVersionId } : undefined;
  }
  rememberHead(owner: OutboxOwner, noteId: string, sourceVersionId: string | null): void {
    const next = headSchema.parse({ connectionId: owner.connectionId, workspaceEpoch: owner.workspaceEpoch, noteId, sourceVersionId });
    this.save(this.value, this.owner, this.updatedHeads(next));
  }
  private updatedHeads(next: z.infer<typeof headSchema>) {
    return [...this.heads.filter(head => head.noteId !== next.noteId || head.connectionId !== next.connectionId || head.workspaceEpoch !== next.workspaceEpoch), next].slice(-10000);
  }
  list(): OutboxEntry[] { return structuredClone(this.value); }
  isPending(entry: OutboxEntry): boolean {
    const current = this.value.find(item => item.command.commandId === entry.command.commandId);
    return !!current && !current.receipt && current.sent === entry.sent &&
      JSON.stringify(current.command) === JSON.stringify(entry.command);
  }
  enqueue(input: ObsidianCommand): void {
    if (this.value.length >= 100) throw new Error('Delivery queue is full (100 operations). Clear saved entries or export/discard pending operations first.');
    const command = obsidianCommandSchema.parse(input);
    if (Buffer.byteLength(JSON.stringify(command)) > 2 * 1024 * 1024) throw new Error('Command exceeds the HTTP body limit');
    if (command.origin.vaultId !== this.vaultId) throw new Error('Outbox vault identity mismatch');
    if (this.value.some(entry => entry.command.commandId === command.commandId)) throw new Error('Command already queued');
    // A newly approved null-base capture records known absence, unlike legacy cache loss.
    const known = this.heads.some(head => sameNote(head, command));
    const heads = command.operation === 'capture_selection' && command.baseVersionId === null && !known
      ? this.updatedHeads({ connectionId: command.connectionId, workspaceEpoch: command.workspaceEpoch,
        noteId: command.origin.noteId, sourceVersionId: null }) : this.heads;
    this.save([...this.value, { command, sent: false, receipt: null }], this.owner, heads);
  }
  enqueueObservation(input: Extract<ObsidianCommand, { operation: 'observe_note' }>): void {
    const command = obsidianCommandSchema.parse(input);
    if (command.operation !== 'observe_note' || command.origin.vaultId !== this.vaultId) throw new Error('Invalid observation owner');
    if (Buffer.byteLength(JSON.stringify(command)) > 2 * 1024 * 1024) throw new Error('Command exceeds the HTTP body limit');
    if (this.value.some(entry => entry.command.commandId === command.commandId)) throw new Error('Command already queued');
    const sameNote = (entry: OutboxEntry) => entry.command.connectionId === command.connectionId &&
      entry.command.workspaceEpoch === command.workspaceEpoch && entry.command.origin.noteId === command.origin.noteId;
    if (this.value.some(entry => sameNote(entry) && entry.sent && !entry.receipt)) throw new Error('Resolve the previous note delivery before observing again.');
    // Only unsent observations of the same approved grant can be replaced. Explicit
    // captures, sent bodies and tracking for previous grants remain intact.
    const retained = this.value.filter(entry => !(sameNote(entry) && !entry.sent && entry.command.operation === 'observe_note' &&
      entry.command.enrollmentId === command.enrollmentId && entry.command.origin.identityMode === command.origin.identityMode));
    if (retained.length >= 100) throw new Error('Delivery queue is full (100 operations). Resolve or export pending work before following more changes.');
    this.save([...retained, { command, sent: false, receipt: null }]);
  }
  blockingCapture(entry: OutboxEntry): OutboxEntry | undefined {
    if (entry.sent || entry.command.operation !== 'capture_selection' || entry.command.baseVersionId !== null) return undefined;
    const first = this.value.find(item => item.command.operation === 'capture_selection'
      && item.command.baseVersionId === null && !item.receipt && sameCommandNote(item.command, entry.command));
    return first?.command.commandId !== entry.command.commandId ? first : undefined;
  }
  waitingForFirstCapture(entry: OutboxEntry): boolean {
    return this.blockingCapture(entry) !== undefined;
  }
  bindUnsentCaptureBase(commandId: string, sourceVersionId: string | null): OutboxEntry {
    const entry = this.require(commandId);
    if (entry.sent || entry.receipt || entry.command.operation !== 'capture_selection') throw new Error('Only an unsent capture can resolve its base.');
    if (entry.command.baseVersionId !== null) return structuredClone(entry);
    const command = obsidianCommandSchema.parse({ ...entry.command, baseVersionId: sourceVersionId });
    const next = { ...entry, command };
    const heads = this.updatedHeads({ connectionId: command.connectionId, workspaceEpoch: command.workspaceEpoch,
      noteId: command.origin.noteId, sourceVersionId });
    this.save(this.value.map(item => item.command.commandId === commandId ? next : item), this.owner, heads);
    return structuredClone(next);
  }
  markSent(commandId: string): void {
    if (this.waitingForFirstCapture(this.require(commandId))) throw new Error('Waiting for the first capture receipt before sending this note.');
    this.update(commandId, entry => ({ ...entry, sent: true }));
  }
  acknowledge(commandId: string, receipt: Receipt): void {
    const entry = this.require(commandId);
    verifyReceipt(entry.command, receipt);
    const parsed = obsidianReceiptSchema.parse(receipt);
    let entries = entry.command.operation === 'observe_note'
      ? this.value.filter(item => item.command.commandId !== commandId)
      : this.value.map(item => item.command.commandId === commandId ? { ...item, sent: true, receipt: parsed } : item);
    const delivered = entry.command.operation === 'observe_note' && !this.legacyObservationIds.includes(commandId)
      ? this.updatedDelivery(entry.command, parsed) : this.delivered;
    const note = { noteId: entry.command.origin.noteId,
      connectionId: entry.command.connectionId, workspaceEpoch: entry.command.workspaceEpoch };
    const known = this.heads.find(head => sameNote(head, entry.command));
    const initializes = entry.command.operation === 'capture_selection' && entry.command.baseVersionId === null
      && known?.sourceVersionId === null;
    const heads = entry.command.operation === 'observe_note' || initializes
      ? this.updatedHeads({ ...note, sourceVersionId: parsed.sourceVersionId }) : this.heads;
    if (entry.command.operation === 'capture_selection' && entry.command.baseVersionId === null) {
      // A fresher authoritative head wins over replay of an old initial receipt.
      const base = known?.sourceVersionId ?? (initializes ? parsed.sourceVersionId : undefined);
      if (base !== undefined) entries = entries.map(item => !item.sent && !item.receipt
        && item.command.operation === 'capture_selection' && item.command.baseVersionId === null
        && sameCommandNote(item.command, entry.command)
        ? { ...item, command: { ...item.command, baseVersionId: base } } : item);
    }
    this.save(entries, this.owner, heads, delivered);
  }

  cancelUnsent(commandId: string): void {
    const entry = this.require(commandId);
    if (entry.sent) throw new Error('Already sent: check status or explicitly discard local tracking; remote completion is still possible.');
    this.save(this.value.filter(item => item.command.commandId !== commandId));
  }
  removeAcknowledged(commandId: string): void {
    if (!this.require(commandId).receipt) throw new Error('A matching receipt is required');
    this.save(this.value.filter(item => item.command.commandId !== commandId));
  }
  discardTracking(commandId: string, definitivelyRejected = false): void {
    const entry = this.require(commandId);
    if (!definitivelyRejected && entry.sent && !entry.receipt && entry.command.baseVersionId === null
      && this.value.some(item => this.waitingForFirstCapture(item) && sameCommandNote(item.command, entry.command))) {
      throw new Error('Resolve the first capture or cancel its unsent dependents before discarding tracking.');
    }
    const heads = definitivelyRejected ? this.heads.filter(head => !sameNote(head, entry.command)) : this.heads;
    this.save(this.value.filter(item => item.command.commandId !== commandId), this.owner, heads);
  }
  exportJson(): string { return JSON.stringify({ version: 4, entries: this.value, owner: this.owner, heads: this.heads, delivered: this.delivered, legacyObservationIds: this.legacyObservationIds }, null, 2); }
  private require(id: string): OutboxEntry {
    const entry = this.value.find(item => item.command.commandId === id);
    if (!entry) throw new Error('Queue entry not found');
    return entry;
  }
  private update(id: string, update: (entry: OutboxEntry) => OutboxEntry): void {
    this.require(id);
    this.save(this.value.map(entry => entry.command.commandId === id ? update(entry) : entry));
  }
  private save(entries: OutboxEntry[], owner = this.owner, heads = this.heads, delivered = this.delivered): void {
    this.assertWritable();
    const next = fileSchema.parse({ version: 4, entries, owner, heads, delivered,
      legacyObservationIds: this.legacyObservationIds.filter(id => entries.some(entry => entry.command.commandId === id)) });
    if (Buffer.byteLength(JSON.stringify(next)) > MAX_BYTES) throw new Error('Queue full: export or resolve existing operations first (100 operations / 16 MiB).');
    // Publish memory only after file and directory fsync succeed. On any ambiguous I/O
    // failure retire this owner: it must reopen the authoritative file before retrying.
    try { writePrivateJson(this.path, next); }
    catch { this.failed = true; throw new Error('Queue storage failed. Reload the plugin before further queue changes.'); }
    this.value = next.entries; this.owner = next.owner; this.heads = next.heads; this.delivered = next.delivered; this.legacyObservationIds = next.legacyObservationIds;
  }
  close(): void { this.failed = true; }
  private failed = false;
  assertWritable(): void { if (this.failed) throw new Error('Queue storage failed; reload the plugin.'); }
}
export function verifyReceipt(command: ObsidianCommand, receipt: Receipt): void {
  const parsed = obsidianReceiptSchema.parse(receipt);
  if (parsed.commandId !== command.commandId || parsed.workspaceEpoch !== command.workspaceEpoch) throw new Error('Receipt identity mismatch');
}


export function observationDigest(snapshot: string, origin: { pathHint: string; title: string; identityMode: string }): string {
  return createHash('sha256').update(JSON.stringify([snapshot, origin.pathHint, origin.title, origin.identityMode])).digest('hex');
}

function sameNote(head: { connectionId: string; workspaceEpoch: string; noteId: string }, command: ObsidianCommand): boolean {
  return head.connectionId === command.connectionId && head.workspaceEpoch === command.workspaceEpoch && head.noteId === command.origin.noteId;
}
function sameCommandNote(left: ObsidianCommand, right: ObsidianCommand): boolean {
  return sameNote({ ...left, noteId: left.origin.noteId }, right);
}
