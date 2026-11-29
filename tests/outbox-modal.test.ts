import { beforeEach, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import type { NoteRegistry } from '../src/note-registry';
import type { OutboxWorker } from '../src/outbox-worker';

type Button = { label: string; click?: () => unknown; element: UiElement; disabled: boolean };
type UiElement = {
  parent: UiElement | undefined; children: UiElement[]; style: Record<string, string>;
  id: string; attributes: Map<string, string>; ownerDocument: { activeElement: UiElement | null };
  contains(element: UiElement): boolean; getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void; focus(): void; empty(): void; createEl(): UiElement;
};
type UiRow = { container: UiElement; name: string; description: string; settingStyle: Record<string, string>;
  controlStyle: Record<string, string>; buttons: Button[] };
type UiModal = { contentEl: UiElement; previous: UiElement | null; open(): void; close(): void };
const ui = vi.hoisted(() => ({
  rows: [] as UiRow[],
  document: { activeElement: null as UiElement | null },
  modals: [] as UiModal[],
}));
vi.mock('obsidian', () => {
  class Element implements UiElement {
    parent: UiElement | undefined;
    children: UiElement[] = [];
    style: Record<string, string> = {};
    attributes = new Map<string, string>();
    id = '';
    ownerDocument = ui.document;
    contains(element: UiElement): boolean { return element === this || this.children.some(child => child.contains(element)); }
    getAttribute(name: string) { return this.attributes.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attributes.set(name, value); }
    focus() { ui.document.activeElement = this; }
    empty() {
      if (ui.document.activeElement && this.contains(ui.document.activeElement)) ui.document.activeElement = null;
      ui.rows = ui.rows.filter(row => !this.contains(row.container));
      for (const child of this.children) child.parent = undefined;
      this.children = [];
    }
    createEl() {
      const child = new Element();
      child.parent = this;
      this.children.push(child);
      return child;
    }
  }
  return {
    Modal: class implements UiModal {
      contentEl = new Element();
      previous: UiElement | null = null;
      private closeCallback: (() => void) | undefined;
      constructor(readonly app: App) {}
      setTitle() {}
      setCloseCallback(callback: () => void) { this.closeCallback = callback; return this; }
      open() {
        this.previous = ui.document.activeElement;
        ui.modals.push(this);
        (this as unknown as { onOpen(): void }).onOpen();
        ui.rows.find(row => this.contentEl.contains(row.container))?.buttons[0]?.element.focus();
      }
      close() {
        const index = ui.modals.indexOf(this);
        if (index === -1) return;
        ui.modals.splice(index, 1);
        (this as unknown as { onClose(): void }).onClose();
        this.closeCallback?.();
        if (this.previous && ui.rows.some(row => row.container.contains(this.previous!))) this.previous.focus();
      }
    },
    Notice: class {},
    TFile: class {},
    Setting: class {
      settingEl: UiElement;
      nameEl: UiElement;
      descEl: UiElement;
      controlEl: UiElement;
      row: UiRow;
      constructor(container: UiElement) {
        this.settingEl = container.createEl();
        this.nameEl = this.settingEl.createEl();
        this.descEl = this.settingEl.createEl();
        this.controlEl = this.settingEl.createEl();
        this.row = { container: this.settingEl, name: '', description: '', settingStyle: this.settingEl.style,
          controlStyle: this.controlEl.style, buttons: [] };
        ui.rows.push(this.row);
      }
      setName(name: string) { this.row.name = name; return this; }
      setDesc(description: string) { this.row.description = description; return this; }
      addButton(configure: (button: unknown) => void) {
        const item: Button = { label: '', element: this.controlEl.createEl(), disabled: false };
        const button = { buttonEl: item.element,
          setButtonText(label: string) { item.label = label; return button; },
          onClick(click: () => unknown) { item.click = click; return button; },
          setWarning() { return button; },
          setDisabled(value: boolean) { item.disabled = value; return button; },
        };
        configure(button); this.row.buttons.push(item); return this;
      }
    },
  };
});
import { OutboxModal } from '../src/outbox-modal';
beforeEach(() => {
  ui.rows = [];
  ui.modals = [];
  ui.document.activeElement = null;
});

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

it('returns keyboard focus to the same command action and associates each control with its current status', async () => {
  const pending = { command: { commandId: 'pending', origin: { title: 'A', noteId: 'note' } }, sent: true };
  const second = { command: { commandId: 'second', origin: { title: 'A', noteId: 'note' } }, sent: true };
  let entries = [pending, second];
  let notify: () => void = () => undefined;
  let status = 'Outcome unknown';
  const retry = vi.fn(() => { status = 'Outcome unknown — stopped'; notify(); });
  const worker = { store: { list: () => entries }, subscribe: (callback: () => void) => { notify = callback; return () => undefined; },
    retry, message: () => status } as unknown as OutboxWorker;
  const modal = new OutboxModal({} as App, worker, {} as NoteRegistry);
  modal.onOpen();
  const actions = () => ui.rows.flatMap(row => row.buttons);
  const button = (key: string) => actions().find(item => item.element.getAttribute('data-memoro-queue-action') === key)!;
  const old = button('second:Retry same operation');
  old.element.focus();
  await old.click!();
  expect(retry).toHaveBeenCalledExactlyOnceWith('second');
  const current = button('second:Retry same operation');
  expect(current.element).not.toBe(old.element);
  expect(ui.document.activeElement).toBe(current.element);
  expect(current.element.getAttribute('aria-describedby')).toBe('memoro-queue-name-second memoro-queue-status-second');
  entries = [pending];
  notify();
  expect(ui.document.activeElement).toBe(button('export').element);
  modal.onClose();
});

it('safe confirmation default, Keep tracking and Escape preserve unknown tracking and restore the current opener after a rerender', async () => {
  const pending = { command: { commandId: 'pending', origin: { title: 'A', noteId: 'note' } }, sent: true };
  const discard = vi.fn();
  let notify: () => void = () => undefined;
  const worker = { store: { list: () => [pending] }, subscribe: (callback: () => void) => { notify = callback; return () => undefined; },
    discardTracking: discard, message: () => 'Outcome unknown' } as unknown as OutboxWorker;
  const modal = new OutboxModal({} as App, worker, {} as NoteRegistry);
  modal.open();
  const action = (label: string) => ui.rows.flatMap(row => row.buttons).find(button => button.label === label)!;
  for (const closeWithEscape of [false, true]) {
    const opener = action('Discard local tracking…');
    opener.element.focus();
    opener.click!();
    const child = ui.modals.at(-1)!;
    const keep = action('Keep tracking');
    const destructive = action('Discard tracking anyway');
    const confirmation = ui.rows.find(row => row.buttons.includes(keep))!;
    expect(confirmation.buttons.map(button => button.label)).toEqual(['Keep tracking', 'Discard tracking anyway']);
    expect(confirmation.settingStyle).toMatchObject({ flexDirection: 'column', alignItems: 'stretch' });
    expect(confirmation.controlStyle).toMatchObject({
      minWidth: '0', flexWrap: 'wrap', justifyContent: 'flex-start', padding: '4px',
    });
    for (const button of [keep, destructive]) {
      expect(button.element.style).toMatchObject({
        boxSizing: 'border-box', minWidth: '0', maxWidth: '100%', whiteSpace: 'normal',
        overflowWrap: 'anywhere', height: 'auto', minHeight: 'var(--input-height)',
      });
    }
    const late = destructive.click!;
    expect(ui.document.activeElement).toBe(keep.element);
    notify();
    expect(ui.document.activeElement).toBe(keep.element);
    if (closeWithEscape) child.close(); // models the installed host's Escape -> close
    else keep.click!();
    expect(ui.document.activeElement).toBe(action('Discard local tracking…').element);
    await late();
    expect(discard).not.toHaveBeenCalled();
  }
  const opener = action('Discard local tracking…');
  opener.element.focus(); opener.click!();
  const late = action('Discard tracking anyway').click!;
  modal.close();
  await late();
  expect(discard).not.toHaveBeenCalled();
  expect(ui.modals).toHaveLength(0);
});

it('a deliberate approval on the disposable policy invokes exactly one discard even with repeated activation', async () => {
  const pending = { command: { commandId: 'pending', origin: { title: 'A', noteId: 'note' } }, sent: true };
  const discard = vi.fn();
  const worker = { store: { list: () => [pending] }, subscribe: () => () => undefined,
    discardTracking: discard, message: () => 'Outcome unknown' } as unknown as OutboxWorker;
  const modal = new OutboxModal({} as App, worker, {} as NoteRegistry);
  modal.open();
  const action = (label: string) => ui.rows.flatMap(row => row.buttons).find(b => b.label === label)!;
  action('Discard local tracking…').element.focus();
  action('Discard local tracking…').click!();
  const approve = action('Discard tracking anyway').click!;
  await Promise.all([approve(), approve()]);
  expect(discard).toHaveBeenCalledExactlyOnceWith('pending');
  modal.close();
});
