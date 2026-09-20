import { MarkdownView, Modal, Notice, Setting, type App, type TFile } from 'obsidian';
import { randomUUID } from 'node:crypto';
import type { ConnectionController } from './connection';
import type { FollowStore } from './follow-store';
import type { NoteRegistry } from './note-registry';
import type { NoteObserver } from './note-observer';
import type { OutboxWorker } from './outbox-worker';

export class FollowModal extends Modal {
  private retired = false;
  private busy = false;
  constructor(app: App, private readonly file: TFile, private readonly snapshot: string,
    private readonly connection: ConnectionController, private readonly follows: FollowStore,
    private readonly registry: NoteRegistry, private readonly observer: NoteObserver,
    private readonly outbox: OutboxWorker, private readonly confirmFile: (noteId: string, file: TFile) => void) { super(app); }
  onOpen(): void {
    this.setTitle('Follow this note in Memoro');
    const path = this.file.path;
    this.contentEl.createEl('p', { text: `Vault: ${this.app.vault.getName()} · Note: ${path} · Destination: ${this.connection.state.workspaceLabel ?? 'Not connected'}` });
    this.contentEl.createEl('p', { text: 'Send this entire saved Markdown and future saved changes. Frontmatter is included; attachments and embedded notes are not expanded. This creates source versions, not learning tasks. Your note is not modified. Stop following retains saved material.' });
    this.contentEl.createEl('p', { text: `Saved preview: ${new TextEncoder().encode(this.snapshot).byteLength} bytes. Unsaved editor changes must be saved before approval.` });
    this.contentEl.createEl('pre', { text: this.snapshot, attr: { 'aria-label': 'Whole-note saved preview' } });
    const prior = this.registry.lookup(path);
    let confirmed = !prior || prior.confirmed;
    if (prior && !prior.confirmed) new Setting(this.contentEl).setName('This is the same previously linked note')
      .setDesc('Confirm identity after restart. A reused path or a copied note is not proof.')
      .addToggle(toggle => toggle.onChange(value => { confirmed = value; }));
    const run = async (work: () => Promise<void>) => {
      if (this.busy || this.retired) return;
      this.busy = true;
      try { await work(); } catch (error) { if (!this.retired) new Notice(error instanceof Error ? error.message : 'Follow operation failed'); }
      finally { this.busy = false; }
    };
    new Setting(this.contentEl).addButton(button => button.setButtonText('Approve whole note and follow').setCta().onClick(() => void run(async () => {
      const owner = this.connection.state;
      if (owner.phase !== 'connected' || !owner.grantedScopes?.includes('observe') || !owner.capabilities?.includes('observe_note')) throw new Error('Pair with whole-note permission in both apps first. Resolve the old queue before changing scopes.');
      if (!confirmed) throw new Error('Confirm this is the same note, or resolve its identity before following.');
      if (this.file.path !== path || this.app.vault.getAbstractFileByPath(path) !== this.file) throw new Error('Note moved or was replaced. Reopen the preview.');
      const saved = await this.app.vault.read(this.file);
      if (this.retired) return;
      const editor = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!saved.length || new TextEncoder().encode(saved).byteLength > 1024 * 1024) throw new Error('Approve a non-empty saved note no larger than 1 MiB.');
      if (saved !== this.snapshot || (editor?.file === this.file && editor.editor.getValue() !== saved)) throw new Error('Note changed or has unsaved edits. Save and reopen the preview.');
      if (this.registry.lookup(path)?.noteId !== prior?.noteId) throw new Error('Note identity changed. Reopen the preview.');
      const noteId = this.registry.enroll(path, !!prior);
      const existing = this.follows.list().find(item => item.enrollment.noteId === noteId);
      if (existing && (existing.connectionId !== owner.connectionId || existing.enrollment.workspaceEpoch !== owner.workspaceEpoch)) throw new Error('Previous follow belongs to another connection or workspace. Explicit relinking is required.');
      const pending = this.follows.pending().find(item => item.path === path);
      if (pending && pending.command.operation !== 'follow') throw new Error('Resolve the pending permission change first.');
      const command = pending?.command ?? { protocolVersion: 1 as const, operation: 'follow' as const, commandId: randomUUID(),
        connectionId: owner.connectionId!, workspaceEpoch: owner.workspaceEpoch!, noteId, identityMode: existing?.enrollment.identityMode ?? prior?.identityMode ?? 'device_registry' as const };
      if (!pending) this.follows.prepare(command, path);
      const enrollment = await this.connection.changeEnrollment(command);
      if (this.retired) return;
      this.follows.confirm(command.commandId, enrollment);
      this.confirmFile(noteId, this.file); this.observer.changed(noteId);
      new Notice('Following approved. Saved versions are delivered through the Memoro queue.'); this.close();
    })))
      .addButton(button => button.setButtonText('Stop following').onClick(() => void run(async () => {
        const record = this.follows.list().find(item => item.enrollment.noteId === prior?.noteId);
        if (!record) throw new Error('This note has no saved follow enrollment.');
        const pending = this.follows.pending().find(item => item.path === path);
        if (pending && pending.command.operation !== 'unfollow') throw new Error('Resolve the pending follow/identity command first.');
        const command = pending?.command ?? { protocolVersion: 1 as const, operation: 'unfollow' as const, commandId: randomUUID(),
          connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch, enrollmentId: record.enrollment.id,
          expectedRevision: record.enrollment.revision };
        if (!pending) this.follows.prepare(command, path);
        for (const entry of this.outbox.store.list()) if (!entry.sent && entry.command.operation === 'observe_note' && entry.command.enrollmentId === record.enrollment.id) this.outbox.store.cancelUnsent(entry.command.commandId);
        const result = await this.connection.changeEnrollment(command);
        if (this.retired) return;
        this.follows.confirm(command.commandId, result);
        new Notice('Following stopped. Saved sources and learning history are retained.'); this.close();
      })));
    if (prior) new Setting(this.contentEl).setName('Keep identity through offline moves')
      .setDesc('Optional: add memoro_id to this note using Obsidian properties. Other properties are retained. Duplicate IDs pause delivery. Resolve the delivery queue first.')
      .addButton(button => button.setButtonText('Add stable identity property').onClick(() => void run(async () => {
        const record = this.follows.list().find(item => item.enrollment.noteId === prior.noteId);
        if (!record || !confirmed) throw new Error('Follow and confirm this note first.');
        if (this.outbox.store.list().some(item => !item.receipt && item.command.origin.noteId === prior.noteId)) throw new Error('Resolve pending note operations before changing identity mode.');
        const pending = this.follows.pending().find(item => item.path === path);
        if (pending && pending.command.operation !== 'identity') throw new Error('Resolve the pending permission command first.');
        if (this.file.path !== path || this.app.vault.getAbstractFileByPath(path) !== this.file) throw new Error('Note identity changed.');
        // Public atomic property API rejects malformed YAML and avoids overwriting
        // intervening file changes. A failed remote transition remains replayable.
        await this.app.fileManager.processFrontMatter(this.file, (properties: Record<string, unknown>) => {
          if (properties['memoro_id'] !== undefined && properties['memoro_id'] !== prior.noteId) throw new Error('A different memoro_id already exists. Resolve the identity conflict first.');
          properties['memoro_id'] = prior.noteId;
        });
        if (this.retired) return;
        const command = pending?.command ?? { protocolVersion: 1 as const, operation: 'identity' as const, commandId: randomUUID(),
          connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch,
          enrollmentId: record.enrollment.id, expectedRevision: record.enrollment.revision, identityMode: 'frontmatter' as const };
        if (!pending) this.follows.prepare(command, path);
        const result = await this.connection.changeEnrollment(command);
        if (this.retired) return;
        this.follows.confirm(command.commandId, result); this.registry.bindProperty(prior.noteId, path);
        this.confirmFile(prior.noteId, this.file); this.observer.changed(prior.noteId);
        new Notice('Stable property enabled. Copied IDs pause following until resolved.'); this.close();
      })));
    if (prior) this.contentEl.createEl('p', { text: this.observer.state(prior.noteId), attr: { role: 'status' } });
  }
  onClose(): void { this.retired = true; this.contentEl.empty(); }
}
