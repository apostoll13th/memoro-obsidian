import { z } from 'zod';

export interface NoteMetadata { path: string; identity: unknown; ready: boolean }
/** Partial inventories prove nothing. Payloads contain metadata only, never note text. */
export async function uniqueNoteIdentities<T>(notes: readonly T[], readMetadata: (note: T) => NoteMetadata, current: () => boolean,
  yieldBatch: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 0)), now = Date.now): Promise<Map<string, string>> {
  if (notes.length > 10000) throw new Error('Identity inventory exceeds 10,000 notes.');
  const start = now(); const unique = new Map<string, string>(); const duplicates = new Set<string>();
  for (let index = 0; index < notes.length; index++) {
    if (index > 0 && index % 100 === 0) await yieldBatch();
    if (!current() || now() - start > 5000) throw new Error('Identity inventory changed or timed out.');
    const note = readMetadata(notes[index]!);
    if (!note.ready) throw new Error('Wait for complete note metadata before following properties.');
    if (note.identity === undefined) continue;
    const id = z.uuid().safeParse(note.identity);
    if (!id.success) continue;
    if (unique.has(id.data)) duplicates.add(id.data); else unique.set(id.data, note.path);
  }
  if (!current() || now() - start > 5000) throw new Error('Identity inventory changed or timed out.');
  for (const duplicate of duplicates) unique.delete(duplicate);
  return unique;
}
