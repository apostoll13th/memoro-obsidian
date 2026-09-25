import { randomUUID } from 'node:crypto';
import { RequestDeferred, type ConnectionController } from './connection';
import type { FollowRecord, FollowStore } from './follow-store';
import type { OutboxWorker } from './outbox-worker';
import { obsidianCommandSchema } from './protocol-v1';

export interface ObservationReader {
  /** Current-session identity/complete uniqueness proof, never a path-only guess. */
  permitted(record: FollowRecord): boolean;
  read(record: FollowRecord): Promise<{ text: string; path: string; title: string }>;
}
/** Bounded producer. Learning documents and acceptance are deliberately not writable. */
export class NoteObserver {
  private retired = false;
  private running = false;
  private generation = 0;
  private rerun = false;
  private retryNotBefore = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly dirty = new Set<string>();
  private readonly messages = new Map<string, string>();
  private readonly unsubscribe: () => void;
  private readonly unsubscribeQueue: () => void;
  constructor(private readonly follows: FollowStore, private readonly connection: ConnectionController,
    private readonly outbox: OutboxWorker, private readonly reader: ObservationReader, private readonly debounceMs = 750) {
    this.outbox.setObservationAdmission(command => {
      const record = this.follows.list().find(item => item.enrollment.id === command.enrollmentId);
      return !!record && this.permitted(record) && this.reader.permitted(record);
    });
    this.unsubscribe = connection.subscribe(state => { if (state.phase === 'connected') this.reconcile(); });
    this.unsubscribeQueue = outbox.subscribe(() => { if (this.dirty.size) this.schedule(); });
  }
  state(noteId: string): string { return this.messages.get(noteId) ?? 'Waiting for saved changes'; }
  changed(noteId: string): void { this.generation++; this.dirty.add(noteId); this.schedule(); }
  reconcile(): void { for (const record of this.follows.list()) this.dirty.add(record.enrollment.noteId); this.schedule(); }
  dispose(): void { this.retired = true; this.generation++; clearTimeout(this.timer); this.unsubscribe(); this.unsubscribeQueue(); this.follows.close(); }
  private permitted(record: FollowRecord): boolean {
    return this.follows.available() && record.enrollment.lifecycle === 'active' && record.connectionId === this.connection.state.connectionId &&
      record.enrollment.workspaceEpoch === this.connection.state.workspaceEpoch &&
      !this.follows.pending().some(item => item.command.operation !== 'follow' && item.command.enrollmentId === record.enrollment.id);
  }
  private schedule(): void {
    if (this.running) { this.rerun = true; return; }
    if (this.retired || this.timer || this.connection.state.phase !== 'connected') return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, Math.max(this.debounceMs, this.retryNotBefore - performance.now()));
  }
  async flush(): Promise<void> {
    if (this.retired || this.running || this.connection.state.phase !== 'connected') return;
    this.running = true; this.rerun = false;
    const started = Date.now();
    try {
      const records = this.follows.list();
      for (let index = 0; index < records.length && Date.now() - started < 10000; index++) {
        if (this.retired) return;
        if (index > 0 && index % 20 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        const record = records[index]!; const noteId = record.enrollment.noteId;
        if (!this.dirty.has(noteId)) continue;
        if (!this.permitted(record) || !this.reader.permitted(record)) {
          this.messages.set(noteId, 'Paused: confirm note identity and connection before resuming.'); this.dirty.delete(noteId); continue;
        }
        const pending = this.outbox.store.list().filter(item => !item.receipt && item.command.origin.noteId === noteId);
        if (pending.some(item => item.sent || item.command.operation === 'capture_selection')) {
          this.messages.set(noteId, 'Waiting for the previous note operation.'); continue;
        }
        const generation = this.generation;
        try {
          const snapshot = await withinPass(this.reader.read(record), started);
          if (this.retired || generation !== this.generation || !this.permitted(record) || !this.reader.permitted(record)) continue;
          const origin = { vaultId: record.enrollment.vaultId, noteId, identityMode: record.enrollment.identityMode,
            title: snapshot.title, pathHint: snapshot.path };
          if (pending.length === 0 && this.outbox.store.hasDeliveredObservation({
            connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch,
            enrollmentId: record.enrollment.id, origin, snapshot: snapshot.text,
          })) { this.dirty.delete(noteId); this.messages.set(noteId, 'Saved in Memoro'); continue; }
          const owner = this.outbox.store.savedOwner();
          if (!owner || owner.connectionId !== record.connectionId || owner.workspaceEpoch !== record.enrollment.workspaceEpoch) throw new Error('Reconnect to the approved workspace.');
          // Never adopt a remote head to resolve a failed sent intent. Pending work above
          // must be reconciled first; base conflicts stay visible in the delivery queue.
          const head = await withinPass(this.connection.originHead(noteId), started);
          if (this.retired || generation !== this.generation || !this.permitted(record) || !this.reader.permitted(record)) continue;
          if (head?.lifecycle === 'archived') throw new Error('Source is archived.');
          const command = obsidianCommandSchema.parse({ protocolVersion: 1, operation: 'observe_note', commandId: randomUUID(),
            workspaceEpoch: owner.workspaceEpoch, connectionId: owner.connectionId, enrollmentId: record.enrollment.id,
            baseVersionId: head?.sourceVersionId ?? null, snapshot: snapshot.text,
            origin });
          if (command.operation !== 'observe_note') throw new Error('Invalid observation');
          if (this.outbox.store.list().some(item => !item.receipt && item.command.origin.noteId === noteId && item.sent)) continue;
          this.outbox.store.enqueueObservation(command); this.dirty.delete(noteId); this.messages.set(noteId, 'Queued saved Markdown');
          this.outbox.wake();
        } catch (error) {
          this.messages.set(noteId, error instanceof Error ? error.message : 'Note unavailable');
          if (error instanceof RequestDeferred) {
            this.retryNotBefore = performance.now() + error.retryAfterMs;
            this.rerun = true;
            break;
          }
          this.dirty.delete(noteId);
        }
      }
    } finally { this.running = false; if (this.dirty.size && (this.rerun || Date.now() - started >= 10000)) this.schedule(); }
  }
}

async function withinPass<T>(work: Promise<T>, started: number): Promise<T> {
  const remaining = 10000 - (Date.now() - started);
  if (remaining <= 0) throw new Error('Reconciliation time budget reached.');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Note read exceeded the reconciliation time budget.')), remaining);
  })]); } finally { clearTimeout(timer); }
}
