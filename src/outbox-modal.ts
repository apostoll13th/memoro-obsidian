import { Modal, Notice, Setting, TFile, type App } from 'obsidian';
import type { NoteRegistry } from './note-registry';
import type { OutboxWorker } from './outbox-worker';

export class OutboxModal extends Modal {
  private closed = false;
  private child: Modal | undefined;
  private showChild(modal: Modal): void { this.child?.close(); this.child = modal; modal.open(); }
  private unsubscribe: (() => void) | undefined;
  constructor(app: App, private readonly worker: OutboxWorker, private readonly registry: NoteRegistry) { super(app); }
  onOpen(): void { this.setTitle('Memoro delivery queue'); this.unsubscribe = this.worker.subscribe(() => this.render()); this.render(); }
  onClose(): void { this.closed = true; this.child?.close(); this.child = undefined; this.unsubscribe?.(); this.contentEl.empty(); }
  private render(): void {
    if (this.closed) return;
    this.contentEl.empty();
    this.contentEl.createEl('p', { text: 'Approved text is stored on this device outside your vault. Keep this queue until delivery is confirmed. No access tokens are stored or exported.' });
    new Setting(this.contentEl).setName('Export queue').setDesc('The download contains the approved text. Keep it private.')
      .addButton(button => button.setButtonText('Export JSON').onClick(() => {
        const url = URL.createObjectURL(new Blob([this.worker.store.exportJson()], { type: 'application/json' }));
        const link = this.contentEl.createEl('a', { attr: { href: url, download: 'memoro-outbox.json' } });
        link.click(); link.remove(); URL.revokeObjectURL(url);
      }));
    const entries = this.worker.store.list();
    this.contentEl.createEl('p', { text: `${entries.length} / 100 operations. Maximum 16 MiB. Clear confirmed entries to free space.`, attr: { role: 'status' } });
    for (const entry of entries) {
      const id = entry.command.commandId;
      const row = new Setting(this.contentEl).setName(entry.command.origin.title).setDesc(this.worker.message(entry));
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
      row.addButton(button => button.setButtonText('Return to source').onClick(() => this.showChild(new ReturnToNoteModal(this.app, this.registry, entry.command.origin.noteId))));
      if (entry.receipt) {
        if (entry.receipt.documentId) row.addButton(button => button.setButtonText('Open in Memoro').onClick(() => action(() => this.worker.openResult(entry))));
        row.addButton(button => button.setButtonText('Clear confirmed').onClick(() => action(() => this.worker.store.removeAcknowledged(id))));
      }
      else {
        row.addButton(button => button.setButtonText('Check status').onClick(() => action(() => this.worker.checkStatus(id))));
        row.addButton(button => button.setButtonText('Retry same operation').onClick(() => action(() => this.worker.retry(id))));
        if (!entry.sent) row.addButton(button => button.setButtonText('Cancel unsent').onClick(() => action(() => this.worker.store.cancelUnsent(id))));
        else row.addButton(button => button.setButtonText('Discard local tracking…').onClick(() => {
          this.showChild(new DiscardModal(this.app, () => action(() => this.worker.discardTracking(id))));
        }));
      }
    }
  }
}
class DiscardModal extends Modal {
  constructor(app: App, private readonly discard: () => Promise<void>) { super(app); }
  onOpen(): void {
    this.setTitle('Discard local tracking?');
    this.contentEl.createEl('p', { text: 'This does not cancel the remote operation. Memoro may already have saved it or may still finish it. Export the queue and check Memoro before creating it again.' });
    new Setting(this.contentEl).addButton(button => button.setButtonText('Keep tracking').onClick(() => this.close()))
      .addButton(button => button.setButtonText('Discard tracking anyway').onClick(async () => { await this.discard(); this.close(); }));
  }
  onClose(): void { this.contentEl.empty(); }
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
