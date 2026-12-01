import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { readPrivateJson, writePrivateJson, assertStateVersion, migratePrivateJson } from './device-state';
const record = z.strictObject({ path: z.string().min(1).max(2048), noteId: z.uuid(), identityMode: z.enum(['device_registry', 'frontmatter']).default('device_registry') });
const maxNotes = 10000;
// Reserve the maximum serialized growth of a previously accepted v1 registry.
const maxRegistryBytes = 2 * 1024 * 1024 + maxNotes * Buffer.byteLength(',"identityMode":"device_registry"');
const schema = z.strictObject({ version: z.literal(2), notes: z.array(record).max(maxNotes) });

function assertRegistrySize(registry: z.infer<typeof schema>): void {
  if (Buffer.byteLength(JSON.stringify(registry)) > maxRegistryBytes) throw new Error('Local note registry is full');
}

/** Path is only a navigation hint. A prior-session path requires explicit owner confirmation. */
export class NoteRegistry {
  private readonly path: string;
  private records: z.infer<typeof record>[];
  private readonly confirmed = new Set<string>();
  private closed = false;
  constructor(directory: string, vaultId: string) {
    this.path = join(directory, `notes-${z.uuid().parse(vaultId)}.json`);
    const stored = readPrivateJson(this.path, maxRegistryBytes);
    assertStateVersion(stored, 'Note registry', [1, 2]);
    const legacy = stored !== undefined && (stored as { version: number }).version === 1;
    const parsed = schema.parse(stored === undefined ? { version: 2, notes: [] }
      : legacy ? { ...(stored as object), version: 2 } : stored);
    assertRegistrySize(parsed);
    this.records = parsed.notes;
    if (new Set(this.records.map(item => item.path)).size !== this.records.length ||
      new Set(this.records.map(item => item.noteId)).size !== this.records.length) throw new Error('Conflicting local note identities');
    if (legacy) migratePrivateJson(this.path, stored, parsed);
  }
  find(noteId: string) {
    const entry = this.records.find(item => item.noteId === noteId);
    return entry ? { ...entry, confirmed: this.confirmed.has(noteId) } : undefined;
  }
  lookup(path: string) {
    const entry = this.records.find(item => item.path === path);
    return entry ? { ...entry, confirmed: this.confirmed.has(entry.noteId) } : undefined;
  }
  enroll(path: string, reuse: boolean): string {
    if (this.closed) throw new Error('Note registry is unavailable; reload the plugin');
    const existing = this.lookup(path);
    if (existing && reuse) { this.confirmed.add(existing.noteId); return existing.noteId; }
    const noteId = randomUUID();
    this.save([...this.records.filter(item => item.path !== path), { path, noteId, identityMode: 'device_registry' }]);
    this.confirmed.add(noteId); return noteId;
  }
  confirmProperty(noteId: string, path: string): void {
    z.uuid().parse(noteId);
    if (this.records.some(item => item.noteId === noteId && item.path !== path && this.confirmed.has(noteId))) throw new Error('This identity is already confirmed at another path. Resolve the duplicate first.');
    this.save([...this.records.filter(item => item.path !== path && item.noteId !== noteId), { path, noteId, identityMode: 'frontmatter' }]);
    this.confirmed.add(noteId);
  }
  bindProperty(noteId: string, path: string): void {
    const existing = this.records.find(item => item.noteId === noteId);
    if (!existing || this.records.some(item => item.path === path && item.noteId !== noteId)) throw new Error('Resolve conflicting note identity before relinking.');
    this.save(this.records.map(item => item.noteId === noteId ? { ...item, path, identityMode: 'frontmatter' } : item));
    this.confirmed.add(noteId);
  }
  rename(oldPath: string, newPath: string): void {
    const moved = this.records.map(item => item.path === oldPath || item.path.startsWith(oldPath + '/')
      ? { ...item, path: newPath + item.path.slice(oldPath.length) } : item);
    if (new Set(moved.map(item => item.path)).size !== moved.length) throw new Error('Destination note identity already exists; explicit relinking is required');
    if (moved.some((item, index) => item.path !== this.records[index]?.path)) this.save(moved);
  }

  forgetLiveIdentity(path: string): void {
    const existing = this.lookup(path); if (existing) this.confirmed.delete(existing.noteId);
  }
  close(): void { this.closed = true; this.confirmed.clear(); }
  private save(notes: z.infer<typeof record>[]): void {
    if (this.closed) throw new Error('Note registry is unavailable; reload the plugin');
    const next = schema.parse({ version: 2, notes });
    assertRegistrySize(next);
    try { writePrivateJson(this.path, next); } catch { this.closed = true; throw new Error('Note identity could not be saved. Reload the plugin.'); }
    this.records = next.notes;
  }
}
