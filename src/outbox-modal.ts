import { Modal, Notice, Setting, TFile, type App, type ButtonComponent } from 'obsidian';
import type { NoteRegistry } from './note-registry';
import type { OutboxWorker } from './outbox-worker';

export class OutboxModal extends Modal {
  private closed = false;
  private child: Modal | undefined;
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private registerButton(button: ButtonComponent, key: string, description?: string): ButtonComponent {
    button.buttonEl.setAttribute('data-memoro-queue-action', key);
    if (description) button.buttonEl.setAttribute('aria-describedby', description);
    this.buttons.set(key, button.buttonEl);
    return button;
  }
  private restoreAction(key: string): void {
    if (!this.closed) (this.buttons.get(key) ?? this.buttons.get('export'))?.focus();
  }
  private showChild(modal: Modal, opener: string): void {
    this.child?.close();
    this.child = modal;
    modal.setCloseCallback(() => {
      if (this.child !== modal) return;
      this.child = undefined;
      this.restoreAction(opener);
    });
    modal.open();
  }
  private unsubscribe: (() => void) | undefined;
  constructor(app: App, private readonly worker: OutboxWorker, private readonly registry: NoteRegistry) { super(app); }
  onOpen(): void { this.setTitle('Memoro delivery queue'); this.unsubscribe = this.worker.subscribe(() => this.render()); this.render(); }
  onClose(): void { this.closed = true; this.child?.close(); this.child = undefined; this.unsubscribe?.(); this.buttons.clear(); this.contentEl.empty(); }
  private render(): void {
    if (this.closed) return;
    const active = this.contentEl.ownerDocument.activeElement;
    const focusedAction = active && this.contentEl.contains(active) ? active.getAttribute('data-memoro-queue-action') : null;
    this.buttons.clear();
    this.contentEl.empty();
    this.contentEl.createEl('p', { text: 'Approved text is stored on this device outside your vault. Keep this queue until delivery is confirmed. No access tokens are stored or exported.' });
    new Setting(this.contentEl).setName('Export queue').setDesc('The download contains the approved text. Keep it private.')
      .addButton(button => this.registerButton(button, 'export').setButtonText('Export JSON').onClick(() => {
        const url = URL.createObjectURL(new Blob([this.worker.store.exportJson()], { type: 'application/json' }));
        const link = this.contentEl.createEl('a', { attr: { href: url, download: 'memoro-outbox.json' } });
        link.click(); link.remove(); URL.revokeObjectURL(url);
      }));
    const entries = this.worker.store.list();
    this.contentEl.createEl('p', { text: `${entries.length} / 100 operations. Maximum 16 MiB. Clear confirmed entries to free space.`, attr: { role: 'status' } });
    for (const entry of entries) {
      const id = entry.command.commandId;
      const row = new Setting(this.contentEl).setName(entry.command.origin.title).setDesc(this.worker.message(entry));
      row.nameEl.id = `memoro-queue-name-${id}`;
      row.descEl.id = `memoro-queue-status-${id}`;
      const description = `${row.nameEl.id} ${row.descEl.id}`;
      const key = (label: string) => `${id}:${label}`;
      const rowButton = (button: ButtonComponent, label: string) => this.registerButton(button, key(label), description).setButtonText(label);
      // Obsidian's horizontal Setting layout can shrink the status to zero
      // width when the queue offers several actions. Keep status above them.
      row.settingEl.style.flexDirection = 'column';
      row.settingEl.style.alignItems = 'stretch';
      row.controlEl.style.flexWrap = 'wrap';
      row.controlEl.style.justifyContent = 'flex-start';
      const action = async (run: () => void | Promise<void>) => {
        try { await run(); } catch (error) { new Notice(error instanceof Error ? error.message : 'Queue operation failed.'); }
        this.render();
      };
      row.addButton(button => rowButton(button, 'Return to source').onClick(() => this.showChild(new ReturnToNoteModal(this.app, this.registry, entry.command.origin.noteId), key('Return to source'))));
      if (entry.receipt) {
        if (entry.receipt.documentId) row.addButton(button => rowButton(button, 'Open in Memoro').onClick(() => action(() => this.worker.openResult(entry))));
        row.addButton(button => rowButton(button, 'Clear confirmed').onClick(() => action(() => this.worker.store.removeAcknowledged(id))));
      }
      else {
        row.addButton(button => rowButton(button, 'Check status').onClick(() => action(() => this.worker.checkStatus(id))));
        row.addButton(button => rowButton(button, 'Retry same operation').onClick(() => action(() => this.worker.retry(id))));
        if (!entry.sent) row.addButton(button => rowButton(button, 'Cancel unsent').onClick(() => action(() => this.worker.store.cancelUnsent(id))));
        else row.addButton(button => rowButton(button, 'Discard local tracking…').onClick(() => {
          this.showChild(new DiscardModal(this.app, () => action(() => this.worker.discardTracking(id))), key('Discard local tracking…'));
        }));
      }
    }
    if (focusedAction) this.restoreAction(focusedAction);
  }
}
class DiscardModal extends Modal {
  private retired = false;
  private approved = false;
  constructor(app: App, private readonly discard: () => Promise<void>) { super(app); }
  onOpen(): void {
    this.setTitle('Discard local tracking?');
    this.contentEl.createEl('p', { text: 'This does not cancel the remote operation. Memoro may already have saved it or may still finish it. Export the queue and check Memoro before creating it again.' });
    const actions = new Setting(this.contentEl);
    actions.settingEl.style.flexDirection = 'column';
    actions.settingEl.style.alignItems = 'stretch';
    Object.assign(actions.controlEl.style, {
      minWidth: '0', flexWrap: 'wrap', justifyContent: 'flex-start', padding: '4px',
    });
    const wrappingButton = (button: ButtonComponent): ButtonComponent => {
      Object.assign(button.buttonEl.style, {
        boxSizing: 'border-box', minWidth: '0', maxWidth: '100%', whiteSpace: 'normal',
        overflowWrap: 'anywhere', height: 'auto', minHeight: 'var(--input-height)',
      });
      return button;
    };
    actions.addButton(button => wrappingButton(button).setButtonText('Keep tracking').onClick(() => this.close()))
      .addButton(button => wrappingButton(button).setButtonText('Discard tracking anyway').setWarning().onClick(async () => {
        if (this.retired || this.approved) return;
        this.approved = true;
        button.setDisabled(true);
        await this.discard();
        if (!this.retired) this.close();
      }));
  }
  onClose(): void { this.retired = true; this.contentEl.empty(); }
}

class ReturnToNoteModal extends Modal {
  constructor(app: App, private readonly registry: NoteRegistry, private readonly noteId: string) { super(app); }
  onOpen(): void {
    this.setTitle('Return to source note');
    const note = this.registry.find(this.noteId);
    if (!note) { this.contentEl.createEl('p', { text: 'The original note association is unavailable on this device. Locate it explicitly; the saved learning material remains in Memoro.' }); return; }
    this.contentEl.createEl('p', { text: note.path });
    this.contentEl.createEl('p', { text: note.confirmed ? 'Open the linked note in this vault.' : 'After a restart, confirm that this path still belongs to the original note. A path alone does not prove identity.' });
    new Setting(this.contentEl).addButton(button => button.setButtonText(note.confirmed ? 'Open note' : 'Confirm same note and open').onClick(async () => {
      try {
        const current = this.registry.find(this.noteId);
        if (!current || current.path !== note.path) throw new Error('Note association changed; reopen the source action.');
        const file = this.app.vault.getAbstractFileByPath(note.path);
        if (!(file instanceof TFile)) throw new Error('The source note is unavailable at this path.');
        this.registry.enroll(note.path, true);
        await this.app.workspace.getLeaf(false).openFile(file); this.close();
      } catch (error) { new Notice(error instanceof Error ? error.message : 'Cannot open source note.'); }
    }));
  }
  onClose(): void { this.contentEl.empty(); }
}
