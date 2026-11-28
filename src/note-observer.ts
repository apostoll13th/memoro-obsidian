import { randomUUID } from 'node:crypto';
import { RequestDeferred, type ConnectionController, type ConnectionState } from './connection';
import type { FollowRecord, FollowStore } from './follow-store';
import type { ObservationVerification, OutboxWorker } from './outbox-worker';
import { obsidianCommandSchema, type ObsidianCommand } from './protocol-v1';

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
    this.outbox.setObservationAdmission(command => !!this.approvedObservation(command), command => this.verifyObservation(command));
    this.unsubscribe = connection.subscribe(state => {
      if (state.phase === 'connected') { this.messages.clear(); this.reconcile(); }
    });
    this.unsubscribeQueue = outbox.subscribe(() => { if (this.dirty.size) this.schedule(); });
  }
  state(noteId: string): string {
    return this.connection.state.phase !== 'connected' ? 'Paused: reconnect to verify follow permission.'
      : this.messages.get(noteId) ?? 'Waiting for saved changes';
  }
  changed(noteId: string): void { this.generation++; this.dirty.add(noteId); this.schedule(); }
  reconcile(): void { for (const record of this.follows.list()) this.dirty.add(record.enrollment.noteId); this.schedule(); }
  dispose(): void { this.retired = true; this.generation++; clearTimeout(this.timer); this.unsubscribe(); this.unsubscribeQueue(); this.follows.close(); }
  private permitted(record: FollowRecord): boolean {
    return !this.retired && this.follows.available() && this.connection.state.phase === 'connected' &&
      record.enrollment.lifecycle === 'active' && record.connectionId === this.connection.state.connectionId &&
      record.enrollment.workspaceEpoch === this.connection.state.workspaceEpoch &&
      !this.follows.pending().some(item => item.command.operation !== 'follow' && item.command.enrollmentId === record.enrollment.id);
  }
  private current(record: FollowRecord, owner: ConnectionState, generation: number): boolean {
    const latest = this.follows.list().find(item => item.enrollment.noteId === record.enrollment.noteId);
    return !this.retired && owner === this.connection.state && generation === this.generation &&
      !!latest && latest.connectionId === record.connectionId && latest.path === record.path &&
      matchesEnrollment(record.enrollment, latest.enrollment) && this.permitted(latest) && this.reader.permitted(latest);
  }
  private approvedObservation(command: Extract<ObsidianCommand, { operation: 'observe_note' }>): FollowRecord | undefined {
    const record = this.follows.list().find(item => item.enrollment.noteId === command.origin.noteId);
    if (record && record.connectionId === command.connectionId && record.enrollment.id === command.enrollmentId &&
      record.enrollment.vaultId === command.origin.vaultId && record.enrollment.workspaceEpoch === command.workspaceEpoch &&
      record.enrollment.identityMode === command.origin.identityMode && this.permitted(record) && this.reader.permitted(record)) return record;
    return undefined;
  }
  private async verifyObservation(command: Extract<ObsidianCommand, { operation: 'observe_note' }>): Promise<ObservationVerification> {
    const record = this.approvedObservation(command);
    if (!record) return { current: () => false };
    const owner = this.connection.state;
    const generation = this.generation;
    const current = () => this.current(record, owner, generation);
    try {
      const active = await this.connection.enrollment(command.origin.noteId);
      const mismatch = enrollmentMismatch(record.enrollment, active);
      if (mismatch === 'stopped') return { current, pause: 'Follow permission stopped or superseded in Memoro. Keep, export or discard this saved operation.' };
      if (mismatch === 'changed') return { current, pause: 'Follow permission changed. Confirm note identity before retrying.' };
      return { current };
    } catch (error) {
      if (error instanceof RequestDeferred) throw error;
      return { current, pause: 'Follow permission could not be verified. Retry when Memoro is available.' };
    }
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
        if (this.retired || this.connection.state.phase !== 'connected') return;
        if (index > 0 && index % 20 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        const noteId = records[index]!.enrollment.noteId;
        if (!this.dirty.has(noteId)) continue;
        const record = this.follows.list().find(item => item.enrollment.noteId === noteId);
        if (!record) { this.dirty.delete(noteId); continue; }
        if (!this.permitted(record) || !this.reader.permitted(record)) {
          this.messages.set(noteId, 'Paused: confirm note identity and connection before resuming.'); this.dirty.delete(noteId); continue;
        }
        let pending = this.outbox.store.list().filter(item => !item.receipt && item.command.origin.noteId === noteId);
        if (pending.some(item => item.sent || item.command.operation === 'capture_selection')) {
          this.messages.set(noteId, 'Waiting for the previous note operation.'); continue;
        }
        const generation = this.generation;
        const session = this.connection.state;
        let verified = false;
        try {
          const active = await withinPass(() => this.connection.enrollment(noteId), started);
          if (!this.current(record, session, generation)) continue;
          const mismatch = enrollmentMismatch(record.enrollment, active);
          if (mismatch) {
            this.messages.set(noteId, mismatch === 'stopped'
              ? 'Paused: follow permission stopped or superseded in Memoro. Approve Follow again to resume.'
              : 'Paused: follow permission changed. Confirm note identity and Follow again.');
            this.dirty.delete(noteId); continue;
          }
          pending = this.outbox.store.list().filter(item => !item.receipt && item.command.origin.noteId === noteId);
          if (pending.some(item => item.sent || item.command.operation === 'capture_selection')) {
            this.messages.set(noteId, 'Waiting for the previous note operation.'); continue;
          }
          if (Date.now() - started >= 10000) break;
          verified = true;
          const snapshot = await withinPass(() => this.reader.read(record), started);
          if (!this.current(record, session, generation)) continue;
          const origin = { vaultId: record.enrollment.vaultId, noteId, identityMode: record.enrollment.identityMode,
            title: snapshot.title, pathHint: snapshot.path };
          const pendingCurrentGrant = pending.some(item => item.command.operation === 'observe_note' &&
            item.command.connectionId === record.connectionId && item.command.workspaceEpoch === record.enrollment.workspaceEpoch &&
            item.command.enrollmentId === record.enrollment.id && item.command.origin.identityMode === record.enrollment.identityMode);
          if (!pendingCurrentGrant && this.outbox.store.hasDeliveredObservation({
            connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch,
            enrollmentId: record.enrollment.id, origin, snapshot: snapshot.text,
          })) { this.dirty.delete(noteId); this.messages.set(noteId, 'Saved in Memoro'); continue; }
          const owner = this.outbox.store.savedOwner();
          if (!owner || owner.connectionId !== record.connectionId || owner.workspaceEpoch !== record.enrollment.workspaceEpoch) throw new Error('Reconnect to the approved workspace.');
          if (Date.now() - started >= 10000) break;
          // Never adopt a remote head to resolve a failed sent intent. Pending work above
          // must be reconciled first; base conflicts stay visible in the delivery queue.
          const head = await withinPass(() => this.connection.originHead(noteId), started);
          if (!this.current(record, session, generation)) continue;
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
          if (this.retired || generation !== this.generation) continue;
          if (session !== this.connection.state && this.connection.state.phase === 'connected') continue;
          this.messages.set(noteId, !verified && !(error instanceof RequestDeferred)
            ? 'Paused: follow permission could not be verified. Retry when Memoro is available.'
            : error instanceof Error ? error.message : 'Note unavailable');
          if (error instanceof RequestDeferred) {
            this.retryNotBefore = performance.now() + error.retryAfterMs;
            this.rerun = true;
            break;
          }
          if (verified && session === this.connection.state) this.dirty.delete(noteId);
        }
      }
    } finally { this.running = false; if (this.dirty.size && (this.rerun || Date.now() - started >= 10000)) this.schedule(); }
  }
}

function matchesEnrollment(approved: FollowRecord['enrollment'], active: FollowRecord['enrollment']): boolean {
  return active.lifecycle === 'active' && approved.id === active.id && approved.vaultId === active.vaultId &&
    approved.noteId === active.noteId && approved.workspaceEpoch === active.workspaceEpoch &&
    approved.revision === active.revision && approved.identityMode === active.identityMode;
}

function enrollmentMismatch(approved: FollowRecord['enrollment'], active: FollowRecord['enrollment'] | null): 'stopped' | 'changed' | undefined {
  if (active && active.lifecycle !== 'active') throw new Error('Invalid active enrollment response.');
  if (!active || active.id !== approved.id) return 'stopped';
  if (!matchesEnrollment(approved, active)) return 'changed';
  return undefined;
}

async function withinPass<T>(work: () => Promise<T>, started: number): Promise<T> {
  const remaining = 10000 - (Date.now() - started);
  if (remaining <= 0) throw new Error('Reconciliation time budget reached.');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work(), new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Note read exceeded the reconciliation time budget.')), remaining);
  })]); } finally { clearTimeout(timer); }
}
