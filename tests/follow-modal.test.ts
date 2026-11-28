import { beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { App, TFile } from 'obsidian';
import type { ConnectionController } from '../src/connection';
import type { FollowStore } from '../src/follow-store';
import type { NoteObserver } from '../src/note-observer';
import type { NoteRegistry } from '../src/note-registry';
import type { OutboxWorker } from '../src/outbox-worker';

const ui = vi.hoisted(() => ({ buttons: [] as { label: string; click: (() => unknown) | undefined }[], texts: [] as string[] }));
vi.mock('obsidian', () => {
  class Element {
    empty() {}
    createDiv() { return new Element(); }
    createEl(_tag: string, options: { text?: string }) { if (options.text) ui.texts.push(options.text); return new Element(); }
    setText(text: string) { ui.texts.push(text); }
  }
  return {
    MarkdownView: class {},
    Modal: class {
      contentEl = new Element();
      constructor(readonly app: App) {}
      setTitle() {}
      close() { (this as unknown as { onClose(): void }).onClose(); }
    },
    Notice: class { constructor(text: string) { ui.texts.push(text); } },
    Setting: class {
      setName() { return this; }
      setDesc() { return this; }
      addToggle(configure: (toggle: unknown) => void) { configure({ onChange() {} }); return this; }
      addButton(configure: (button: unknown) => void) {
        const item = { label: '', click: undefined as (() => unknown) | undefined };
        const button = { setButtonText(label: string) { item.label = label; return button; },
          setCta() { return button; }, onClick(click: () => unknown) { item.click = click; return button; } };
        configure(button); ui.buttons.push(item); return this;
      }
    },
  };
});
import { FollowModal } from '../src/follow-modal';

beforeEach(() => { ui.buttons = []; ui.texts = []; });
function modalFixture(withPending: boolean) {
  const noteId = randomUUID(); const connectionId = randomUUID(); const workspaceEpoch = randomUUID();
  const file = { path: 'Note.md', stat: { size: 7 } } as TFile;
  const read = vi.fn(async () => '# Saved');
  const app = { vault: { getName: () => 'Test', getAbstractFileByPath: () => file, read },
    workspace: { getActiveViewOfType: () => null }, metadataCache: { getFileCache: () => ({}) } } as unknown as App;
  const command = { protocolVersion: 1, operation: 'follow', commandId: randomUUID(), connectionId, workspaceEpoch, noteId, identityMode: 'device_registry' };
  const prepare = vi.fn(); const discardPending = vi.fn();
  const follows = { list: () => [], pending: () => withPending ? [{ command, path: file.path }] : [], prepare, discardPending } as unknown as FollowStore;
  const connection = { state: { phase: 'connected', connectionId, workspaceEpoch, workspaceLabel: 'Test',
    grantedScopes: ['observe'], capabilities: ['observe_note'] } } as unknown as ConnectionController;
  const enroll = vi.fn(() => noteId);
  const registry = { lookup: () => ({ noteId, confirmed: true, identityMode: 'device_registry' }), find: () => ({ noteId, identityMode: 'device_registry' }), enroll } as unknown as NoteRegistry;
  const refreshPermission = vi.fn(async () => 'No active follow permission in Memoro.');
  const resolvePermission = vi.fn(async () => ({ message: 'Permission command receipt recorded. No active follow permission in Memoro.', canActivate: () => false }));
  const changed = vi.fn();
  const observer = { state: () => 'Waiting to verify follow permission.', refreshPermission, resolvePermission, changed } as unknown as NoteObserver;
  const confirmFile = vi.fn(); const wake = vi.fn();
  const outbox = { wake, store: { list: () => [] } } as unknown as OutboxWorker;
  const modal = new FollowModal(app, file, connection, follows, registry, observer, outbox, confirmFile, () => undefined);
  const click = (label: string) => ui.buttons.find(button => button.label === label)!.click!();
  return { modal, click, command, noteId, read, refreshPermission, resolvePermission, prepare, discardPending, enroll, changed, confirmFile, wake };
}

it('opens and refreshes the Follow status without reading saved text or sending a permission command', async () => {
  const f = modalFixture(false); f.modal.onOpen();
  expect(f.read).not.toHaveBeenCalled(); expect(f.resolvePermission).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(ui.texts).toContain('No active follow permission in Memoro.'));
  expect(f.refreshPermission).toHaveBeenCalledExactlyOnceWith(f.noteId);
  f.click('Refresh follow permission'); await vi.waitFor(() => expect(f.refreshPermission).toHaveBeenCalledTimes(2));
  expect(f.read).not.toHaveBeenCalled(); expect(f.resolvePermission).not.toHaveBeenCalled();
  expect(f.prepare).not.toHaveBeenCalled(); expect(f.confirmFile).not.toHaveBeenCalled(); expect(f.changed).not.toHaveBeenCalled();
  f.modal.onClose();
});

it('recovers the original pending permission without previewing or confirming a stopped note', async () => {
  const f = modalFixture(true); f.modal.onOpen(); f.click('Recover pending permission');
  await vi.waitFor(() => expect(ui.texts).toContain('Permission command receipt recorded. No active follow permission in Memoro.'));
  expect(f.resolvePermission).toHaveBeenCalledExactlyOnceWith(f.command, f.noteId, expect.any(Function));
  expect(f.read).not.toHaveBeenCalled(); expect(f.prepare).not.toHaveBeenCalled(); expect(f.discardPending).not.toHaveBeenCalled();
  expect(f.enroll).not.toHaveBeenCalled(); expect(f.confirmFile).not.toHaveBeenCalled(); expect(f.changed).not.toHaveBeenCalled(); expect(f.wake).not.toHaveBeenCalled();
});

it('requires an explicit whole-note preview before creating a fresh Follow and respects a stopped receipt', async () => {
  const f = modalFixture(false); f.modal.onOpen(); f.click('Approve whole note and follow');
  await vi.waitFor(() => expect(ui.texts).toContain('Preview the saved note for this connection before approving.'));
  expect(f.read).not.toHaveBeenCalled(); expect(f.prepare).not.toHaveBeenCalled();
  f.click('Preview saved note'); await vi.waitFor(() => expect(ui.texts).toContain('# Saved'));
  f.click('Approve whole note and follow');
  await vi.waitFor(() => expect(ui.texts).toContain('Permission command receipt recorded. No active follow permission in Memoro.'));
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(f.prepare).toHaveBeenCalledTimes(1);
  expect(f.resolvePermission).toHaveBeenCalledWith(expect.objectContaining({ operation: 'follow', noteId: f.noteId }), f.noteId, expect.any(Function));
  expect(f.confirmFile).not.toHaveBeenCalled(); expect(f.changed).not.toHaveBeenCalled();
});
