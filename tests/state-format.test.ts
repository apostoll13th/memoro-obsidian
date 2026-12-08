import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OutboxStore } from '../src/outbox';
import { FollowStore } from '../src/follow-store';
import { obsidianEnrollmentCommandSchema } from '../src/obsidian-enrollment';
import { NoteRegistry } from '../src/note-registry';
import { readPrivateJson } from '../src/device-state';
import { obsidianCommandSchema } from '../src/protocol-v1';
import fixture from './fixtures/obsidian-v1.json';
import enrollmentFixture from './fixtures/obsidian-enrollment-v1.json';

const command = obsidianCommandSchema.parse(fixture);
it('upgrades legacy pending delivery without changing sent intent and preserves a recovery copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-state-version-'));
  try {
    const path = join(root, `outbox-${command.origin.vaultId}.json`);
    const legacy = { version: 1, entries: [{ command, sent: true, receipt: null }] };
    writeFileSync(path, JSON.stringify(legacy));
    const store = new OutboxStore(root, command.origin.vaultId);
    expect(store.list()).toEqual(legacy.entries);
    expect(JSON.parse(readFileSync(path, 'utf8')).version).toBe(4);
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

const followCommand = obsidianEnrollmentCommandSchema.parse(enrollmentFixture);

it.each([
  ['null', ' \nnull\t\n'],
  ['unsupported version', '{"version":2,"records":[],"pending":[]}'],
  ['invalid envelope', '{"version":1,"records":[],"pending":null}'],
  ['scalar', 'false'],
  ['invalid JSON', '{"version":1,'],
])('refuses existing %s Follow state on load and before preparing consent', (_, original) => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-follow-invalid-'));
  try {
    const path = join(root, `follows-${command.origin.vaultId}.json`);
    writeFileSync(path, original);
    expect.soft(() => new FollowStore(root, command.origin.vaultId)).toThrow();
    expect.soft(readFileSync(path, 'utf8')).toBe(original);
    expect.soft(() => new FollowStore(root, command.origin.vaultId).prepare(followCommand, 'Note.md')).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(readdirSync(root)).toEqual([`follows-${command.origin.vaultId}.json`]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('initializes an absent Follow store and reopens durably prepared consent', () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-follow-absent-'));
  try {
    const vaultId = command.origin.vaultId;
    const path = join(root, `follows-${vaultId}.json`);
    const store = new FollowStore(root, vaultId);
    expect(store.list()).toEqual([]);
    expect(store.pending()).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
    store.prepare(followCommand, 'Note.md');
    const saved = readFileSync(path, 'utf8');
    store.close();
    const reopened = new FollowStore(root, vaultId);
    expect(reopened.list()).toEqual([]);
    expect(reopened.pending()).toEqual([{ command: followCommand, path: 'Note.md' }]);
    expect(readFileSync(path, 'utf8')).toBe(saved);
    reopened.renameHints('Note.md', 'Renamed.md');
    expect(new FollowStore(root, vaultId).pending()).toEqual([{ command: followCommand, path: 'Renamed.md' }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const legacyRegistry = (prefixLength: number) => ({
  version: 1,
  notes: Array.from({ length: 9000 }, (_, index) => ({
    path: `${'x'.repeat(prefixLength)}/note-${index}.md`,
    noteId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  })),
});
const migratedRegistry = (legacy: ReturnType<typeof legacyRegistry>) => ({
  version: 2,
  notes: legacy.notes.map(note => ({ ...note, identityMode: 'device_registry' })),
});

it('migrates and reopens the 9000-note near-limit legacy registry with its recovery copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-note-capacity-'));
  try {
    const path = join(root, `notes-${command.origin.vaultId}.json`);
    const legacy = legacyRegistry(147);
    const original = JSON.stringify(legacy);
    const expected = JSON.stringify(migratedRegistry(legacy));
    expect(Buffer.byteLength(original)).toBe(1978913);
    expect(Buffer.byteLength(expected)).toBe(2275913);
    writeFileSync(path, original);
    const registry = new NoteRegistry(root, command.origin.vaultId);
    expect(readFileSync(path, 'utf8')).toBe(expected);
    const backup = readdirSync(root).find(name => name.includes('.v1-backup-'))!;
    expect(readFileSync(join(root, backup), 'utf8')).toBe(original);
    const first = legacy.notes[0]!;
    expect(registry.lookup(first.path)).toEqual({ ...first, identityMode: 'device_registry', confirmed: false });
    expect(registry.enroll(first.path, true)).toBe(first.noteId);
    expect(registry.lookup(first.path)?.confirmed).toBe(true);
    registry.close();
    const reopened = new NoteRegistry(root, command.origin.vaultId);
    for (const note of legacy.notes) {
      expect(reopened.lookup(note.path)).toEqual({ ...note, identityMode: 'device_registry', confirmed: false });
    }
    expect(readdirSync(root)).toHaveLength(2);
    expect(readFileSync(path, 'utf8')).toBe(expected);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('opens a historically oversized v2 registry and persists normal identity changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-note-historical-'));
  try {
    const path = join(root, `notes-${command.origin.vaultId}.json`);
    const historical = migratedRegistry(legacyRegistry(147));
    writeFileSync(path, JSON.stringify(historical));
    const first = historical.notes[0]!;
    const second = historical.notes[1]!;
    const registry = new NoteRegistry(root, command.origin.vaultId);
    expect(registry.lookup(first.path)).toEqual({ ...first, confirmed: false });
    registry.rename(first.path, 'renamed.md');
    registry.bindProperty(first.noteId, 'renamed.md');
    registry.confirmProperty(second.noteId, second.path);
    const newId = registry.enroll('new.md', false);
    expect(registry.lookup('new.md')?.confirmed).toBe(true);
    registry.close();
    const reopened = new NoteRegistry(root, command.origin.vaultId);
    expect(reopened.lookup('renamed.md')).toEqual({ path: 'renamed.md', noteId: first.noteId, identityMode: 'frontmatter', confirmed: false });
    expect(reopened.lookup(second.path)).toEqual({ ...second, identityMode: 'frontmatter', confirmed: false });
    expect(reopened.lookup('new.md')).toEqual({ path: 'new.md', noteId: newId, identityMode: 'device_registry', confirmed: false });
    expect(reopened.lookup(first.path)).toBeUndefined();
    expect(readdirSync(root)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('refuses migration that would exceed the registry byte cap before writing any backup or replacement', () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-note-migration-limit-'));
  try {
    const path = join(root, `notes-${command.origin.vaultId}.json`);
    const original = JSON.stringify(legacyRegistry(164));
    writeFileSync(path, original);
    expect(() => new NoteRegistry(root, command.origin.vaultId)).toThrow('Local note registry is full');
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(readdirSync(root)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('bounds registry reads and writes without increasing the default private JSON limit', () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-note-write-limit-'));
  try {
    const path = join(root, `notes-${command.origin.vaultId}.json`);
    const original = JSON.stringify(migratedRegistry(legacyRegistry(163)));
    writeFileSync(path, original);
    expect(() => readPrivateJson(path)).toThrow('Invalid private state file');
    const registry = new NoteRegistry(root, command.origin.vaultId);
    const first = legacyRegistry(163).notes[0]!;
    expect(registry.enroll(first.path, true)).toBe(first.noteId);
    expect(() => registry.rename('x'.repeat(163), 'x'.repeat(164))).toThrow('Local note registry is full');
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(registry.lookup(first.path)?.confirmed).toBe(true);
    expect(readdirSync(root)).toHaveLength(1);
    registry.rename(first.path, 'renamed.md');
    expect(new NoteRegistry(root, command.origin.vaultId).lookup('renamed.md')?.noteId).toBe(first.noteId);
    const oversized = JSON.stringify(migratedRegistry(legacyRegistry(164)));
    writeFileSync(path, oversized);
    expect(() => new NoteRegistry(root, command.origin.vaultId)).toThrow('Invalid private state file');
    expect(readFileSync(path, 'utf8')).toBe(oversized);
    expect(readdirSync(root)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
