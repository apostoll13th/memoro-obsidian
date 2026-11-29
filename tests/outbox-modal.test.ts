import { expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import type { NoteRegistry } from '../src/note-registry';
import type { OutboxWorker } from '../src/outbox-worker';

const ui = vi.hoisted(() => ({
  rows: [] as { name: string; description: string; settingStyle: Record<string, string>;
    controlStyle: Record<string, string>; buttons: { label: string; click?: () => unknown }[] }[],
}));
vi.mock('obsidian', () => {
  class Element {
    style: Record<string, string> = {};
    empty() { ui.rows.length = 0; }
    createEl() { return new Element(); }
  }
  return {
    Modal: class {
      contentEl = new Element();
      constructor(readonly app: App) {}
      setTitle() {}
      close() {}
    },
    Notice: class {},
    TFile: class {},
    Setting: class {
      settingEl = new Element();
      controlEl = new Element();
      row = { name: '', description: '', settingStyle: this.settingEl.style,
        controlStyle: this.controlEl.style, buttons: [] as { label: string; click?: () => unknown }[] };
      constructor() { ui.rows.push(this.row); }
      setName(name: string) { this.row.name = name; return this; }
      setDesc(description: string) { this.row.description = description; return this; }
      addButton(configure: (button: unknown) => void) {
        const item: { label: string; click?: () => unknown } = { label: '' };
        const button = { setButtonText(label: string) { item.label = label; return button; },
          onClick(click: () => unknown) { item.click = click; return button; } };
        configure(button); this.row.buttons.push(item); return this;
      }
    },
  };
});
import { OutboxModal } from '../src/outbox-modal';

it('keeps delivery descriptions full-width and controls wrapping across the actual retry render', async () => {
  const stopped = 'Outcome unknown — observation paused: Follow permission stopped or superseded in Memoro.';
  const pending = { command: { commandId: 'pending', origin: { title: 'A', noteId: 'note' } }, sent: true };
  const confirmed = { command: { commandId: 'confirmed', origin: { title: 'A', noteId: 'note' } }, receipt: { documentId: 'saved' } };
  let message = 'SCOPE_DENIED', changed: (() => void) | undefined;
  const retry = vi.fn(() => { message = stopped; changed?.(); });
  const unsubscribe = vi.fn();
  const worker = { store: { list: () => [confirmed, pending] },
    subscribe: (listener: () => void) => { changed = listener; return unsubscribe; }, retry,
    message: (entry: unknown) => entry === confirmed ? 'Saved in Memoro' : message } as unknown as OutboxWorker;
  const modal = new OutboxModal({} as App, worker, {} as NoteRegistry);
  modal.onOpen();
  const labels = ['Return to source', 'Check status', 'Retry same operation', 'Discard local tracking…'];
  const queueRows = () => ui.rows.filter(row => row.name === 'A');
  function assertLayout() {
    expect(queueRows()).toHaveLength(2);
    for (const row of queueRows()) {
      expect(row.settingStyle).toMatchObject({ flexDirection: 'column', alignItems: 'stretch' });
      expect(row.controlStyle).toMatchObject({ flexWrap: 'wrap', justifyContent: 'flex-start' });
    }
  }
  assertLayout();
  const retryRow = () => queueRows().find(row => row.buttons.some(b => b.label === 'Retry same operation'))!;
  expect(retryRow().description).toBe('SCOPE_DENIED');
  expect(retryRow().buttons.map(b => b.label)).toEqual(labels);
  await retryRow().buttons.find(b => b.label === 'Retry same operation')!.click!();
  expect(retry).toHaveBeenCalledExactlyOnceWith('pending');
  assertLayout();
  expect(retryRow().description).toBe(stopped);
  expect(retryRow().buttons.map(b => b.label)).toEqual(labels);
  expect(queueRows().find(row => row.description === 'Saved in Memoro')).toBeDefined();
  modal.onClose();
  expect(unsubscribe).toHaveBeenCalledOnce();
});
