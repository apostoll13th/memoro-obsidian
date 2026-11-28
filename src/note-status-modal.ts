import { Modal, Notice, Setting, type App, type TFile } from 'obsidian';
import type { ConnectionController } from './connection';
import type { NoteRegistry } from './note-registry';
import type { OutboxWorker } from './outbox-worker';
import type { NoteObserver } from './note-observer';

/** Each modal owns one immutable note context; late reads never update its successor. */
export class NoteStatusModal extends Modal {
  private generation = 0;
  private busy = false;
  private noteId: string | undefined;
  private result: Awaited<ReturnType<ConnectionController['noteStatus']>> | undefined;
  private documents: Awaited<ReturnType<ConnectionController['linkedDocuments']>> | undefined;
  private message = 'Refresh to load current learning status.';
  private closed = false;
  constructor(app: App, private readonly file: TFile, private readonly connection: ConnectionController,
    private readonly registry: NoteRegistry, private readonly outbox: OutboxWorker,
    private readonly capture: (mode: 'learning' | 'source_only') => void, private readonly observer?: NoteObserver) { super(app); }
  onOpen(): void {
    this.setTitle(`Memoro — ${this.file.basename}`);
    const note = this.registry.lookup(this.file.path);
    if (note?.confirmed) this.noteId = note.noteId;
    this.render(); if (this.noteId) void this.load();
  }
  onClose(): void { this.closed = true; this.generation++; this.contentEl.empty(); }
  private render(): void {
    if (this.closed) return;
    this.contentEl.empty();
    const connected = this.connection.state.phase === 'connected';
    this.contentEl.createEl('p', { text: connected ? this.message : 'Disconnected. Connect to Memoro, then refresh.', attr: { role: 'status' } });
    if (this.result) this.contentEl.createEl('p', { text: `${this.result.linkedDocumentCount} linked learning documents · ${this.result.dueItemCount} recall targets due now` });
    else if (this.result === null) this.contentEl.createEl('p', { text: 'This note has no Source in Memoro yet.' });
    const known = this.registry.lookup(this.file.path);
    if (!this.noteId) {
      this.contentEl.createEl('p', { text: known ? 'Confirm the previous note association before reading its status.' : 'Capture a selection to link this note. Your original note will not be edited.' });
      if (known) new Setting(this.contentEl).addButton(button => button.setButtonText('Confirm same linked note').onClick(() => {
        try { this.noteId = this.registry.enroll(this.file.path, true); void this.load(); }
        catch { new Notice('Note identity unavailable. Reload the plugin.'); }
      }));
    }
    const entry = this.outbox.store.list().filter(item => item.command.origin.noteId === this.noteId).at(-1);
    if (entry) this.contentEl.createEl('p', { text: `Last local delivery: ${this.outbox.message(entry)}` });
    if (known && this.observer) {
      const observer = this.observer; const noteId = known.noteId;
      this.contentEl.createEl('p', { text: observer.state(noteId), attr: { role: 'status' } });
      new Setting(this.contentEl).addButton(button => button.setButtonText('Refresh follow permission').setDisabled(!connected).onClick(() => {
        void observer.refreshPermission(noteId).then(() => {
          if (!this.closed && this.registry.lookup(this.file.path)?.noteId === noteId) this.render();
        });
      }));
    }
    new Setting(this.contentEl).addButton(button => button.setButtonText('Add selection').onClick(() => this.capture('learning')))
      .addButton(button => button.setButtonText('Add source only').onClick(() => this.capture('source_only')))
      .addButton(button => button.setButtonText('Open Memoro').setDisabled(!connected).onClick(() => { void this.connection.focusMemoro().catch(() => new Notice('Could not open Memoro. Reconnect and retry.')); }));
    new Setting(this.contentEl).addButton(button => button.setButtonText('Refresh').setDisabled(this.busy || !connected || !this.noteId).onClick(() => { void this.load(); }));
    for (const document of this.documents?.items ?? []) new Setting(this.contentEl).setName(document.title)
      .addButton(button => button.setButtonText('Open linked material').setDisabled(!connected).onClick(() => {
        if (this.noteId) void this.connection.openLinked(this.noteId, document.documentId).catch(() => new Notice('The linked document is unavailable. Refresh before retrying.'));
      }));
    if (this.documents?.nextCursor) new Setting(this.contentEl).addButton(button => button.setButtonText('Next linked documents').setDisabled(this.busy).onClick(() => { void this.load(this.documents?.nextCursor ?? undefined); }));
  }
  private async load(afterId?: string): Promise<void> {
    if (this.closed || this.busy || !this.noteId) return;
    const generation = ++this.generation; const noteId = this.noteId;
    this.busy = true; this.message = 'Loading current learning status…'; this.render();
    try {
      const view = await this.connection.noteView(noteId, afterId);
      if (this.closed || generation !== this.generation) return;
      this.result = view.status; this.documents = view.documents; this.message = 'Current learning status. Refresh after changes in Memoro.';
    } catch { if (!this.closed && generation === this.generation) this.message = 'Status unavailable. Check the connection and refresh; no learning state was changed.'; }
    finally { if (!this.closed && generation === this.generation) { this.busy = false; this.render(); } }
  }
}
