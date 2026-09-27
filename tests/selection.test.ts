import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { selectionPreview } from '../src/selection';
import { NoteRegistry } from '../src/note-registry';
import { obsidianCommandSchema } from '../src/protocol-v1';
import fixture from './fixtures/obsidian-v1.json';

it('previews the exact selected repeated quote using scalar offsets and bounded context', () => {
  const text = 'x'.repeat(300) + 'A😀é A😀é' + 'y'.repeat(300);
  const from = text.lastIndexOf('A😀é');
  const preview = selectionPreview(text, from, from + 'A😀é'.length);
  expect(preview.selection).toEqual({ start: 256, end: 260, exact: 'A😀é' });
  expect(Array.from(preview.snapshot)).toHaveLength(516);
  expect(obsidianCommandSchema.parse({ ...fixture, ...preview, answer: '😀' })).toMatchObject({ answer: '😀' });
  expect(() => obsidianCommandSchema.parse({ ...fixture, ...preview, answer: 'missing' })).toThrow();
  expect(() => selectionPreview('😀', 0, 1)).toThrow('Unicode');
  expect(() => selectionPreview('é', 1, 2)).toThrow('combining');
  expect(() => selectionPreview('\r\n', 1, 2)).toThrow('line ending');
  expect(() => selectionPreview('x'.repeat(16385), 0, 16385)).toThrow('16 KiB');
});
it('retains device note identity across explicit reuse and file/folder rename without inferring identity after restart', () => {
  const root = mkdtempSync(join(tmpdir(), 'note-registry-test-')); const vault = crypto.randomUUID();
  try {
    const registry = new NoteRegistry(root, vault);
    const first = registry.enroll('Notes/A.md', false);
    expect(registry.enroll('Notes/A.md', true)).toBe(first);
    registry.rename('Notes', 'Moved'); expect(registry.find(first)?.path).toBe('Moved/A.md');
    registry.rename('Moved/A.md', 'Moved/B.md'); expect(registry.find(first)?.confirmed).toBe(true);
    const reopened = new NoteRegistry(root, vault);
    expect(reopened.find(first)?.confirmed).toBe(false);
    expect(reopened.enroll('Moved/B.md', true)).toBe(first);
    reopened.forgetLiveIdentity('Moved/B.md'); expect(reopened.find(first)?.confirmed).toBe(false);
    const copy = reopened.enroll('Moved/B.md', false); expect(copy).not.toBe(first);
    expect(reopened.find(first)).toBeUndefined();
    reopened.enroll('Moved/C.md', false);
    expect(() => reopened.rename('Moved/C.md', 'Moved/B.md')).toThrow('identity');
    reopened.close(); expect(() => reopened.enroll('Moved/B.md', true)).toThrow('reload');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('retains raw Markdown context, including formatting, links and embeds', () => {
  const text = '# Title\r\n**before** [quote](https://example.test) _after_ ![[image.png]]';
  const start = text.indexOf('quote');
  const preview = selectionPreview(text, start, start + 5);
  expect(preview.snapshot).toBe(text);
  expect(preview.selection.exact).toBe('quote');
  expect(Array.from(preview.snapshot).slice(0, preview.selection.start).join('')).toContain('**before** [');
  expect(Array.from(preview.snapshot).slice(preview.selection.end).join('')).toContain('](https://example.test)');
});
