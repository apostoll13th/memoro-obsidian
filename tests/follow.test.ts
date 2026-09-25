import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { retireReplacedNote } from '../src/retire-replaced-note';
import { FollowStore } from '../src/follow-store';
import { OutboxStore } from '../src/outbox';
import { OutboxWorker } from '../src/outbox-worker';
import { ConnectionController } from '../src/connection';
import { NoteObserver } from '../src/note-observer';
import { uniqueNoteIdentities } from '../src/identity-inventory';
import type { ObsidianCommand } from '../src/protocol-v1';
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.reverse().splice(0)) cleanup(); });
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'memoro-follow-')); cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const vaultId = randomUUID(); const noteId = randomUUID(); const connectionId = randomUUID(); const workspaceEpoch = randomUUID();
  const follows = new FollowStore(directory, vaultId); const store = new OutboxStore(directory, vaultId);
  const command = { protocolVersion: 1 as const, operation: 'follow' as const, commandId: randomUUID(), connectionId,
    workspaceEpoch, noteId, identityMode: 'device_registry' as const };
  const enrollment = { id: randomUUID(), vaultId, noteId, workspaceEpoch, identityMode: 'device_registry' as const,
    lifecycle: 'active' as const, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  follows.prepare(command, 'Note.md'); follows.confirm(command.commandId, enrollment);
  const observation: Extract<ObsidianCommand, { operation: 'observe_note' }> = { protocolVersion: 1, operation: 'observe_note',
    commandId: randomUUID(), connectionId, workspaceEpoch, enrollmentId: enrollment.id, snapshot: '# Saved', baseVersionId: null,
    origin: { vaultId, noteId, identityMode: 'device_registry', title: 'Note', pathHint: 'Note.md' } };
  return { directory, vaultId, noteId, connectionId, workspaceEpoch, follows, store, enrollment, observation, command };
}
it('persists pending permission intent before dispatch and retains it across a lost reply/restart', () => {
  const f = fixture(); const command = { protocolVersion: 1 as const, operation: 'unfollow' as const,
    commandId: randomUUID(), connectionId: f.connectionId, workspaceEpoch: f.workspaceEpoch,
    enrollmentId: f.enrollment.id, expectedRevision: 1 };
  f.follows.prepare(command, 'Note.md');
  const reopened = new FollowStore(f.directory, f.vaultId);
  expect(reopened.pending()[0]?.command).toEqual(command);
  expect(() => reopened.confirm(command.commandId, { ...f.enrollment, id: randomUUID() })).toThrow('mismatch');
  reopened.confirm(command.commandId, { ...f.enrollment, lifecycle: 'revoked', revision: 2 });
  expect(new FollowStore(f.directory, f.vaultId).list()).toEqual([]);
});
it('coalesces only unsent observations, preserving explicit captures and sent bodies', () => {
  const f = fixture();
  const capture: ObsidianCommand = { protocolVersion: 1, operation: 'capture_selection', commandId: randomUUID(),
    connectionId: f.connectionId, workspaceEpoch: f.workspaceEpoch, origin: f.observation.origin,
    baseVersionId: null, snapshot: 'Selected', selection: { start: 0, end: 8, exact: 'Selected' } };
  f.store.enqueue(capture); f.store.enqueueObservation(f.observation);
  const latest = { ...f.observation, commandId: randomUUID(), snapshot: '# Later saved' };
  f.store.enqueueObservation(latest);
  expect(f.store.list().map(item => item.command)).toEqual([capture, latest]);
  f.store.markSent(latest.commandId);
  expect(() => f.store.enqueueObservation({ ...latest, commandId: randomUUID() })).toThrow('previous note delivery');
  expect(new OutboxStore(f.directory, f.vaultId).list()[1]?.command).toEqual(latest);
});
it('fails closed on partial metadata, duplicate IDs, oversized inventories and invalidated passes', async () => {
  const id = randomUUID();
  expect(await uniqueNoteIdentities([{ path: 'A.md', identity: id, ready: true }, { path: 'B.md', identity: id, ready: true }], () => true)).toEqual(new Map());
  await expect(uniqueNoteIdentities([{ path: 'A.md', identity: id, ready: false }], () => true)).rejects.toThrow('complete');
  await expect(uniqueNoteIdentities(Array.from({ length: 10001 }, () => ({ path: 'A', ready: true, identity: undefined })), () => true)).rejects.toThrow('10,000');
  let active = true;
  await expect(uniqueNoteIdentities(Array.from({ length: 101 }, (_, index) => ({ path: `${index}`, ready: true, identity: undefined })), () => active, async () => { active = false; })).rejects.toThrow('changed');
});
it.each([false, true])('observes confirmed text, fences late reads and reconciles once after migration=%s', async (migrated) => {
  const f = fixture(); const delivered: unknown[] = [];
  let originReads = 0;
  const connection = new ConnectionController({ request: async (url, _method, body) => {
    if (url.endsWith('/v1/info')) return { status: 200, body: { protocolVersion: 1, workspaceEpoch: f.workspaceEpoch, workspaceLabel: 'Test', capabilities: ['observe_note', 'status'] } };
    if (url.endsWith('/v1/pair')) return { status: 200, body: { protocolVersion: 1, workspaceEpoch: f.workspaceEpoch, connectionId: f.connectionId, token: 'a'.repeat(43), grantedScopes: ['capture', 'status', 'observe'] } };
    if (url.includes('/v1/origins/')) { originReads++; return { status: 200, body: null }; }
    if (url.endsWith('/v1/commands')) { delivered.push(body); const command = body as ObsidianCommand;
      return { status: 200, body: { commandId: command.commandId, workspaceEpoch: command.workspaceEpoch,
        sourceId: randomUUID(), sourceVersionId: randomUUID(), documentId: null } }; }
    throw new Error('Unexpected request');
  } }, { installationId: randomUUID(), vaultId: f.vaultId });
  const worker = new OutboxWorker(f.store, connection, []);
  let permitted = false;
  let read = async () => ({ text: '# Saved Markdown', title: 'Note', path: 'Note.md' });
  const reader = vi.fn(() => read());
  const observer = new NoteObserver(f.follows, connection, worker, { permitted: () => permitted, read: reader }, 60000);
  cleanups.push(() => { observer.dispose(); worker.dispose(); connection.dispose(); });
  await connection.connect('http://127.0.0.1:5555', 'a'.repeat(32), true);
  await observer.flush(); expect(reader).not.toHaveBeenCalled();
  permitted = true; observer.changed(f.noteId);
  let release!: () => void;
  read = () => new Promise(resolve => { release = () => resolve({ text: '# Old', title: 'Note', path: 'Note.md' }); });
  const pending = observer.flush(); observer.changed(f.noteId); release(); await pending;
  expect(f.store.list()).toEqual([]);
  read = async () => ({ text: '# Latest', title: 'Note', path: 'Note.md' });
  await observer.flush(); await vi.waitFor(() => expect(delivered).toHaveLength(1));
  expect(delivered[0]).toMatchObject({ operation: 'observe_note', snapshot: '# Latest', enrollmentId: f.enrollment.id });
  await vi.waitFor(() => expect(f.store.list()).toHaveLength(0));
  observer.dispose(); worker.dispose();
  if (migrated) {
    const path = join(f.directory, `outbox-${f.vaultId}.json`);
    const legacy = JSON.parse(readFileSync(path, 'utf8'));
    legacy.version = 3; delete legacy.legacyObservationIds;
    writeFileSync(path, JSON.stringify(legacy));
  }
  const reopened = new OutboxStore(f.directory, f.vaultId);
  const resumedWorker = new OutboxWorker(reopened, connection, []);
  const resumed = new NoteObserver(new FollowStore(f.directory, f.vaultId), connection, resumedWorker, { permitted: () => true, read: reader }, 60000);
  cleanups.push(() => { resumed.dispose(); resumedWorker.dispose(); });
  const readsBefore = originReads;
  resumed.reconcile();
  await resumed.flush();
  const expected = migrated ? 2 : 1;
  await vi.waitFor(() => expect(delivered).toHaveLength(expected));
  await vi.waitFor(() => expect(reopened.list()).toHaveLength(0));
  expect(originReads).toBe(readsBefore + (migrated ? 1 : 0));
  const afterRepair = originReads;
  resumed.reconcile(); await resumed.flush();
  expect(originReads).toBe(afterRepair); expect(delivered).toHaveLength(expected);

});

it('updates rename hints without rewriting pending permission commands and relinks a new epoch explicitly', () => {
  const f = fixture();
  const pending = { ...f.command, commandId: randomUUID() };
  f.follows.prepare(pending, 'Note.md');
  f.follows.renameHints('Note.md', 'Folder/Renamed.md');
  const reopened = new FollowStore(f.directory, f.vaultId);
  expect(reopened.list()[0]?.path).toBe('Folder/Renamed.md');
  expect(reopened.pending()[0]).toEqual({ path: 'Folder/Renamed.md', command: pending });
  const newEpoch = randomUUID(); const newConnection = randomUUID();
  reopened.discardPending(pending.commandId);
  const relink = { ...pending, commandId: randomUUID(), connectionId: newConnection, workspaceEpoch: newEpoch };
  reopened.prepare(relink, 'Folder/Renamed.md');
  const enrollment = { ...f.enrollment, id: randomUUID(), workspaceEpoch: newEpoch };
  reopened.confirm(relink.commandId, enrollment);
  expect(reopened.list()[0]).toMatchObject({ connectionId: newConnection, enrollment: { id: enrollment.id, workspaceEpoch: newEpoch } });
  // Permission replacement never mutates the separate old delivery body.
  f.store.enqueueObservation(f.observation);
  expect(new OutboxStore(f.directory, f.vaultId).list()[0]?.command).toEqual(f.observation);
});

it('requires explicit registry recovery and does not infer identity from a reused path', async () => {
  const { NoteRegistry } = await import('../src/note-registry');
  const f = fixture(); const registry = new NoteRegistry(f.directory, f.vaultId);
  registry.confirmProperty(f.noteId, 'Original.md');
  registry.rename('Original.md', 'Folder/Moved.md');
  expect(registry.find(f.noteId)).toMatchObject({ path: 'Folder/Moved.md', confirmed: true });
  registry.forgetLiveIdentity('Folder/Moved.md');
  expect(registry.lookup('Folder/Moved.md')?.confirmed).toBe(false);
  const reopened = new NoteRegistry(f.directory, f.vaultId);
  expect(reopened.lookup('Folder/Moved.md')?.confirmed).toBe(false);
  reopened.confirmProperty(f.noteId, 'Restored.md');
  expect(reopened.find(f.noteId)).toMatchObject({ path: 'Restored.md', confirmed: true });
  expect(() => reopened.confirmProperty(f.noteId, 'Copy.md')).toThrow('another path');
});

it('selects a fixed bounded folder/tag set with exclusions before any note reads', async () => {
  const { selectFollowScope } = await import('../src/follow-scope');
  const notes = [{ path: 'Class/A.md', tags: ['#learn'] }, { path: 'Class/Private/B.md', tags: ['#learn'] }, { path: 'Other/C.md', tags: ['#later'] }];
  expect(selectFollowScope(notes, { kind: 'folder', value: 'Class', exclusions: ['Class/Private'] })).toEqual(['Class/A.md']);
  expect(selectFollowScope(notes, { kind: 'tag', value: 'learn', exclusions: ['Class/A.md'] })).toEqual(['Class/Private/B.md']);
  expect(selectFollowScope(notes, { kind: 'note', value: 'Other/C.md', exclusions: [] })).toEqual(['Other/C.md']);
  expect(() => selectFollowScope(Array.from({ length: 11 }, (_, index) => ({ path: `Class/${index}.md`, tags: [] })), { kind: 'folder', value: 'Class', exclusions: [] })).toThrow('ten notes');
  expect(() => selectFollowScope(notes, { kind: 'folder', value: '/', exclusions: [] })).toThrow('explicit');
});

it('retires 102 confirmed observations atomically and keeps delivered evidence through restart', () => {
  const f = fixture();
  let latest = f.observation;
  for (let version = 0; version < 102; version++) {
    latest = { ...f.observation, commandId: randomUUID(), snapshot: `# Revision ${version}` };
    f.store.enqueueObservation(latest);
    f.store.markSent(latest.commandId);
    expect(f.store.hasDeliveredObservation(latest)).toBe(false);
    f.store.acknowledge(latest.commandId, { commandId: latest.commandId, workspaceEpoch: latest.workspaceEpoch,
      sourceId: randomUUID(), sourceVersionId: randomUUID(), documentId: null });
    expect(f.store.list()).toHaveLength(0);
  }
  const reopened = new OutboxStore(f.directory, f.vaultId);
  expect(reopened.hasDeliveredObservation(latest)).toBe(true);
  expect(reopened.hasDeliveredObservation({ ...latest, enrollmentId: randomUUID() })).toBe(false);
  expect(reopened.hasDeliveredObservation({ ...latest, workspaceEpoch: randomUUID() })).toBe(false);
  expect(reopened.hasDeliveredObservation({ ...latest, origin: { ...latest.origin, title: 'Renamed' } })).toBe(false);
  expect(reopened.hasDeliveredObservation({ ...latest, snapshot: 'Edited' })).toBe(false);
});

it('does not retire uncertain observations or acknowledge a mismatched receipt', () => {
  const f = fixture();
  f.store.enqueueObservation(f.observation);
  f.store.markSent(f.observation.commandId);
  expect(() => f.store.acknowledge(f.observation.commandId, {
    commandId: randomUUID(), workspaceEpoch: f.workspaceEpoch, sourceId: randomUUID(),
    sourceVersionId: randomUUID(), documentId: null,
  })).toThrow('identity mismatch');
  const reopened = new OutboxStore(f.directory, f.vaultId);
  expect(reopened.list()[0]).toMatchObject({ sent: true, receipt: null });
  expect(reopened.hasDeliveredObservation(f.observation)).toBe(false);
});

it('reports actionable overflow when observations cannot replace any unsent entry', () => {
  const f = fixture();
  for (let index = 0; index < 100; index++) f.store.enqueueObservation({
    ...f.observation, commandId: randomUUID(), origin: { ...f.observation.origin, noteId: randomUUID() },
  });
  expect(() => f.store.enqueueObservation(f.observation)).toThrow('Delivery queue is full');
  expect(f.store.list()).toHaveLength(100);
});

it('retains dirty observations through BUSY and resumes them without another vault edit', async () => {
  vi.useFakeTimers();
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  const f = fixture();
  let origins = 0;
  let deliveries = 0;
  const connection = new ConnectionController({ request: async (url, _method, body) => {
    if (url.endsWith('/v1/info')) return { status: 200, body: { protocolVersion: 1, workspaceEpoch: f.workspaceEpoch,
      workspaceLabel: 'Test', capabilities: ['observe_note', 'status'] } };
    if (url.endsWith('/v1/pair')) return { status: 200, body: { protocolVersion: 1, workspaceEpoch: f.workspaceEpoch,
      connectionId: f.connectionId, token: 'a'.repeat(43), grantedScopes: ['capture', 'status', 'observe'] } };
    if (url.includes('/v1/origins/')) {
      origins++;
      return origins === 1 ? { status: 503, body: { code: 'BUSY', message: 'Request limit', retryable: true } }
        : { status: 200, body: null };
    }
    deliveries++;
    const command = body as ObsidianCommand;
    return { status: 200, body: { commandId: command.commandId, workspaceEpoch: f.workspaceEpoch,
      sourceId: randomUUID(), sourceVersionId: randomUUID(), documentId: null } };
  } }, { installationId: randomUUID(), vaultId: f.vaultId });
  const worker = new OutboxWorker(f.store, connection);
  const observer = new NoteObserver(f.follows, connection, worker, {
    permitted: () => true, read: async () => ({ text: '# Saved', path: 'Note.md', title: 'Note' }),
  });
  try {
    await connection.connect('http://127.0.0.1:5555', 'a'.repeat(32), true);
    await vi.advanceTimersByTimeAsync(750);
    expect(origins).toBe(1);
    expect(deliveries).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(origins).toBe(2);
    expect(deliveries).toBe(1);
    expect(f.store.list()).toHaveLength(0);
    expect(f.follows.list()[0]?.enrollment.lifecycle).toBe('active');
  } finally { observer.dispose(); worker.dispose(); connection.dispose(); clock.mockRestore(); vi.useRealTimers(); }
});


it('retires an old enrollment before identity replacement and replays a lost unfollow result', async () => {
  const f = fixture();
  const changeEnrollment = vi.fn()
    .mockRejectedValueOnce(new Error('lost response'))
    .mockResolvedValueOnce({ ...f.enrollment, lifecycle: 'revoked', revision: 2 });
  const connection = { state: { phase: 'connected', connectionId: f.connectionId, workspaceEpoch: f.workspaceEpoch },
    changeEnrollment } as unknown as ConnectionController;
  await expect(retireReplacedNote(f.noteId, f.follows, f.store, connection)).rejects.toThrow('lost response');
  expect(f.follows.list()).toHaveLength(1);
  expect(f.follows.pending()).toHaveLength(1);
  const restarted = new FollowStore(f.directory, f.vaultId);
  await retireReplacedNote(f.noteId, restarted, f.store, connection);
  expect(changeEnrollment.mock.calls[1]?.[0]).toEqual(changeEnrollment.mock.calls[0]?.[0]);
  expect(changeEnrollment.mock.calls[0]?.[0]).toMatchObject({ operation: 'unfollow', enrollmentId: f.enrollment.id });
  expect(restarted.list()).toHaveLength(0);
  expect(restarted.pending()).toHaveLength(0);
});

it('refuses replacing a note while uncertain delivery or a different workspace owns its enrollment', async () => {
  const f = fixture();
  const changeEnrollment = vi.fn();
  const connection = { state: { phase: 'connected', connectionId: f.connectionId, workspaceEpoch: f.workspaceEpoch },
    changeEnrollment } as unknown as ConnectionController;
  f.store.enqueueObservation(f.observation); f.store.markSent(f.observation.commandId);
  await expect(retireReplacedNote(f.noteId, f.follows, f.store, connection)).rejects.toThrow('old queued work');
  expect(changeEnrollment).not.toHaveBeenCalled();
  expect(f.store.list()[0]?.sent).toBe(true);
  const empty = new OutboxStore(f.directory, randomUUID());
  const other = { state: { phase: 'connected', connectionId: randomUUID(), workspaceEpoch: f.workspaceEpoch },
    changeEnrollment } as unknown as ConnectionController;
  await expect(retireReplacedNote(f.noteId, f.follows, empty, other)).rejects.toThrow('original workspace');
  expect(f.follows.list()).toHaveLength(1);
});
