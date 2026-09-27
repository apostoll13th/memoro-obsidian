import { obsidianEnrollmentCommandSchema, obsidianEnrollmentSchema, obsidianEnrollmentReceiptSchema, type ObsidianEnrollmentCommand } from './obsidian-enrollment';
import { z } from 'zod';
import { obsidianNoteViewSchema, obsidianLinkedDocumentsSchema, obsidianStatusResponseSchema, obsidianOriginResponseSchema, obsidianCommandSchema, obsidianCommandStatusSchema, obsidianReceiptSchema, obsidianErrorSchema, type ObsidianCommand, obsidianInfoResponseSchema, obsidianPairResponseSchema, obsidianRevokeResponseSchema } from './protocol-v1';

export interface HttpTransport {
  request(url: string, method: 'GET' | 'POST', body?: unknown, token?: string): Promise<{ status: number; body: unknown }>;
}
export interface ConnectionState {
  readonly phase: 'disconnected' | 'connecting' | 'connected' | 'error';
  readonly message: string;
  readonly endpoint: string;
  readonly workspaceLabel?: string;
  readonly workspaceEpoch?: string;
  readonly connectionId?: string;
  readonly capabilities?: readonly string[];
  readonly grantedScopes?: readonly string[];
}
export function validateEndpoint(input: string): string {
  const value = input.trim().replace(/\/$/, '');
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(value)) throw new Error('Use the local endpoint shown in Memoro.');
  const port = Number(new URL(value).port);
  if (port < 1024 || port > 65535) throw new Error('Invalid local port.');
  return value;
}

/** One plugin-load owner; unresolved old requests cannot transfer credentials to a new owner. */
export class ConnectionController {
  private value: ConnectionState = { phase: 'disconnected', message: 'Disconnected', endpoint: '' };
  private token: string | undefined;
  private generation = 0;
  private disposed = false;
  private admittedRequests: number[] = [];
  private deferredUntil = 0;
  private busyStreak = 0;
  private readonly listeners = new Set<(state: ConnectionState) => void>();
  private readonly cancellations = new Set<() => void>();

  constructor(private readonly transport: HttpTransport, private readonly identity: { installationId: string; vaultId: string },
    private readonly watchdogMs = 7000) {}
  get canReconnect(): boolean { return !this.disposed && this.token !== undefined && this.value.phase === 'error'; }
  async reconnect(): Promise<boolean> {
    if (!this.canReconnect) return false;
    const generation = ++this.generation;
    this.cancelPending();
    this.publish({ ...this.value, phase: 'connecting', message: 'Reconnecting…' });
    try {
      obsidianOriginResponseSchema.parse(await this.request(
        `/v1/origins/${crypto.randomUUID()}?workspaceEpoch=${this.value.workspaceEpoch}`, 'GET', undefined, this.token));
      if (!this.owns(generation)) return false;
      this.publish({ ...this.value, phase: 'connected', message: 'Connected' });
      return true;
    } catch (error) {
      if (this.owns(generation)) this.publish({ ...this.value, phase: 'error',
        message: error instanceof ProtocolFailure && error.code === 'UNAUTHORIZED'
          ? 'Authorization expired or was revoked. Pair again to resume delivery.'
          : error instanceof TransportFailure ? 'Memoro is unavailable. Retry the saved session when it is running.'
            : error instanceof Error ? error.message : 'Reconnect failed. Retry when Memoro is available.' });
      return false;
    }
  }
  get state(): ConnectionState { return this.value; }
  subscribe(listener: (state: ConnectionState) => void): () => void {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener); listener(this.value);
    return () => { this.listeners.delete(listener); };
  }
  async connect(endpointInput: string, codeInput: string, allowObserve = false): Promise<boolean> {
    if (this.disposed || this.value.phase === 'connecting') return false;
    const generation = ++this.generation;
    this.token = undefined;
    try {
      const endpoint = validateEndpoint(endpointInput);
      const code = z.string().regex(/^[a-f0-9]{32}$/).parse(codeInput.trim());
      this.token = undefined;
      this.publish({ phase: 'connecting', message: 'Connecting…', endpoint });
      const info = obsidianInfoResponseSchema.parse(await this.request('/v1/info', 'GET', undefined, undefined));
      if (!this.owns(generation)) return false;
      const paired = obsidianPairResponseSchema.parse(await this.request('/v1/pair', 'POST', {
        protocolVersion: 1, code, installationId: this.identity.installationId,
        vaultId: this.identity.vaultId, requestedScopes: allowObserve ? ['capture', 'status', 'observe'] : ['capture', 'status'],
      }, undefined));
      if (!this.owns(generation)) return false;
      if (paired.workspaceEpoch !== info.workspaceEpoch) throw new Error('Workspace changed during pairing. Reconnect explicitly.');
      this.token = paired.token;
      this.publish({ phase: 'connected', message: 'Connected', endpoint, workspaceLabel: info.workspaceLabel,
        workspaceEpoch: paired.workspaceEpoch, connectionId: paired.connectionId, capabilities: info.capabilities, grantedScopes: paired.grantedScopes });
      return true;
    } catch (error) {
      if (this.owns(generation)) this.publish({ phase: 'error', endpoint: this.value.endpoint,
        message: error instanceof Error && !(error instanceof z.ZodError) ? error.message : 'Invalid endpoint, pairing code or Memoro response.' });
      return false;
    }
  }
  async disconnect(expectedState = this.value): Promise<void> {
    if (this.disposed) return;
    if (this.value !== expectedState) throw new Error('Connection changed. Reopen the disconnect confirmation.');
    const generation = ++this.generation;
    const token = this.token; this.token = undefined;
    this.cancelPending();
    this.publish({ phase: 'disconnected', message: 'Disconnected', endpoint: this.value.endpoint });
    if (!token) {
      this.publish({ ...this.value, message: 'Disconnected locally. No session token is available to confirm revocation; disable integration in Memoro if needed.' });
      return;
    }
    try { obsidianRevokeResponseSchema.parse(await this.request('/v1/revoke', 'POST', {}, token)); }
    catch {
      if (this.owns(generation)) this.publish({ ...this.value,
        message: 'Disconnected locally. Revocation was not confirmed; disable integration in Memoro if needed.' });
    }
  }
  async enrollment(noteId: string) {
    const owner = this.connectedOwner();
    const result = obsidianEnrollmentSchema.nullable().parse(await this.request(
      `/v1/enrollments/${z.uuid().parse(noteId)}?workspaceEpoch=${owner.workspaceEpoch}`, 'GET', undefined, this.token));
    if (!this.owns(owner.generation) || (result && (result.noteId !== noteId || result.vaultId !== this.identity.vaultId || result.workspaceEpoch !== owner.workspaceEpoch))) throw new Error('Enrollment ownership changed.');
    return result;
  }
  async changeEnrollment(input: ObsidianEnrollmentCommand) {
    const command = obsidianEnrollmentCommandSchema.parse(input);
    const owner = this.connectedOwner();
    if (command.connectionId !== owner.connectionId || command.workspaceEpoch !== owner.workspaceEpoch) throw new ProtocolFailure('WORKSPACE_CHANGED', false);
    const result = obsidianEnrollmentReceiptSchema.parse(await this.request('/v1/enrollments/commands', 'POST', command, this.token));
    if (!this.owns(owner.generation) || result.commandId !== command.commandId || result.workspaceEpoch !== owner.workspaceEpoch ||
      result.enrollment.vaultId !== this.identity.vaultId || result.enrollment.workspaceEpoch !== owner.workspaceEpoch) throw new Error('Enrollment receipt ownership changed.');
    return result.enrollment;
  }
  async noteView(noteId: string, afterId?: string) {
    const owner = this.connectedOwner(); const id = z.uuid().parse(noteId);
    const cursor = afterId ? `&afterId=${z.uuid().parse(afterId)}` : '';
    const result = obsidianNoteViewSchema.parse(await this.request(`/v1/notes/${id}/view?workspaceEpoch=${owner.workspaceEpoch}${cursor}`, 'GET', undefined, this.token));
    if (!this.owns(owner.generation) || result.workspaceEpoch !== owner.workspaceEpoch || result.noteId !== id ||
      (result.status && result.status.noteId !== id)) throw new Error('Note view ownership changed.');
    return result;
  }
  async noteStatus(noteId: string) {
    const owner = this.connectedOwner(); const id = z.uuid().parse(noteId);
    const result = obsidianStatusResponseSchema.parse(await this.request('/v1/status', 'POST', {
      protocolVersion: 1, connectionId: owner.connectionId, workspaceEpoch: owner.workspaceEpoch, noteIds: [id],
    }, this.token));
    if (!this.owns(owner.generation) || result.workspaceEpoch !== owner.workspaceEpoch || result.items.some(item => item.noteId !== id)) throw new Error('Note status ownership changed. Refresh explicitly.');
    return result.items[0] ?? null;
  }
  async linkedDocuments(noteId: string, afterId?: string) {
    const owner = this.connectedOwner(); const id = z.uuid().parse(noteId);
    const cursor = afterId ? `&afterId=${z.uuid().parse(afterId)}` : '';
    const result = obsidianLinkedDocumentsSchema.parse(await this.request(`/v1/notes/${id}/documents?workspaceEpoch=${owner.workspaceEpoch}${cursor}`, 'GET', undefined, this.token));
    if (!this.owns(owner.generation)) throw new Error('Linked document ownership changed.');
    return result;
  }
  async openLinked(noteId: string, documentId: string): Promise<void> {
    const owner = this.connectedOwner();
    z.strictObject({}).parse(await this.request(`/v1/notes/${z.uuid().parse(noteId)}/open?workspaceEpoch=${owner.workspaceEpoch}`, 'POST',
      { documentId: z.uuid().parse(documentId) }, this.token));
  }
  async focusMemoro(): Promise<void> {
    this.connectedOwner(); z.strictObject({}).parse(await this.request('/v1/focus', 'POST', {}, this.token));
  }
  private connectedOwner() {
    if (this.disposed || this.value.phase !== 'connected' || !this.token) throw new Error('Connect to Memoro first.');
    return { generation: this.generation, connectionId: this.value.connectionId!, workspaceEpoch: this.value.workspaceEpoch! };
  }
  async openResult(command: ObsidianCommand): Promise<void> {
    this.requireCommandOwner(command);
    z.strictObject({}).parse(await this.request(`/v1/open/${command.commandId}?workspaceEpoch=${command.workspaceEpoch}`, 'POST', {}, this.token));
  }
  async originHead(noteId: string) {
    const id = z.uuid().parse(noteId);
    if (this.disposed || this.value.phase !== 'connected' || !this.token) throw new Error('Connect to Memoro before approving a capture.');
    const generation = this.generation;
    const result = obsidianOriginResponseSchema.parse(await this.request(
      `/v1/origins/${id}?workspaceEpoch=${this.value.workspaceEpoch}`, 'GET', undefined, this.token));
    if (!this.owns(generation)) throw new Error('Connection changed during origin lookup.');
    if (result && result.noteId !== id) throw new Error('Origin identity mismatch');
    return result;
  }
  async deliver(command: ObsidianCommand) {
    const validated = obsidianCommandSchema.parse(command);
    this.requireCommandOwner(validated);
    const generation = this.generation;
    const receipt = obsidianReceiptSchema.parse(await this.request('/v1/commands', 'POST', validated, this.token));
    if (!this.owns(generation)) throw new Error('Connection changed during delivery.');
    if (receipt.commandId !== validated.commandId || receipt.workspaceEpoch !== validated.workspaceEpoch) throw new Error('Receipt identity mismatch');
    return receipt;
  }
  async commandStatus(command: ObsidianCommand) {
    const validated = obsidianCommandSchema.parse(command);
    this.requireCommandOwner(validated);
    const generation = this.generation;
    const result = obsidianCommandStatusSchema.parse(await this.request(
      `/v1/commands/${validated.commandId}?workspaceEpoch=${validated.workspaceEpoch}`, 'GET', undefined, this.token));
    if (!this.owns(generation)) throw new Error('Connection changed during status request.');
    const identity = result.kind === 'committed' ? result.receipt : result;
    if (identity.commandId !== validated.commandId || identity.workspaceEpoch !== validated.workspaceEpoch) throw new Error('Status identity mismatch');
    return result;
  }
  private requireCommandOwner(command: ObsidianCommand): void {
    if (this.disposed || this.value.phase !== 'connected' || !this.token) throw new Error('Reconnect before delivering queued operations.');
    if (command.connectionId !== this.value.connectionId || command.workspaceEpoch !== this.value.workspaceEpoch ||
      command.origin.vaultId !== this.identity.vaultId) throw new ProtocolFailure('WORKSPACE_CHANGED', false);
  }
  waitForReconnect(): void {
    if (this.disposed) return;
    this.degrade(this.generation, 'Memoro is unavailable. Saved selections wait for reconnection.');
  }
  dispose(): void {
    this.disposed = true; this.generation++; this.token = undefined;
    this.cancelPending(); this.listeners.clear();
  }
  private owns(generation: number): boolean { return !this.disposed && generation === this.generation; }
  private publish(value: ConnectionState): void {
    this.value = value; for (const listener of this.listeners) listener(value);
  }
  private cancelPending(): void { for (const cancel of [...this.cancellations]) cancel(); }
  private degrade(generation: number, message: string): void {
    if (!this.owns(generation) || this.value.phase !== 'connected') return;
    this.generation++;
    this.cancelPending();
    this.publish({ ...this.value, phase: 'error', message });
  }
  private request(path: string, method: 'GET' | 'POST', body: unknown, token: string | undefined): Promise<unknown> {
    const generation = this.generation;
    const now = performance.now();
    const budgeted = path !== '/v1/info' && path !== '/v1/pair';
    if (budgeted) {
      if (now < this.deferredUntil) return Promise.reject(new RequestDeferred(this.deferredUntil - now));
      this.admittedRequests = this.admittedRequests.filter(at => at > now - 60_000);
      if (this.admittedRequests.length >= 100) {
        return Promise.reject(new RequestDeferred(Math.max(1, this.admittedRequests[0]! + 60_000 - now)));
      }
      this.admittedRequests.push(now);
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = () => { settled = true; clearTimeout(timer); this.cancellations.delete(cancel); };
      const cancel = () => { finish(); reject(new Error('Request ownership ended.')); };
      const timer = setTimeout(() => {
        finish();
        this.degrade(generation, 'Memoro response timed out. Reconnect to resume delivery.');
        reject(new TransportFailure('Memoro response timed out; the previous operation may have succeeded.'));
      }, this.watchdogMs);
      this.cancellations.add(cancel);
      let pending: ReturnType<HttpTransport['request']>;
      try { pending = this.transport.request(this.value.endpoint + path, method, body, token); }
      catch {
        finish();
        this.degrade(generation, 'Memoro is unavailable. Reconnect to resume delivery.');
        reject(new TransportFailure('Memoro transport failed; confirm the saved command after reconnecting.')); return;
      }
      pending.then(response => {
        if (settled) return;
        finish();
        if (response.status !== 200) {
          if (response.status === 401) {
            if (this.owns(generation)) this.token = undefined;
            this.degrade(generation, 'Authorization expired or was revoked. Pair again to resume delivery.');
            reject(new ProtocolFailure('UNAUTHORIZED', false, true)); return;
          }
          const failure = obsidianErrorSchema.safeParse(response.body);
          if (response.status === 429 || (failure.success && failure.data.code === 'BUSY')) {
            const delay = Math.min(60_000, 1000 * 2 ** Math.min(this.busyStreak++, 6));
            this.deferredUntil = performance.now() + delay;
            reject(new RequestDeferred(delay)); return;
          }
          reject(failure.success ? new ProtocolFailure(failure.data.code,
            failure.data.retryable && ['BUSY', 'INTERNAL'].includes(failure.data.code), true)
            : new ProtocolFailure('INVALID_RESPONSE', false));
          return;
        }
        this.busyStreak = 0;
        this.deferredUntil = 0;
        resolve(response.body);
      }, error => {
        if (settled) return;
        finish();
        if (error instanceof ProtocolFailure) { reject(error); return; }
        const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : undefined;
        const notSent = code === 'ECONNREFUSED' || code === 'ENETUNREACH' || code === 'EHOSTUNREACH';
        this.degrade(generation, 'Memoro is unavailable. Reconnect to resume delivery.');
        reject(new TransportFailure(notSent ? 'No connection to Memoro; this request was not delivered.'
          : 'Connection lost; the previous operation may have succeeded.', notSent));
      });
    });
  }
}

export class ProtocolFailure extends Error {
  constructor(readonly code: string, readonly retryable: boolean, readonly receivedResponse = false) { super(`Memoro: ${code}. Check connection or queued operation.`); }
}

export class TransportFailure extends Error {
  constructor(message: string, readonly notSent = false) { super(message); }
}


/** Admission has not sent bytes, or Memoro explicitly reported temporary overload. */
export class RequestDeferred extends ProtocolFailure {
  constructor(readonly retryAfterMs: number) {
    super('BUSY', true);
    const seconds = Math.ceil(retryAfterMs / 1000);
    this.message = `Memoro is busy. Retry in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
  }
}


export function preferredObserveGrant(state: ConnectionState, savedOwner: { readonly grantedScopes?: readonly string[] | undefined } | null): boolean {
  const grants = state.grantedScopes ?? savedOwner?.grantedScopes;
  return grants?.includes('observe') ?? false;
}
