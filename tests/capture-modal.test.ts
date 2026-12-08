import { beforeEach, expect, it, vi } from 'vitest';
import type { App, TFile } from 'obsidian';
import type { ConnectionController } from '../src/connection';
import type { FollowStore } from '../src/follow-store';
import type { NoteRegistry } from '../src/note-registry';
import type { OutboxWorker } from '../src/outbox-worker';
import { selectionPreview } from '../src/selection';

type CreatedElement = {
  tag: string;
  text?: string;
  attr?: Record<string, string>;
  style: Record<string, string>;
};
type Action = { label: string; click?: () => unknown };
const ui = vi.hoisted(() => ({
  elements: [] as CreatedElement[],
  settings: [] as string[],
  textareaValues: [] as string[],
  toggles: [] as boolean[],
  actions: [] as Action[],
  title: '',
}));
vi.mock('obsidian', () => ({
  Modal: class {
    contentEl = {
      createEl: (tag: string, options: Omit<CreatedElement, 'tag' | 'style'>) => {
        const element = { tag, ...options, style: {} };
        ui.elements.push(element);
        return element;
      },
      empty: () => { ui.elements.length = 0; },
    };
    setTitle(title: string) { ui.title = title; }
    close() { (this as unknown as { onClose(): void }).onClose(); }
  },
  Notice: class {},
  Setting: class {
    setName(name: string) { ui.settings.push(name); return this; }
    setDesc() { return this; }
    addToggle(configure: (toggle: { setValue(value: boolean): unknown; onChange(): unknown }) => unknown) {
      const toggle = { setValue(value: boolean) { ui.toggles.push(value); return this; }, onChange() { return this; } };
      configure(toggle); return this;
    }
    addTextArea(configure: (input: { setValue(value: string): unknown; onChange(): unknown }) => unknown) {
      const input = { setValue(value: string) { ui.textareaValues.push(value); return this; }, onChange() { return this; } };
      configure(input); return this;
    }
    addButton(configure: (button: { setButtonText(label: string): unknown }) => unknown) {
      const action: Action = { label: '' };
      const button = {
        setButtonText(label: string) { action.label = label; return this; },
        setCta() { return this; },
        onClick(click: () => unknown) { action.click = click; return this; },
      };
      configure(button); ui.actions.push(action); return this;
    }
  },
}));
import { CaptureModal } from '../src/capture-modal';

beforeEach(() => {
  ui.elements.length = 0; ui.settings.length = 0; ui.textareaValues.length = 0;
  ui.toggles.length = 0; ui.actions.length = 0; ui.title = '';
});

it.each(['learning', 'source_only'] as const)('wraps literal %s capture preview without altering its approval data', mode => {
  const selection = '# Heading\n  **Literal bold** and `code`\n![[long/attachment/image.png]]\n'
    + '[Long link](https://example.invalid/' + 'x'.repeat(100) + ')\nUnicode: Я 📝';
  const prefix = 'Before selection\n';
  const snapshot = prefix + selection + '\nAfter selection';
  const preview = selectionPreview(snapshot, prefix.length, prefix.length + selection.length);
  const enqueue = vi.fn();
  const assertWritable = vi.fn();
  const enroll = vi.fn();
  const outbox = { store: { savedOwner: () => ({ workspaceLabel: 'Synthetic workspace' }), assertWritable }, enqueue };
  const registry = { lookup: () => undefined, enroll };
  const modal = new CaptureModal({} as App, { path: 'Fixture.md' } as TFile, 'Fixture.md', preview,
    {} as ConnectionController, registry as unknown as NoteRegistry, outbox as unknown as OutboxWorker,
    'synthetic-vault', {} as FollowStore, mode);
  modal.onOpen();
  const previews = ui.elements.filter(element => element.tag === 'pre');
  expect(previews).toHaveLength(1);
  expect(previews[0]).toEqual({
    tag: 'pre', text: snapshot, attr: { 'aria-label': 'Exact snapshot preview' },
    style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  });
  expect(ui.elements.some(element => element.text?.includes('Markdown syntax stays literal; embeds are not expanded.'))).toBe(true);
  expect(ui.elements.every(element => element.tag === 'pre' || element.tag === 'p')).toBe(true);
  expect(ui.elements.filter(element => element.tag !== 'pre').every(element => Object.keys(element.style).length === 0)).toBe(true);
  expect(ui.title).toBe(mode === 'learning' ? 'Send selection to Memoro' : 'Save selection as source only');
  expect(ui.settings).toEqual(mode === 'learning' ? ['Create a recall target', 'Hidden answer'] : []);
  expect(ui.textareaValues).toEqual(mode === 'learning' ? [selection] : []);
  expect(ui.toggles).toEqual(mode === 'learning' ? [true] : []);
  expect(ui.actions.map(action => action.label)).toEqual(['Cancel', 'Approve and queue']);
  expect(preview.snapshot).toBe(snapshot);
  expect(preview.selection.exact).toBe(selection);
  ui.actions[0]!.click!();
  expect(ui.elements).toEqual([]);
  expect(enqueue).not.toHaveBeenCalled();
  expect(assertWritable).not.toHaveBeenCalled();
  expect(enroll).not.toHaveBeenCalled();
});
