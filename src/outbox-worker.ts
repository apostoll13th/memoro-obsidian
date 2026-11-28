import type { ConnectionController} from './connection';
import { ProtocolFailure, RequestDeferred, TransportFailure } from './connection';
import type { OutboxOwner } from './outbox';
import type { ObsidianCommand } from './protocol-v1';
import type { OutboxStore} from './outbox';
import { type OutboxEntry } from './outbox';

type ObservationCommand = Extract<ObsidianCommand, { operation: 'observe_note' }>;
export interface ObservationVerification {
  current(): boolean;
  pause?: string;
}

export class OutboxWorker {
  private observationAdmission: (command: ObservationCommand) => boolean = () => false;
  private verifyObservation: (command: ObservationCommand) => Promise<ObservationVerification> = async () => ({ current: () => false });
  private observationPermissionMessage: (command: ObservationCommand) => string | undefined = () => undefined;
  setObservationAdmission(check: typeof this.observationAdmission, verify: typeof this.verifyObservation, message: typeof this.observationPermissionMessage): void {
    this.observationAdmission = check; this.verifyObservation = verify; this.observationPermissionMessage = message; this.wake();
  }
  private running = false;
  private storageFailed = false;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly attempts = new Map<string, number>();
  private readonly rejected = new Set<string>();
  private readonly paused = new Set<string>();
  private readonly pausedObservations = new Set<string>();
  private readonly messages = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  constructor(readonly store: OutboxStore, private readonly connection: ConnectionController,
    private readonly delays: readonly number[] = [1000, 2000, 4000]) {
    let previous = connection.state.phase;
    this.unsubscribe = connection.subscribe(state => {
      try {
        if (state.phase === 'connected') {
          for (const id of this.pausedObservations) this.messages.delete(id);
          this.pausedObservations.clear();
          this.store.rememberOwner({ connectionId: state.connectionId!, workspaceEpoch: state.workspaceEpoch!,
            workspaceLabel: state.workspaceLabel!, capabilities: [...state.capabilities ?? []] as OutboxOwner['capabilities'],
            grantedScopes: [...state.grantedScopes ?? ['capture', 'status']] as NonNullable<OutboxOwner['grantedScopes']> });
        } else if (state.phase === 'disconnected' && previous !== 'disconnected') this.store.rememberOwner(null);
      } catch { this.storageFailed = true; }
      previous = state.phase; this.wake(); this.changed();
    });
  }
  enqueue(command: ObsidianCommand): void { this.store.enqueue(command); this.wake(); this.changed(); }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  message(entry: OutboxEntry): string {
    if (entry.receipt) return 'Saved in Memoro';
    const blocker = this.store.blockingCapture(entry);
    if (blocker) return `Waiting for capture ${blocker.command.commandId}: ${this.messages.get(blocker.command.commandId) ?? 'outcome not confirmed'}`;
    if (this.storageFailed) return 'Device storage failed. Reload the plugin before retrying.';
    const owner = this.store.savedOwner();
    if (this.connection.state.phase !== 'connected' && entry.command.workspaceEpoch === owner?.workspaceEpoch && entry.command.connectionId === owner.connectionId) return this.messages.get(entry.command.commandId) ?? (entry.sent
      ? 'Outcome unknown — waiting for reconnection to check the saved command' : 'Waiting for reconnection to the saved workspace');
    if (!this.matches(entry)) return 'Previous workspace or connection — reconnect to the original owner, export or discard tracking';
    if (entry.command.operation === 'observe_note') {
      const permission = this.observationPermissionMessage(entry.command);
      if (permission) return `${entry.sent ? 'Outcome unknown — observation paused' : 'Observation paused'}: ${permission}`;
    }
    if (!entry.sent && entry.command.operation === 'observe_note' && !this.observationAdmission(entry.command) && !this.messages.has(entry.command.commandId))
      return 'Observation paused: confirm note identity and follow permission.';
    return this.messages.get(entry.command.commandId) ?? (entry.sent ? 'Outcome unknown — status check required' : 'Queued');
  }
  openResult(entry: OutboxEntry): Promise<void> { return this.connection.openResult(entry.command); }
  discardTracking(id: string): void {
    this.store.discardTracking(id, this.rejected.has(id));
    this.rejected.delete(id); this.paused.delete(id); this.pausedObservations.delete(id); this.messages.delete(id); this.wake(); this.changed();
  }
  retry(id: string): void { this.rejected.delete(id); this.paused.delete(id);
    if (this.pausedObservations.delete(id)) this.messages.delete(id);
    this.attempts.delete(id);
    if (this.connection.canReconnect) void this.connection.reconnect().then(() => this.wake());
    else this.wake();
  }
  wake(): void {
    if (this.disposed || this.storageFailed || this.running || this.timer || this.connection.state.phase !== 'connected') return;
    const entries = this.store.list();
    for (const id of this.pausedObservations) if (!entries.some(item => item.command.commandId === id && !item.receipt)) {
      this.pausedObservations.delete(id); this.messages.delete(id);
    }
    const entry = entries.find(item => !item.receipt && !this.store.waitingForFirstCapture(item) && !this.paused.has(item.command.commandId) && !this.pausedObservations.has(item.command.commandId) && this.matches(item) &&
      (item.sent || (this.connection.state.capabilities?.includes(item.command.operation) &&
        (item.command.operation !== 'observe_note' || this.observationAdmission(item.command)))));
    if (!entry) { this.changed(); return; }
    this.running = true;
    void this.run(entry);
  }
  private matches(entry: OutboxEntry): boolean {
    return entry.command.workspaceEpoch === this.connection.state.workspaceEpoch &&
      entry.command.connectionId === this.connection.state.connectionId;
  }
  private pauseObservation(entry: OutboxEntry, reason: string): void {
    this.pausedObservations.add(entry.command.commandId);
    this.messages.set(entry.command.commandId, `${entry.sent ? 'Outcome unknown — observation paused' : 'Observation paused'}: ${reason}`);
  }
  async checkStatus(id: string): Promise<void> {
    if (this.disposed || this.running || this.timer) throw new Error('Queue is busy; wait for the current request.');
    const entry = this.store.list().find(item => item.command.commandId === id);
    if (!entry || entry.receipt) return;
    this.running = true;
    try {
      const status = await this.connection.commandStatus(entry.command);
      if (this.disposed || !this.store.isPending(entry)) return;
      if (status.kind === 'committed') this.store.acknowledge(id, status.receipt);
      else if (!this.pausedObservations.has(id)) this.messages.set(id, 'No receipt yet. A previously sent request may still commit; retry preserves its identity.');
    } finally { this.running = false; if (!this.disposed) this.changed(); }
  }
  dispose(): void {
    this.disposed = true; this.unsubscribe(); if (this.timer) clearTimeout(this.timer);
    this.listeners.clear(); this.store.close();
  }
  private async run(entry: OutboxEntry): Promise<void> {
    const id = entry.command.commandId;
    const session = this.connection.state;
    let firstDelivery = false;
    try {
      this.store.assertWritable();
      if (entry.sent) {
        const status = await this.connection.commandStatus(entry.command);
        if (this.disposed || !this.store.isPending(entry)) return;
        if (status.kind === 'committed') { this.store.acknowledge(id, status.receipt); return; }
        if (session !== this.connection.state) return;
      }
      if (!this.connection.state.capabilities?.includes(entry.command.operation)) {
        this.paused.add(id); this.messages.set(id, 'Memoro does not yet support this operation. Check status or retry after upgrading.'); return;
      }
      if (entry.command.operation === 'observe_note') {
        if (!this.observationAdmission(entry.command)) {
          this.pauseObservation(entry, 'Confirm note identity and follow permission.'); return;
        }
        const proof = await this.verifyObservation(entry.command);
        if (this.disposed || !this.store.isPending(entry)) return;
        if (session !== this.connection.state) {
          if (this.connection.state.phase !== 'connected' && this.matches(entry)) this.messages.set(id, entry.sent
            ? 'Outcome unknown — reconnect to check the same saved command before retrying.'
            : 'Observation paused: reconnect to verify follow permission.');
          return;
        }
        if (!proof.current()) return;
        if (proof.pause) { this.pauseObservation(entry, proof.pause); return; }
      }
      // Migration-cleared evidence is not known absence. Resolve a legacy unsent
      // null base against the server; never rewrite an uncertain already-sent body.
      if (!entry.sent && entry.command.operation === 'capture_selection' && entry.command.baseVersionId === null) {
        let known = this.store.rememberedHead(entry.command, entry.command.origin.noteId);
        if (!known) {
          const head = await this.connection.originHead(entry.command.origin.noteId);
          if (this.disposed || !this.matches(entry)) return;
          if (head?.lifecycle === 'archived') throw new ProtocolFailure('ORIGIN_CONFLICT', false);
          known = this.store.rememberedHead(entry.command, entry.command.origin.noteId)
            ?? { sourceVersionId: head?.sourceVersionId ?? null };
        }
        entry = this.store.bindUnsentCaptureBase(id, known.sourceVersionId);
      }
      // Durable uncertainty marker precedes every first POST, even a synchronous failure.
      this.store.markSent(id);
      this.messages.set(id, 'Sending — result not yet confirmed');
      firstDelivery = !entry.sent;
      const delivery = this.connection.deliver(entry.command);
      this.changed();
      const receipt = await delivery;
      if (!this.disposed && this.store.isPending({ ...entry, sent: true })) this.store.acknowledge(id, receipt);
    } catch (error) {
      if (this.disposed) return;
      if (firstDelivery && error instanceof ProtocolFailure && error.receivedResponse && !error.retryable) {
        this.rejected.add(id); this.messages.set(id, error.message); this.paused.add(id);
        return;
      }
      if (error instanceof RequestDeferred) {
        this.messages.set(id, error.message);
        this.timer = setTimeout(() => { this.timer = undefined; this.wake(); }, error.retryAfterMs);
        return;
      }
      if (this.connection.state.phase !== 'connected') {
        this.messages.set(id, error instanceof TransportFailure && error.notSent && !entry.sent
          ? 'No connection; delivery did not start. Reconnect to send the saved command.'
          : 'Outcome unknown — reconnect to check the same saved command before retrying.');
        return;
      }
      const attempt = this.attempts.get(id) ?? 0;
      const delay = this.delays[attempt];
      this.messages.set(id, error instanceof ProtocolFailure ? error.message : 'Outcome uncertain. Check status or retry the same operation.');
      if (!(error instanceof ProtocolFailure && !error.retryable) && delay !== undefined) {
        this.attempts.set(id, attempt + 1);
        this.timer = setTimeout(() => { this.timer = undefined; this.wake(); }, delay);
      } else this.paused.add(id);
    } finally {
      this.running = false;
      if (!this.disposed && !this.store.list().some(item => item.command.commandId === id)) {
        this.attempts.delete(id); this.paused.delete(id); this.pausedObservations.delete(id); this.messages.delete(id);
      }
      if (!this.disposed) { this.changed(); this.wake(); }
    }
  }
  private changed(): void { for (const listener of this.listeners) listener(); }
}
