import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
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
it('observes only confirmed enrolled saved text and discards late reads after identity changes', async () => {
  const f = fixture(); const delivered: unknown[] = [];
  const connection = new ConnectionController({ request: async (url, _method, body) => {
    if (url.endsWith('/v1/info')) return { status: 200, body: { protocolVersion: 1, workspaceEpoch: f.workspaceEpoch, workspaceLabel: 'Test', capabilities: ['observe_note', 'status'] } };
    if (url.endsWith('/v1/pair')) return { status: 200, body: { protocolVersion: 1, workspaceEpoch: f.workspaceEpoch, connectionId: f.connectionId, token: 'a'.repeat(43), grantedScopes: ['capture', 'status', 'observe'] } };
    if (url.includes('/v1/origins/')) return { status: 200, body: null };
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
});
