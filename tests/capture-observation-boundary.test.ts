import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { resolveCaptureBase } from '../src/capture-base';
import { TransportFailure } from '../src/connection';
import { OutboxStore, observationDigest, type OutboxOwner } from '../src/outbox';
import { obsidianCommandSchema } from '../src/protocol-v1';
import fixture from './fixtures/obsidian-v1.json';
const command = obsidianCommandSchema.parse(fixture);
const owner: OutboxOwner = { connectionId: command.connectionId, workspaceEpoch: command.workspaceEpoch,
  workspaceLabel: 'Workspace', capabilities: ['capture_selection', 'observe_note', 'status'], grantedScopes: ['capture', 'status', 'observe'] };
const observation = obsidianCommandSchema.parse({ protocolVersion: 1, operation: 'observe_note', commandId: randomUUID(),
  connectionId: command.connectionId, workspaceEpoch: command.workspaceEpoch, origin: command.origin,
  enrollmentId: randomUUID(), baseVersionId: null, snapshot: '# Whole note' });
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function setup() { const root = mkdtempSync(join(tmpdir(), 'capture-baseline-')); roots.push(root); return root; }
function receipt(commandId: string) { return { commandId, workspaceEpoch: owner.workspaceEpoch,
  sourceId: randomUUID(), sourceVersionId: randomUUID(), documentId: null }; }

it('capture acknowledgement preserves the receipt but invalidates only its note head across restart', () => {
  const root = setup(); const store = new OutboxStore(root, command.origin.vaultId);
  const otherNote = randomUUID(); const observed = randomUUID();
  store.rememberOwner(owner); store.rememberHead(owner, command.origin.noteId, observed); store.rememberHead(owner, otherNote, observed);
  store.enqueue(command); store.markSent(command.commandId);
  const captured = receipt(command.commandId); store.acknowledge(command.commandId, captured);
  const reopened = new OutboxStore(root, command.origin.vaultId);
  expect(reopened.list()[0]!.receipt).toEqual(captured);
  expect(reopened.rememberedHead(owner, command.origin.noteId)).toBeUndefined();
  expect(reopened.rememberedHead(owner, otherNote)).toEqual({ sourceVersionId: observed });
  reopened.rememberHead(owner, command.origin.noteId, observed);
  reopened.acknowledge(command.commandId, captured); // replay of a legacy capture is never a head
  expect(reopened.rememberedHead(owner, command.origin.noteId)).toBeUndefined();
});

it('v3 migration backs up privately, retains every command/receipt and clears unreliable evidence exactly once', () => {
  if (observation.operation !== 'observe_note') throw new Error('fixture');
  const root = setup(); const path = join(root, `outbox-${command.origin.vaultId}.json`);
  const deliveredReceipt = receipt(observation.commandId);
  const heads = [{ connectionId: owner.connectionId, workspaceEpoch: owner.workspaceEpoch,
    noteId: command.origin.noteId, sourceVersionId: deliveredReceipt.sourceVersionId }];
  const original = { version: 3, owner, heads,
    delivered: [{ ...heads[0], enrollmentId: observation.enrollmentId, identityMode: observation.origin.identityMode,
      digest: observationDigest(observation.snapshot, observation.origin) }],
    entries: [{ command, sent: true, receipt: null },
      { command: { ...command, commandId: randomUUID() }, sent: false, receipt: null },
      { command: observation, sent: true, receipt: deliveredReceipt }] };
  writeFileSync(path, JSON.stringify(original));
  const store = new OutboxStore(root, command.origin.vaultId);
  expect(store.list()).toEqual(original.entries); expect(store.savedOwner()).toEqual(owner);
  expect(store.rememberedHead(owner, command.origin.noteId)).toBeUndefined();
  expect(store.hasDeliveredObservation(observation)).toBe(false);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ version: 4, heads: [], delivered: [] });
  const backup = readdirSync(root).find(name => name.includes('.v3-backup-'))!;
  expect(JSON.parse(readFileSync(join(root, backup), 'utf8'))).toEqual(original);
  expect(statSync(join(root, backup)).mode & 0o777).toBe(0o600);
  store.rememberHead(owner, command.origin.noteId, deliveredReceipt.sourceVersionId);
  expect(new OutboxStore(root, command.origin.vaultId).rememberedHead(owner, command.origin.noteId))
    .toEqual({ sourceVersionId: deliveredReceipt.sourceVersionId });
  expect(readdirSync(root).filter(name => name.includes('-backup-'))).toHaveLength(1);
});


it('requires reconnect after capture, fetches the real observed head, and ignores retired replies', async () => {
  const root = setup(); const store = new OutboxStore(root, command.origin.vaultId);
  const connection = { state: { phase: 'disconnected' as 'disconnected' | 'connected', message: '', endpoint: '' },
    originHead: vi.fn(), waitForReconnect: vi.fn() };
  const input = { connection, store, owner, noteId: command.origin.noteId, newIdentity: false, isCurrent: () => true };
  await expect(resolveCaptureBase(input)).rejects.toThrow('Reconnect');
  connection.state.phase = 'connected';
  const observed = randomUUID();
  connection.originHead.mockResolvedValue({ sourceVersionId: observed, lifecycle: 'active' });
  expect(await resolveCaptureBase(input)).toBe(observed);
  store.enqueue(command); store.acknowledge(command.commandId, receipt(command.commandId));
  connection.originHead.mockRejectedValueOnce(new TransportFailure('offline'));
  await expect(resolveCaptureBase(input)).rejects.toThrow('Reconnect');
  expect(connection.waitForReconnect).toHaveBeenCalledOnce();
  expect(await resolveCaptureBase(input)).toBe(observed);
  let current = true;
  connection.originHead.mockImplementationOnce(async () => { current = false; return { sourceVersionId: randomUUID(), lifecycle: 'active' }; });
  expect(await resolveCaptureBase({ ...input, isCurrent: () => current })).toBeUndefined();
  expect(store.rememberedHead(owner, command.origin.noteId)).toEqual({ sourceVersionId: observed });
});

it('a replayed pre-upgrade observation cannot suppress the required repair reconciliation', () => {
  if (observation.operation !== 'observe_note') throw new Error('fixture');
  const root = setup(); const path = join(root, `outbox-${command.origin.vaultId}.json`);
  writeFileSync(path, JSON.stringify({ version: 3, owner, entries: [{ command: observation, sent: true, receipt: null }], heads: [], delivered: [] }));
  new OutboxStore(root, command.origin.vaultId).close();
  const store = new OutboxStore(root, command.origin.vaultId);
  store.acknowledge(observation.commandId, receipt(observation.commandId));
  expect(store.list()).toEqual([]);
  expect(store.hasDeliveredObservation(observation)).toBe(false);
  const repair = { ...observation, commandId: randomUUID() };
  store.enqueueObservation(repair); store.acknowledge(repair.commandId, receipt(repair.commandId));
  expect(new OutboxStore(root, command.origin.vaultId).hasDeliveredObservation(repair)).toBe(true);
});
