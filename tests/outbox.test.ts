import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as deviceState from '../src/device-state';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { obsidianCommandSchema } from '../src/protocol-v1';
import { OutboxStore } from '../src/outbox';
import { OutboxWorker } from '../src/outbox-worker';
import { ConnectionController, type HttpTransport } from '../src/connection';
import { acquireOutboxLease } from '../src/outbox-lease';
import fixture from './fixtures/obsidian-v1.json';
const command = obsidianCommandSchema.parse(fixture);
const receipt = { commandId: command.commandId, workspaceEpoch: command.workspaceEpoch,
  sourceId: crypto.randomUUID(), sourceVersionId: crypto.randomUUID(), documentId: crypto.randomUUID() };
function storeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'outbox-test-'));
  return { root, store: new OutboxStore(root, command.origin.vaultId), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
async function connect(request: HttpTransport['request'], epoch = command.workspaceEpoch) {
  const transport: HttpTransport = { request: async (url, method, body, token) => {
    if (url.endsWith('/v1/info')) return { status: 200, body: { protocolVersion: 1, workspaceEpoch: epoch,
      workspaceLabel: 'Test', capabilities: ['capture_selection'] } };
    if (url.endsWith('/v1/pair')) return { status: 200, body: { protocolVersion: 1, workspaceEpoch: epoch,
      connectionId: command.connectionId, token: 'a'.repeat(43), grantedScopes: ['capture', 'status'] } };
    return request(url, method, body, token);
  } };
  const connection = new ConnectionController(transport, { installationId: crypto.randomUUID(), vaultId: command.origin.vaultId }, 50);
  await connection.connect('http://127.0.0.1:5678', 'a'.repeat(32));
  return connection;
}
describe('durable outbox', () => {
  it('persists immutable intent before queued, survives reopen and fences cancellation/receipt identity', () => {
    const { root, store, cleanup } = storeFixture();
    try {
      store.enqueue(command);
      const reopened = new OutboxStore(root, command.origin.vaultId);
      expect(reopened.list()[0]?.command).toEqual(command);
      const clone = reopened.list(); clone[0]!.command.snapshot = 'mutated';
      expect(reopened.list()[0]?.command).toEqual(command);
      expect(() => reopened.enqueue(command)).toThrow('already queued');
      reopened.markSent(command.commandId);
      expect(() => reopened.cancelUnsent(command.commandId)).toThrow('Already sent');
      expect(() => reopened.acknowledge(command.commandId, { ...receipt, workspaceEpoch: crypto.randomUUID() })).toThrow('mismatch');
      reopened.acknowledge(command.commandId, receipt);
      const final = new OutboxStore(root, command.origin.vaultId);
      expect(final.list()[0]?.receipt).toEqual(receipt);
      const path = join(root, `outbox-${command.origin.vaultId}.json`);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readFileSync(path, 'utf8')).not.toContain('token');
      final.removeAcknowledged(command.commandId);
      expect(new OutboxStore(root, command.origin.vaultId).list()).toEqual([]);
      store.close(); expect(() => store.enqueue({ ...command, commandId: crypto.randomUUID() })).toThrow('reload');
    } finally { cleanup(); }
  });
  it('bounds count and bytes before admitting another intent; cancel unsent frees capacity', () => {
    const { store, cleanup } = storeFixture();
    try {
      for (let index = 0; index < 100; index++) store.enqueue({ ...command, commandId: crypto.randomUUID() });
      expect(() => store.enqueue({ ...command, commandId: crypto.randomUUID() })).toThrow();
      expect(store.list()).toHaveLength(100);
      store.cancelUnsent(store.list()[0]!.command.commandId);
      store.enqueue({ ...command, commandId: crypto.randomUUID() });
      expect(store.list()).toHaveLength(100);
    } finally { cleanup(); }
    const large = storeFixture();
    try {
      const text = 'x'.repeat(1024 * 1024 - 1024);
      const input = { ...command, operation: 'capture_selection' as const, snapshot: text, selection: { start: 0, end: text.length, exact: text } };
      for (let index = 0; index < 8; index++) large.store.enqueue({ ...input, commandId: crypto.randomUUID() });
      expect(() => large.store.enqueue({ ...input, commandId: crypto.randomUUID() })).toThrow('Queue full');
      expect(large.store.list()).toHaveLength(8);
    } finally { large.cleanup(); }
  });
  it('recovers a lost commit response by receipt without executing the command twice', async () => {
    const { store, cleanup } = storeFixture(); let committed = false; let posts = 0;
    const connection = await connect(async (_url, method) => {
      if (method === 'POST') { posts++; committed = true; throw new Error('lost response'); }
      expect(committed).toBe(true);
      return { status: 200, body: { kind: 'committed', receipt } };
    });
    store.enqueue(command);
    const worker = new OutboxWorker(store, connection, [1, 2, 4]);
    try {
      await vi.waitFor(() => expect(connection.state.phase).toBe('error'));
      expect(store.list()[0]?.command.commandId).toBe(command.commandId);
      expect(store.list()[0]?.receipt).toBeNull();
      await connection.connect('http://127.0.0.1:5678', 'a'.repeat(32));
      await vi.waitFor(() => expect(store.list()[0]?.receipt).toEqual(receipt));
      expect(posts).toBe(1);
    } finally { worker.dispose(); connection.dispose(); cleanup(); }
  });
  it('replays exactly the persisted payload after restart and unknown receipt', async () => {
    const { root, store, cleanup } = storeFixture(); store.enqueue(command); store.markSent(command.commandId); store.close();
    const request = vi.fn<HttpTransport['request']>(async (_url, method, body) => {
      if (method === 'GET') return { status: 200, body: { kind: 'unknown', commandId: command.commandId, workspaceEpoch: command.workspaceEpoch } };
      expect(body).toEqual(command); return { status: 200, body: receipt };
    });
    const connection = await connect(request); const reopened = new OutboxStore(root, command.origin.vaultId);
    const worker = new OutboxWorker(reopened, connection);
    try { await vi.waitFor(() => expect(reopened.list()[0]?.receipt).toEqual(receipt)); expect(request).toHaveBeenCalledTimes(2); }
    finally { worker.dispose(); connection.dispose(); cleanup(); }
  });
  it('does not send old-workspace work and never lets a late unloaded response acknowledge it', async () => {
    const fixture = storeFixture(); fixture.store.enqueue(command);
    const request = vi.fn<HttpTransport['request']>();
    const wrong = await connect(request, crypto.randomUUID()); const frozen = new OutboxWorker(fixture.store, wrong);
    expect(request).not.toHaveBeenCalled(); expect(frozen.message(fixture.store.list()[0]!)).toContain('Previous workspace');
    frozen.dispose(); wrong.dispose();
    let resolve!: (value: { status: number; body: unknown }) => void;
    const connection = await connect(() => new Promise(r => { resolve = r; }));
    const store = new OutboxStore(fixture.root, command.origin.vaultId); const worker = new OutboxWorker(store, connection);
    try {
      expect(store.list()[0]?.sent).toBe(true); worker.dispose(); connection.dispose();
      resolve({ status: 200, body: receipt }); await Promise.resolve(); await Promise.resolve();
      expect(new OutboxStore(fixture.root, command.origin.vaultId).list()[0]?.receipt).toBeNull();
    } finally { fixture.cleanup(); }
  });
  it('limits automatic retries and never multiplexes wake calls', async () => {
    const { store, cleanup } = storeFixture(); store.enqueue(command); let posts = 0;
    const connection = await connect(async (_url, method) => {
      if (method === 'GET') return { status: 200, body: { kind: 'unknown', commandId: command.commandId, workspaceEpoch: command.workspaceEpoch } };
      posts++; return { status: 500, body: { code: 'INTERNAL', message: 'Temporary service failure', retryable: true } };
    });
    const worker = new OutboxWorker(store, connection, [1, 2, 4]);
    try {
      for (let index = 0; index < 20; index++) worker.wake();
      await vi.waitFor(() => expect(posts).toBe(4));
      worker.wake(); expect(posts).toBe(4); expect(store.list()[0]?.receipt).toBeNull();
    } finally { worker.dispose(); connection.dispose(); cleanup(); }
  });
  it('retires the writer after an ambiguous post-rename failure and recovers the disk authority', () => {
    const { root, store, cleanup } = storeFixture();
    const original = deviceState.writePrivateJson;
    const write = vi.spyOn(deviceState, 'writePrivateJson').mockImplementationOnce((path, value) => {
      original(path, value); throw new Error('directory fsync uncertain');
    });
    try {
      expect(() => store.enqueue(command)).toThrow('Reload');
      expect(() => store.enqueue({ ...command, commandId: crypto.randomUUID() })).toThrow('reload');
      expect(write).toHaveBeenCalledTimes(1);
      expect(new OutboxStore(root, command.origin.vaultId).list()[0]?.command).toEqual(command);
    } finally { write.mockRestore(); cleanup(); }
  });
  it('recovers the Linux lease after a process crash without a stale lock file', async () => {
    const { root, cleanup } = storeFixture();
    const key = createHash('sha256').update(root).update('\0').update(command.origin.vaultId).digest('hex');
    const child = spawn(process.execPath, ['-e',
      "require('node:net').createServer(s => s.destroy()).listen('\\0memoro-outbox-' + process.argv[1], () => process.stdout.write('ready'))", key],
    { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      await new Promise<void>((resolve, reject) => { child.stdout.once('data', () => resolve()); child.once('error', reject); });
      await expect(acquireOutboxLease(root, command.origin.vaultId)).rejects.toThrow('already open');
      const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGKILL'); await exited;
      const release = await acquireOutboxLease(root, command.origin.vaultId); await release();
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); cleanup(); }
  });
  it('excludes another live queue owner and permits reopen after release', async () => {
    const { root, cleanup } = storeFixture();
    const release = await acquireOutboxLease(root, command.origin.vaultId);
    try { await expect(acquireOutboxLease(root, command.origin.vaultId)).rejects.toThrow('already open'); }
    finally { await release(); }
    const releaseAgain = await acquireOutboxLease(root, command.origin.vaultId); await releaseAgain(); cleanup();
  });
});

it('retains the initial head for offline capture after clearing a confirmed capture', async () => {
  const { root, store, cleanup } = storeFixture();
  const connection = await connect(async () => ({ status: 200, body: receipt }));
  const worker = new OutboxWorker(store, connection);
  try {
    worker.enqueue(command);
    await vi.waitFor(() => expect(store.list()[0]?.receipt).toEqual(receipt));
    const owner = store.savedOwner()!;
    store.removeAcknowledged(command.commandId);
    worker.dispose(); connection.dispose();
    const reopened = new OutboxStore(root, command.origin.vaultId);
    expect(reopened.savedOwner()).toEqual(owner);
    expect(reopened.rememberedHead(owner, command.origin.noteId)).toEqual({ sourceVersionId: receipt.sourceVersionId });
    const refreshedHead = crypto.randomUUID();
    reopened.rememberHead(owner, command.origin.noteId, refreshedHead);
    expect(reopened.exportJson()).not.toContain('a'.repeat(43));
    const disconnected = new ConnectionController({ request: vi.fn() }, { installationId: crypto.randomUUID(), vaultId: command.origin.vaultId });
    const offline = new OutboxWorker(reopened, disconnected);
    const next = { ...command, commandId: crypto.randomUUID(), baseVersionId: refreshedHead };
    offline.enqueue(next);
    expect(offline.message(reopened.list()[0]!)).toContain('Waiting for reconnection');
    expect(reopened.list()[0]?.sent).toBe(false);
    offline.dispose(); disconnected.dispose();
    expect(new OutboxStore(root, command.origin.vaultId).list()[0]?.command).toEqual(next);
  } finally { worker.dispose(); connection.dispose(); cleanup(); }
});
it('explicit disconnect clears offline destination approval while unload preserves it', async () => {
  const { store, cleanup } = storeFixture();
  const connection = await connect(async () => ({ status: 200, body: { revoked: true } }));
  const worker = new OutboxWorker(store, connection);
  try { expect(store.savedOwner()).not.toBeNull(); await connection.disconnect(); expect(store.savedOwner()).toBeNull(); }
  finally { worker.dispose(); connection.dispose(); cleanup(); }
});


it('automatically resumes repeated server overload without exhausting delivery retries', async () => {
  vi.useFakeTimers();
  const f = storeFixture();
  let posts = 0;
  const connection = await connect(async (_url, method) => {
    if (method === 'GET') return { status: 200, body: { kind: 'unknown', commandId: command.commandId, workspaceEpoch: command.workspaceEpoch } };
    posts++;
    return posts <= 4 ? { status: 429, body: {} } : { status: 200, body: receipt };
  });
  const worker = new OutboxWorker(f.store, connection, []);
  try {
    worker.enqueue(command);
    await vi.advanceTimersByTimeAsync(0);
    for (let retry = 0; retry < 4; retry++) await vi.advanceTimersByTimeAsync(60_000);
    expect(posts).toBe(5);
    expect(f.store.list()[0]?.receipt).toEqual(receipt);
  } finally { worker.dispose(); connection.dispose(); f.cleanup(); vi.useRealTimers(); }
});


it('distinguishes refused first delivery from an unknown previous outcome', async () => {
  const f = storeFixture();
  const connection = await connect(async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); });
  const worker = new OutboxWorker(f.store, connection);
  try {
    worker.enqueue(command);
    await vi.waitFor(() => expect(connection.state.phase).toBe('error'));
    expect(worker.message(f.store.list()[0]!)).toContain('delivery did not start');
    expect(f.store.list()[0]?.command.commandId).toBe(command.commandId);
    expect(f.store.list()[0]?.receipt).toBeNull();
  } finally { worker.dispose(); connection.dispose(); f.cleanup(); }
});

it.each([false, true])('delivers a new-note offline series with receipt-derived bases (lost response: %s)', async lost => {
  const { root, store, cleanup } = storeFixture();
  const first = { ...command, baseVersionId: null };
  const second = { ...first, commandId: crypto.randomUUID() };
  store.enqueue(first); store.enqueue(second);
  if (lost) store.markSent(first.commandId);
  store.close();
  const posts: typeof command[] = [];
  const connection = await connect(async (_url, method, body) => {
    if (method === 'GET') return { status: 200, body: { kind: 'committed', receipt } };
    const sent = obsidianCommandSchema.parse(body); posts.push(sent);
    if (sent.commandId === first.commandId) expect(sent.baseVersionId).toBeNull();
    else expect(sent.baseVersionId).toBe(receipt.sourceVersionId);
    return { status: 200, body: { ...receipt, commandId: sent.commandId,
      sourceVersionId: sent.commandId === first.commandId ? receipt.sourceVersionId : crypto.randomUUID() } };
  });
  const reopened = new OutboxStore(root, command.origin.vaultId);
  const worker = new OutboxWorker(reopened, connection);
  try {
    await vi.waitFor(() => expect(reopened.list().every(entry => entry.receipt !== null)).toBe(true));
    expect(posts).toHaveLength(lost ? 1 : 2);
    const owner = reopened.savedOwner()!;
    expect(reopened.rememberedHead(owner, command.origin.noteId)).toEqual({ sourceVersionId: receipt.sourceVersionId });
    worker.enqueue({ ...second, commandId: crypto.randomUUID(), baseVersionId: receipt.sourceVersionId });
    await vi.waitFor(() => expect(reopened.list()[2]!.receipt).not.toBeNull());
    expect(reopened.rememberedHead(owner, command.origin.noteId)).toEqual({ sourceVersionId: receipt.sourceVersionId });
  } finally { worker.dispose(); connection.dispose(); cleanup(); }
});


it('resolves legacy unsent dependencies against the authoritative head after old receipt replay', async () => {
  const { root, cleanup } = storeFixture();
  const second = { ...command, commandId: crypto.randomUUID(), baseVersionId: null };
  const current = crypto.randomUUID();
  writeFileSync(join(root, `outbox-${command.origin.vaultId}.json`), JSON.stringify({ version: 3, entries: [
    { command: { ...command, baseVersionId: null }, sent: true, receipt: null },
    { command: second, sent: false, receipt: null }], heads: [], delivered: [] }));
  let reads = 0; let posts = 0;
  const connection = await connect(async (url, method, body) => {
    if (url.includes('/v1/origins/')) { reads++; return { status: 200, body: { sourceId: receipt.sourceId,
      noteId: command.origin.noteId, sourceVersionId: current, lifecycle: 'active' } }; }
    if (method === 'GET') return { status: 200, body: { kind: 'committed', receipt } };
    posts++; expect(body).toEqual({ ...second, baseVersionId: current });
    return { status: 200, body: { ...receipt, commandId: second.commandId } };
  });
  const store = new OutboxStore(root, command.origin.vaultId); const worker = new OutboxWorker(store, connection);
  try {
    await vi.waitFor(() => expect(store.list()[1]!.receipt).not.toBeNull());
    expect(reads).toBe(1); expect(posts).toBe(1);
    expect(store.list()[0]!.command.baseVersionId).toBeNull();
    expect(store.rememberedHead(command, command.origin.noteId)).toEqual({ sourceVersionId: current });
  } finally { worker.dispose(); connection.dispose(); cleanup(); }
});

it('removes a definitively rejected first capture and resolves its dependent against the server', async () => {
  const { store, cleanup } = storeFixture();
  const next = { ...command, commandId: crypto.randomUUID(), baseVersionId: null };
  const current = crypto.randomUUID();
  store.enqueue({ ...command, baseVersionId: null }); store.enqueue(next);
  const connection = await connect(async (url, method, body) => {
    if (url.includes('/v1/origins/')) return { status: 200, body: { noteId: command.origin.noteId,
      sourceId: receipt.sourceId, sourceVersionId: current, lifecycle: 'active' } };
    if (method === 'POST' && obsidianCommandSchema.parse(body).commandId === command.commandId)
      return { status: 409, body: { code: 'BASE_VERSION_CONFLICT', retryable: false, message: 'Rejected' } };
    expect(body).toEqual({ ...next, baseVersionId: current });
    return { status: 200, body: { ...receipt, commandId: next.commandId } };
  });
  const worker = new OutboxWorker(store, connection, []);
  try {
    await vi.waitFor(() => expect(worker.message(store.list()[0]!)).toContain('CONFLICT'));
    expect(worker.message(store.list()[1]!)).toContain(command.commandId);
    expect(worker.message(store.list()[1]!)).toContain('CONFLICT');
    worker.discardTracking(command.commandId);
    await vi.waitFor(() => expect(store.list()[0]!.receipt).not.toBeNull());
    expect(store.list()[0]!.command.baseVersionId).toBe(current);
  } finally { worker.dispose(); connection.dispose(); cleanup(); }
});

it('keeps a definitive 401 rejection visible while the dependent waits offline', async () => {
  const { store, cleanup } = storeFixture();
  store.enqueue({ ...command, baseVersionId: null });
  store.enqueue({ ...command, commandId: crypto.randomUUID(), baseVersionId: null });
  const connection = await connect(async () => ({ status: 401, body: {} }));
  const worker = new OutboxWorker(store, connection, []);
  try {
    await vi.waitFor(() => expect(connection.state.phase).toBe('error'));
    expect(worker.message(store.list()[1]!)).toContain('UNAUTHORIZED');
    worker.discardTracking(command.commandId);
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]!.sent).toBe(false);
    expect(store.rememberedHead(command, command.origin.noteId)).toBeUndefined();
    expect(worker.message(store.list()[0]!)).toContain('Waiting for reconnection');
  } finally { worker.dispose(); connection.dispose(); cleanup(); }
});

it('binds a newly known head before sending a dependent whose rejected predecessor was removed', async () => {
  const { store, cleanup } = storeFixture();
  const next = { ...command, commandId: crypto.randomUUID(), baseVersionId: null };
  store.enqueue({ ...command, baseVersionId: null }); store.enqueue(next);
  store.markSent(command.commandId); store.discardTracking(command.commandId, true);
  const current = crypto.randomUUID();
  store.rememberHead({ connectionId: command.connectionId, workspaceEpoch: command.workspaceEpoch,
    workspaceLabel: 'Test', capabilities: ['capture_selection'] }, command.origin.noteId, current);
  const sent: unknown[] = [];
  const connection = await connect(async (_url, _method, body) => {
    sent.push(body); return { status: 200, body: { ...receipt, commandId: next.commandId } };
  });
  const worker = new OutboxWorker(store, connection, []);
  try {
    await vi.waitFor(() => expect(store.list()[0]!.receipt).not.toBeNull());
    expect(sent).toEqual([{ ...next, baseVersionId: current }]);
  } finally { worker.dispose(); connection.dispose(); cleanup(); }
});

it.each(['timeout', 'transport', '5xx', 'invalid'])('does not discard a dependent first capture after %s', async failure => {
  const { store, cleanup } = storeFixture();
  store.enqueue({ ...command, baseVersionId: null });
  store.enqueue({ ...command, commandId: crypto.randomUUID(), baseVersionId: null });
  const connection = await connect(async () => {
    if (failure === 'timeout') return new Promise(() => {});
    if (failure === 'transport') throw new Error('net::ERR_FAILED');
    if (failure === '5xx') return { status: 500, body: { code: 'INTERNAL', retryable: true, message: 'Failed' } };
    return { status: 200, body: { invalid: true } };
  });
  const worker = new OutboxWorker(store, connection, []);
  try {
    await vi.waitFor(() => expect(worker.message(store.list()[0]!)).not.toMatch(/Sending|Queued/));
    expect(store.list()[0]!.sent).toBe(true);
    expect(() => worker.discardTracking(command.commandId)).toThrow('Resolve the first capture');
    expect(store.list()).toHaveLength(2);
  } finally { worker.dispose(); connection.dispose(); cleanup(); }
});

it('retires definitive rejection evidence on Retry even if the next POST is rejected again', async () => {
  const { store, cleanup } = storeFixture();
  store.enqueue({ ...command, baseVersionId: null });
  store.enqueue({ ...command, commandId: crypto.randomUUID(), baseVersionId: null });
  let posts = 0;
  const connection = await connect(async (_url, method) => {
    if (method === 'GET') return { status: 200, body: { kind: 'unknown', commandId: command.commandId, workspaceEpoch: command.workspaceEpoch } };
    posts += 1;
    return { status: 409, body: { code: 'BASE_VERSION_CONFLICT', retryable: false, message: 'Rejected' } };
  });
  const worker = new OutboxWorker(store, connection, []);
  try {
    await vi.waitFor(() => expect(worker.message(store.list()[0]!)).toContain('CONFLICT'));
    worker.retry(command.commandId);
    await vi.waitFor(() => expect(posts).toBe(2));
    expect(() => worker.discardTracking(command.commandId)).toThrow('Resolve the first capture');
  } finally { worker.dispose(); connection.dispose(); cleanup(); }
});
