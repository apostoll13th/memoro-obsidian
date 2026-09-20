export interface ScopeNote { readonly path: string; readonly tags: readonly string[] }
export function selectFollowScope(notes: readonly ScopeNote[], input: { kind: 'note' | 'folder' | 'tag'; value: string; exclusions: readonly string[] }): string[] {
  if (notes.length > 10000) throw new Error('Selection is limited to 10,000 metadata entries. Follow individual notes in larger vaults.');
  const value = input.value.trim().replace(/^\/+|\/+$/g, '');
  if (!value) throw new Error('Choose an explicit note, folder or tag.');
  if (input.exclusions.length > 20) throw new Error('Use at most 20 path-prefix exclusions.');
  const excludes = input.exclusions.map(path => path.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean);
  const selected = notes.filter(note => !excludes.some(path => note.path === path || note.path.startsWith(path + '/')) &&
    (input.kind === 'note' ? note.path === value : input.kind === 'folder' ? note.path.startsWith(value + '/')
      : note.tags.includes(value.startsWith('#') ? value : '#' + value))).map(note => note.path);
  if (selected.length > 10) throw new Error('Preview at most ten notes at a time. Narrow the selection or add exclusions.');
  if (selected.length === 0) throw new Error('No notes match this selection after exclusions.');
  return selected.sort();
}
