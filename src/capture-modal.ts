import type { FollowStore } from './follow-store';
import { retireReplacedNote } from './retire-replaced-note';
import { Modal, Notice, Setting, type App, type TFile } from 'obsidian';
import { randomUUID } from 'node:crypto';
import { obsidianCommandSchema } from './protocol-v1';
import { TransportFailure, ProtocolFailure, type ConnectionController } from './connection';
import type { NoteRegistry } from './note-registry';
import type { OutboxWorker } from './outbox-worker';
import type { selectionPreview } from './selection';

export class CaptureModal extends Modal {
  private retired = false;
  private busy = false;
  constructor(app: App, private readonly file: TFile, private readonly originalPath: string,
    private readonly preview: ReturnType<typeof selectionPreview>, private readonly connection: ConnectionController,
    private readonly registry: NoteRegistry, private readonly outbox: OutboxWorker, private readonly vaultId: string, private readonly follows: FollowStore, private readonly mode: 'learning' | 'source_only' = 'learning') { super(app); }
  onOpen(): void {
    this.setTitle(this.mode === 'source_only' ? 'Save selection as source only' : 'Send selection to Memoro');
    const destination = this.outbox.store.savedOwner();
    this.contentEl.createEl('p', { text: destination ? `Destination: ${destination.workspaceLabel}. If unavailable, delivery waits for reconnection to this workspace.` : 'Connect to Memoro once before approving captures.' });
    this.contentEl.createEl('p', { text: 'Only this plain-text snapshot is sent: the selected passage and up to 256 surrounding characters on each side. Markdown syntax stays literal; embeds are not expanded. Your note is not modified.' });
    this.contentEl.createEl('pre', { text: this.preview.snapshot, attr: { 'aria-label': 'Exact snapshot preview' } });
    const existing = this.registry.lookup(this.originalPath);
    let choice: 'same' | 'different' | '' = existing?.confirmed ? 'same' : existing ? '' : 'different';
    let enrolledId: string | undefined;
    if (existing && !existing.confirmed) {
      new Setting(this.contentEl).setName('This is the previously linked note').setDesc('Choose explicitly after a restart. Different note stops the old follow enrollment first; resolve old queued work before replacing its identity.')
        .addDropdown(dropdown => dropdown.addOption('', 'Choose note identity…').addOption('same', 'Same linked note')
          .addOption('different', 'Enroll as a different note').setValue('').onChange(value => { choice = value === 'same' || value === 'different' ? value : ''; }));
    }
    let answer: string | null = this.preview.selection.exact;
    let useAnswer = true;
    if (this.mode === 'learning') new Setting(this.contentEl).setName('Create a recall target').addToggle(toggle => toggle.setValue(true).onChange(value => { useAnswer = value; }));
    if (this.mode === 'learning') new Setting(this.contentEl).setName('Hidden answer').setDesc('Must occur exactly once in the selected passage. The default hides the entire selection.')
      .addTextArea(input => input.setValue(this.preview.selection.exact).onChange(value => { answer = value; }));
    new Setting(this.contentEl).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(button => button.setButtonText('Approve and queue').setCta().onClick(async () => {
        if (this.busy || this.retired) return;
        this.busy = true; button.setDisabled(true);
        try {
          if (this.file.path !== this.originalPath || this.app.vault.getAbstractFileByPath(this.originalPath) !== this.file) throw new Error('Note moved or was replaced. Reopen the capture preview.');
          const owner = this.outbox.store.savedOwner();
          if (!owner?.capabilities.includes('capture_selection')) throw new Error('Connect to a Memoro version that supports selection capture first.');
          this.outbox.store.assertWritable();
          const connected = this.connection.state;
          if (connected.phase === 'connected' && (connected.connectionId !== owner.connectionId || connected.workspaceEpoch !== owner.workspaceEpoch)) throw new Error('Saved workspace binding is unavailable. Reload and reconnect.');
          if (choice === '') throw new Error('Choose whether this is the same linked note or a different note.');
          if (!enrolledId && this.registry.lookup(this.originalPath)?.noteId !== existing?.noteId) throw new Error('Note identity changed in another capture preview. Reopen this preview.');
          if (!enrolledId && existing && choice === 'different') {
            await retireReplacedNote(existing.noteId, this.follows, this.outbox.store, this.connection);
            if (this.retired) return;
            const currentOwner = this.connection.state;
            if (currentOwner.phase !== 'connected' || currentOwner.connectionId !== owner.connectionId
              || currentOwner.workspaceEpoch !== owner.workspaceEpoch) {
              throw new Error('Destination changed while stopping the old follow. Reopen the preview.');
            }
            if (this.registry.lookup(this.originalPath)?.noteId !== existing.noteId
              || this.file.path !== this.originalPath
              || this.app.vault.getAbstractFileByPath(this.originalPath) !== this.file) {
              throw new Error('Note changed during approval. Reopen the capture preview.');
            }
          }
          const noteId = enrolledId ??= this.registry.enroll(this.originalPath, choice === 'same');
          let baseVersionId: string | null;
          if (connected.phase === 'connected') {
            try {
              const head = await this.connection.originHead(noteId);
              if (this.retired) return;
              if (head?.lifecycle === 'archived') throw new ProtocolFailure('ORIGIN_CONFLICT', false);
              baseVersionId = head?.sourceVersionId ?? null;
              this.outbox.store.rememberHead(owner, noteId, baseVersionId);
            } catch (error) {
              if (!(error instanceof TransportFailure)) throw error;
              this.connection.waitForReconnect();
              if (this.retired) return;
              const remembered = this.outbox.store.rememberedHead(owner, noteId);
              if (!remembered && choice !== 'different') throw new Error('No saved Source version for this note. Reconnect before capturing.');
              baseVersionId = remembered?.sourceVersionId ?? null;
            }
          } else {
            const remembered = this.outbox.store.rememberedHead(owner, noteId);
            if (!remembered && choice !== 'different') throw new Error('No saved Source version for this note. Reconnect before capturing.');
            baseVersionId = remembered?.sourceVersionId ?? null;
          }
          if (this.retired) return;
          if (this.file.path !== this.originalPath || this.app.vault.getAbstractFileByPath(this.originalPath) !== this.file) throw new Error('Note changed identity during approval. Reopen the preview.');
          const command = obsidianCommandSchema.parse({ protocolVersion: 1, operation: 'capture_selection', commandId: randomUUID(),
            workspaceEpoch: owner.workspaceEpoch, connectionId: owner.connectionId,
            origin: { vaultId: this.vaultId, noteId, identityMode: this.registry.find(noteId)?.identityMode ?? 'device_registry', title: this.file.basename, pathHint: this.originalPath },
            baseVersionId, ...this.preview, mode: this.mode, answer: this.mode === 'learning' && useAnswer ? answer : null });
          this.outbox.enqueue(command);
          new Notice('Selection saved for delivery. Open Memoro delivery queue to check its status.'); this.close();
        } catch (error) { new Notice(error instanceof Error && error.name !== 'ZodError' ? error.message : 'Check the exact hidden answer and selected passage.'); }
        finally { this.busy = false; button.setDisabled(false); }
      }));
  }
  onClose(): void { this.retired = true; this.contentEl.empty(); }
}
