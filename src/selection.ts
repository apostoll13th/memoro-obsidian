/** UTF-16 editor positions become Unicode scalar coordinates in an immutable preview. */
export function selectionPreview(text: string, from: number, to: number) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= to || to > text.length) throw new Error('Select a nonempty text passage first.');
  const prefix = text.slice(0, from); const exact = text.slice(from, to); const suffix = text.slice(to);
  const valid = (value: string) => !Array.from(value).some(character => character.length === 1 && /[\uD800-\uDFFF]/u.test(character));
  if (![prefix, exact, suffix].every(valid)) throw new Error('Select complete Unicode characters.');
  if (new TextEncoder().encode(exact).byteLength > 16384) throw new Error('Select at most 16 KiB of text.');
  const before = Array.from(prefix).slice(-256); const after = Array.from(suffix).slice(0, 256);
  const selected = Array.from(exact); const snapshot = before.join('') + exact + after.join('');
  const normalize = (value: string) => value.replace(/\r\n?/gu, '\n').normalize('NFC');
  if (normalize(before.join('')) + normalize(exact) + normalize(after.join('')) !== normalize(snapshot)) throw new Error('Selection splits a combining character or line ending.');
  if (new TextEncoder().encode(normalize(exact)).byteLength > 16384) throw new Error('Normalized passage exceeds 16 KiB.');
  return { snapshot, selection: { start: before.length, end: before.length + selected.length, exact } };
}
