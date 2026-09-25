import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OutboxStore } from '../src/outbox';
import { NoteRegistry } from '../src/note-registry';
import { obsidianCommandSchema } from '../src/protocol-v1';
import fixture from './fixtures/obsidian-v1.json';

const command = obsidianCommandSchema.parse(fixture);
it('upgrades legacy pending delivery without changing sent intent and preserves a recovery copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-state-version-'));
  try {
    const path = join(root, `outbox-${command.origin.vaultId}.json`);
    const legacy = { version: 1, entries: [{ command, sent: true, receipt: null }] };
    writeFileSync(path, JSON.stringify(legacy));
    const store = new OutboxStore(root, command.origin.vaultId);
    expect(store.list()).toEqual(legacy.entries);
    expect(JSON.parse(readFileSync(path, 'utf8')).version).toBe(3);
    const backup = readdirSync(root).find(name => name.includes('.v1-backup-'))!;
    expect(JSON.parse(readFileSync(join(root, backup), 'utf8'))).toEqual(legacy);
    expect(new OutboxStore(root, command.origin.vaultId).list()).toEqual(legacy.entries);
    expect(readdirSync(root).filter(name => name.includes('.v1-backup-'))).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('upgrades legacy note identity without confirming it or assigning a new ID', () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-note-version-'));
  try {
    const path = join(root, `notes-${command.origin.vaultId}.json`);
    writeFileSync(path, JSON.stringify({ version: 1, notes: [{ path: 'note.md', noteId: command.origin.noteId }] }));
    const registry = new NoteRegistry(root, command.origin.vaultId);
    expect(registry.lookup('note.md')).toMatchObject({ noteId: command.origin.noteId, confirmed: false, identityMode: 'device_registry' });
    expect(JSON.parse(readFileSync(path, 'utf8')).version).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it.each(['outbox', 'notes'])('refuses future %s versions without overwriting or resetting state', kind => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-future-version-'));
  try {
    const path = join(root, `${kind}-${command.origin.vaultId}.json`);
    const original = '{"version":999,"privatePendingData":"preserve"}';
    writeFileSync(path, original);
    expect(() => kind === 'outbox' ? new OutboxStore(root, command.origin.vaultId) : new NoteRegistry(root, command.origin.vaultId))
      .toThrow('unsupported state format');
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(readdirSync(root)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
