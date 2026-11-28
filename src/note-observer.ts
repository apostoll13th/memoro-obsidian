import { randomUUID } from 'node:crypto';
import { RequestDeferred, type ConnectionController, type ConnectionState } from './connection';
import type { FollowRecord, FollowStore } from './follow-store';
import { obsidianEnrollmentCommandSchema, type ObsidianEnrollmentCommand } from './obsidian-enrollment';
import type { ObservationVerification, OutboxWorker } from './outbox-worker';
import { obsidianCommandSchema, type ObsidianCommand } from './protocol-v1';

export interface ObservationReader {
  /** Current-session identity/complete uniqueness proof, never a path-only guess. */
  permitted(record: FollowRecord): boolean;
  read(record: FollowRecord): Promise<{ text: string; path: string; title: string }>;
}
interface PermissionCheck {
  message: string;
  active: boolean;
  current(): boolean;
}
interface PermissionMessage {
  owner: ConnectionState;
  context: string;
  message: string;
  active: boolean;
  grant: Pick<FollowRecord, 'enrollment' | 'connectionId'> | undefined;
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
  private readonly permissionMessages = new Map<string, PermissionMessage>();
  private readonly resolvingPermissions = new Set<string>();
  private readonly unsubscribe: () => void;
  private readonly unsubscribeQueue: () => void;
  constructor(private readonly follows: FollowStore, private readonly connection: ConnectionController,
    private readonly outbox: OutboxWorker, private readonly reader: ObservationReader, private readonly debounceMs = 750) {
    this.outbox.setObservationAdmission(command => !!this.approvedObservation(command), command => this.verifyObservation(command),
      command => this.observationPermissionMessage(command));
    this.unsubscribe = connection.subscribe(state => {
      if (state.phase === 'connected') { this.messages.clear(); this.permissionMessages.clear(); this.reconcile(); }
    });
    this.unsubscribeQueue = outbox.subscribe(() => { if (this.dirty.size) this.schedule(); });
  }
  state(noteId: string): string {
    const context = this.noteContext(noteId);
    const permission = this.permissionMessages.get(noteId);
    const verifiedMessage = permission?.owner === this.connection.state && permission.context === JSON.stringify(context) ? permission.message : undefined;
    if (!context.record && !context.pending.length && !verifiedMessage) return 'No saved follow approval.';
    const pending = context.pending.length ? 'Pending permission command outcome unconfirmed. ' : '';
    if (verifiedMessage && permission?.active && context.record && (!this.permitted(context.record) || !this.reader.permitted(context.record)))
      return pending + verifiedMessage + ' Local observation paused until the note identity and permission tracking are confirmed.';
    return pending + (this.connection.state.phase !== 'connected' ? 'Paused: reconnect to verify follow permission.'
      : verifiedMessage ?? this.messages.get(noteId) ?? (context.record ? 'Waiting to verify follow permission.' : 'No saved follow approval.'));
  }
  private noteContext(noteId: string) {
    const record = this.follows.list().find(item => item.enrollment.noteId === noteId);
    const pending = this.follows.pending().filter(item => item.command.operation === 'follow'
      ? item.command.noteId === noteId : item.command.enrollmentId === record?.enrollment.id);
    return { record, pending };
  }
  private rememberPermission(noteId: string, message: string, active = false,
    grant: PermissionMessage['grant'] = this.noteContext(noteId).record): void {
    this.permissionMessages.set(noteId, { owner: this.connection.state, context: JSON.stringify(this.noteContext(noteId)), message, active, grant });
  }
  private observationPermissionMessage(command: Extract<ObsidianCommand, { operation: 'observe_note' }>): string | undefined {
    const status = this.permissionMessages.get(command.origin.noteId);
    const grant = status?.grant;
    if (!status || status.active || !grant || status.owner !== this.connection.state ||
      status.context !== JSON.stringify(this.noteContext(command.origin.noteId))) return undefined;
    if (grant.connectionId === command.connectionId && grant.enrollment.workspaceEpoch === command.workspaceEpoch &&
      grant.enrollment.vaultId === command.origin.vaultId && grant.enrollment.id === command.enrollmentId &&
      grant.enrollment.identityMode === command.origin.identityMode) return status.message;
    return undefined;
  }
  /** Metadata-only status. No observation scheduling, content read or permission command. */
  async refreshPermission(noteId: string): Promise<string> {
    const { record, pending } = this.noteContext(noteId);
    const owner = pending[0]?.command ?? (record && { connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch });
    if (!owner) return this.state(noteId);
    const checked = await this.checkPermission(noteId, owner, record?.enrollment);
    if (checked.current()) return this.state(noteId);
    return (this.noteContext(noteId).pending.length ? 'Pending permission command outcome unconfirmed. ' : '') + checked.message;
  }
  async verifyApprovedPermission(noteId: string): Promise<PermissionCheck> {
    const { record, pending } = this.noteContext(noteId);
    if (!record || pending.length) return { message: 'Resolve pending permission tracking or approve Follow first.', active: false, current: () => false };
    return this.checkPermission(noteId, { connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch }, record.enrollment);
  }
  /** A command receipt records its historical result; only a fresh matching GET can resume following. */
  async resolvePermission(command: ObsidianEnrollmentCommand, noteId: string, identityCurrent: () => boolean): Promise<{ message: string; canActivate(): boolean }> {
    const context = this.noteContext(noteId);
    const pending = context.pending.find(item => item.command.commandId === command.commandId);
    if (!pending || JSON.stringify(pending.command) !== JSON.stringify(obsidianEnrollmentCommandSchema.parse(command)) || this.resolvingPermissions.has(noteId)) throw new Error('Permission tracking changed. Reopen Follow.');
    const owner = this.connection.state;
    const generation = this.generation;
    const approval = JSON.stringify(context.record && { connectionId: context.record.connectionId, enrollment: context.record.enrollment });
    const commands = JSON.stringify(context.pending.map(item => item.command));
    this.resolvingPermissions.add(noteId);
    try {
      let receipt: FollowRecord['enrollment'];
      try { receipt = await this.connection.changeEnrollment(pending.command); }
      catch {
        const message = await this.refreshPermission(noteId);
        return { message, canActivate: () => false };
      }
      const latest = this.noteContext(noteId);
      if (this.retired || !this.follows.available() || receipt.noteId !== noteId ||
        JSON.stringify(latest.record && { connectionId: latest.record.connectionId, enrollment: latest.record.enrollment }) !== approval ||
        JSON.stringify(latest.pending.map(item => item.command)) !== commands)
        throw new Error('Permission receipt arrived after local tracking changed. Resolve the pending command explicitly.');
      if (command.operation === 'unfollow' ? receipt.lifecycle !== 'revoked' : receipt.lifecycle !== 'active' || receipt.identityMode !== command.identityMode)
        throw new Error('Permission receipt does not match the saved command.');
      this.follows.confirm(command.commandId, receipt);
      const checked = await this.checkPermission(noteId, command, receipt, 'Permission command receipt recorded. ');
      return { message: checked.message, canActivate: () => checked.active && checked.current() && owner === this.connection.state &&
        generation === this.generation && identityCurrent() };
    } finally { this.resolvingPermissions.delete(noteId); }
  }
  private async checkPermission(noteId: string, approvedOwner: { connectionId: string; workspaceEpoch: string },
    expected?: FollowRecord['enrollment'], prefix = ''): Promise<PermissionCheck> {
    const owner = this.connection.state; const generation = this.generation;
    const context = JSON.stringify(this.noteContext(noteId));
    const current = () => !this.retired && this.follows.available() && owner === this.connection.state && generation === this.generation &&
      context === JSON.stringify(this.noteContext(noteId));
    let message = 'Current follow permission could not be verified. Reconnect or refresh to retry.';
    let active = false;
    if (owner.phase === 'connected' && owner.connectionId === approvedOwner.connectionId && owner.workspaceEpoch === approvedOwner.workspaceEpoch) {
      try {
        const remote = await this.connection.enrollment(noteId);
        if (!remote) message = 'No active follow permission in Memoro. Saved material is retained.';
        else if (remote.lifecycle !== 'active') throw new Error('Invalid active enrollment response.');
        else if (!expected || remote.id !== expected.id || expected.lifecycle !== 'active') message = 'Memoro has a different active permission. Approve Follow explicitly to use it.';
        else if (enrollmentMismatch(expected, remote)) message = 'Follow permission changed in Memoro. Confirm identity and Follow again.';
        else { message = 'Follow permission currently active in Memoro.'; active = true; }
      } catch { /* Current permission remains unknown. */ }
    }
    if (!current()) return { message: prefix + 'Current follow permission unverified because the connection or note changed. Refresh to retry.', active: false, current };
    message = prefix + message;
    this.rememberPermission(noteId, message, active, expected && { enrollment: expected, connectionId: approvedOwner.connectionId });
    return { message, active, current };
  }
  changed(noteId: string): void { this.generation++; this.dirty.add(noteId); this.schedule(); }
  reconcile(): void { for (const record of this.follows.list()) this.dirty.add(record.enrollment.noteId); this.schedule(); }
  dispose(): void { this.retired = true; this.generation++; clearTimeout(this.timer); this.unsubscribe(); this.unsubscribeQueue(); this.follows.close(); }
  private permitted(record: FollowRecord): boolean {
    return !this.retired && this.follows.available() && this.connection.state.phase === 'connected' &&
      record.enrollment.lifecycle === 'active' && record.connectionId === this.connection.state.connectionId &&
      record.enrollment.workspaceEpoch === this.connection.state.workspaceEpoch &&
      !this.resolvingPermissions.has(record.enrollment.noteId) && this.noteContext(record.enrollment.noteId).pending.length === 0;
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
      if (mismatch === 'stopped') {
        if (current()) this.rememberPermission(command.origin.noteId, 'Follow permission stopped or superseded in Memoro. Approve Follow again to resume.');
        return { current, pause: 'Follow permission stopped or superseded in Memoro. Keep, export or discard this saved operation.' };
      }
      if (mismatch === 'changed') {
        if (current()) this.rememberPermission(command.origin.noteId, 'Follow permission changed. Confirm note identity and Follow again.');
        return { current, pause: 'Follow permission changed. Confirm note identity before retrying.' };
      }
      if (current()) this.rememberPermission(command.origin.noteId, 'Follow permission currently active in Memoro.', true);
      return { current };
    } catch (error) {
      if (error instanceof RequestDeferred) throw error;
      if (current()) this.rememberPermission(command.origin.noteId, 'Follow permission could not be verified. Retry when Memoro is available.');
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
            this.rememberPermission(noteId, mismatch === 'stopped'
              ? 'Paused: follow permission stopped or superseded in Memoro. Approve Follow again to resume.'
              : 'Paused: follow permission changed. Confirm note identity and Follow again.');
            this.dirty.delete(noteId); continue;
          }
          this.rememberPermission(noteId, 'Follow permission currently active in Memoro.', true);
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
          if (!verified && !(error instanceof RequestDeferred) && session === this.connection.state)
            this.rememberPermission(noteId, 'Paused: follow permission could not be verified. Retry when Memoro is available.');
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
