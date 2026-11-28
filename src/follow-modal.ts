import { MarkdownView, Modal, Notice, Setting, type App, type TFile } from 'obsidian';
import { randomUUID } from 'node:crypto';
import type { ConnectionController, ConnectionState } from './connection';
import type { FollowStore } from './follow-store';
import type { NoteRegistry } from './note-registry';
import type { NoteObserver } from './note-observer';
import type { OutboxWorker } from './outbox-worker';

export class FollowModal extends Modal {
  private retired = false;
  private busy = false;
  constructor(app: App, private readonly file: TFile,
    private readonly connection: ConnectionController, private readonly follows: FollowStore,
    private readonly registry: NoteRegistry, private readonly observer: NoteObserver,
    private readonly outbox: OutboxWorker, private readonly confirmFile: (noteId: string, file: TFile) => void, private readonly stableIdentity: () => string | undefined) { super(app); }
  onOpen(): void {
    this.setTitle('Follow this note in Memoro');
    const path = this.file.path;
    let previewOwner: ConnectionState | undefined;
    let snapshot: string | undefined;
    this.contentEl.createEl('p', { text: `Vault: ${this.app.vault.getName()} · Note: ${path} · Destination: ${this.connection.state.workspaceLabel ?? 'Not connected'}` });
    this.contentEl.createEl('p', { text: 'Send this entire saved Markdown and future saved changes. Frontmatter is included; attachments and embedded notes are not expanded. This creates source versions, not learning tasks. Your note is not modified. Stop following retains saved material.' });
    const preview = this.contentEl.createDiv();
    const prior = this.registry.lookup(path);
    const stable = this.stableIdentity();
    let relinkProperty = false;
    let relinkWorkspace = false;
    if (!prior && stable) new Setting(this.contentEl).setName('Relink the existing memoro_id')
      .setDesc('This note has one unique stable identity. Confirm it is the original note; copied vaults keep their own vault identity.')
      .addToggle(toggle => toggle.onChange(value => { relinkProperty = value; }));
    new Setting(this.contentEl).setName('Relink to the current workspace/connection')
      .setDesc('Use only after a restore or deliberate connection replacement. Resolve/export/discard old queued work first. No saved learning data is moved.')
      .addToggle(toggle => toggle.onChange(value => { relinkWorkspace = value; }));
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
    const sameFile = () => !this.retired && this.file.path === path && this.app.vault.getAbstractFileByPath(path) === this.file;
    const sameIdentity = (noteId: string) => sameFile() && this.registry.lookup(path)?.noteId === noteId;
    const pendingAtPath = () => this.follows.pending().filter(item => item.path === path);
    const pendingFollow = pendingAtPath().find(item => item.command.operation === 'follow')?.command;
    const statusNoteId = prior?.noteId ?? this.follows.list().find(item => item.path === path)?.enrollment.noteId ??
      (pendingFollow?.operation === 'follow' ? pendingFollow.noteId : undefined);
    const status = this.contentEl.createEl('p', { text: statusNoteId ? this.observer.state(statusNoteId) : 'No saved follow approval.', attr: { role: 'status' } });
    const refreshStatus = async () => {
      if (!statusNoteId) return;
      const message = await this.observer.refreshPermission(statusNoteId);
      if (sameFile()) status.setText(message);
    };
    if (statusNoteId) {
      new Setting(this.contentEl).addButton(button => button.setButtonText('Refresh follow permission').onClick(() => void run(refreshStatus)));
      void refreshStatus().catch(() => { if (sameFile()) status.setText('Follow permission status unavailable. Refresh to retry.'); });
    }
    if (prior) new Setting(this.contentEl).addButton(button => button.setButtonText('Verify approved permission and resume').onClick(() => void run(async () => {
      if (!confirmed || !sameIdentity(prior.noteId)) throw new Error('Confirm the same note identity first.');
      const checked = await this.observer.verifyApprovedPermission(prior.noteId);
      if (checked.active && checked.current() && sameIdentity(prior.noteId)) {
        const record = this.follows.list().find(item => item.enrollment.noteId === prior.noteId);
        if (record?.enrollment.identityMode === 'frontmatter') {
          if (this.stableIdentity() !== prior.noteId) throw new Error('Wait for a unique stable note identity.');
          this.registry.bindProperty(prior.noteId, path);
        } else this.registry.enroll(path, true);
        this.confirmFile(prior.noteId, this.file); this.observer.changed(prior.noteId); this.outbox.wake();
      }
      if (!this.retired) { status.setText(checked.message); new Notice(checked.message); }
    })));
    new Setting(this.contentEl).addButton(button => button.setButtonText('Preview saved note').onClick(() => void run(async () => {
      if (!sameFile() || this.file.stat.size > 1024 * 1024) throw new Error('Open the original Markdown note no larger than 1 MiB.');
      const owner = this.connection.state;
      const text = await this.app.vault.read(this.file);
      if (!sameFile() || owner !== this.connection.state) throw new Error('Note or destination changed. Preview again.');
      previewOwner = owner; snapshot = text;
      preview.empty();
      preview.createEl('p', { text: `Saved preview: ${new TextEncoder().encode(text).byteLength} bytes. Unsaved editor changes must be saved before approval.` });
      preview.createEl('pre', { text, attr: { 'aria-label': 'Whole-note saved preview' } });
    })));
    new Setting(this.contentEl).addButton(button => button.setButtonText('Approve whole note and follow').setCta().onClick(() => void run(async () => {
      const owner = this.connection.state;
      if (snapshot === undefined || owner !== previewOwner) throw new Error('Preview the saved note for this connection before approving.');
      if (owner.phase !== 'connected' || !owner.grantedScopes?.includes('observe') || !owner.capabilities?.includes('observe_note')) throw new Error('Pair with whole-note permission in both apps first. Resolve the old queue before changing scopes.');
      if (!confirmed) throw new Error('Confirm this is the same note, or resolve its identity before following.');
      if (this.file.path !== path || this.app.vault.getAbstractFileByPath(path) !== this.file) throw new Error('Note moved or was replaced. Reopen the preview.');
      const saved = await this.app.vault.read(this.file);
      if (this.retired) return;
      if (owner !== this.connection.state || !sameFile()) throw new Error('Note or destination changed. Preview again.');
      const editor = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!saved.length || new TextEncoder().encode(saved).byteLength > 1024 * 1024) throw new Error('Approve a non-empty saved note no larger than 1 MiB.');
      if (saved !== snapshot || (editor?.file === this.file && editor.editor.getValue() !== saved)) throw new Error('Note changed or has unsaved edits. Save and reopen the preview.');
      if (this.registry.lookup(path)?.noteId !== prior?.noteId) throw new Error('Note identity changed. Reopen the preview.');
      const property = this.app.metadataCache.getFileCache(this.file)?.frontmatter?.['memoro_id'] as unknown;
      if (property !== undefined && (!stable || this.stableIdentity() !== stable || (prior && prior.noteId !== stable))) throw new Error('Stable identity is ambiguous, changed or conflicts with this registry. Resolve the copy first.');
      if (!prior && stable && !relinkProperty) throw new Error('Confirm relinking this existing stable identity, or give the copy an independent identity.');
      if (pendingAtPath().length) throw new Error('Resolve the pending permission command before approving fresh Follow.');
      if (!prior && stable) this.registry.confirmProperty(stable, path);
      const noteId = !prior && stable ? stable : this.registry.enroll(path, !!prior);
      const existing = this.follows.list().find(item => item.enrollment.noteId === noteId);
      if (existing && (existing.connectionId !== owner.connectionId || existing.enrollment.workspaceEpoch !== owner.workspaceEpoch)) {
        if (!relinkWorkspace) throw new Error('Explicitly confirm relinking to this workspace/connection.');
        if (this.outbox.store.list().some(item => !item.receipt && item.command.origin.noteId === noteId)) throw new Error('Resolve, export or explicitly discard old queue tracking first. Old commands cannot target this workspace.');
      }
      const command = { protocolVersion: 1 as const, operation: 'follow' as const, commandId: randomUUID(),
        connectionId: owner.connectionId!, workspaceEpoch: owner.workspaceEpoch!, noteId, identityMode: existing?.enrollment.identityMode ?? this.registry.find(noteId)?.identityMode ?? 'device_registry' as const };
      this.follows.prepare(command, path);
      const result = await this.observer.resolvePermission(command, noteId, () => sameIdentity(noteId) &&
        (command.identityMode !== 'frontmatter' || this.stableIdentity() === noteId));
      if (this.retired) return;
      if (result.canActivate()) { this.confirmFile(noteId, this.file); this.observer.changed(noteId); this.outbox.wake(); }
      new Notice(result.message); this.close();
    })))
      .addButton(button => button.setButtonText('Stop following').onClick(() => void run(async () => {
        const record = this.follows.list().find(item => item.enrollment.noteId === prior?.noteId);
        if (!record || !sameIdentity(record.enrollment.noteId)) throw new Error('This note has no current saved follow enrollment. Reopen Follow.');
        if (pendingAtPath().length) throw new Error('Resolve the pending permission command first.');
        const command = { protocolVersion: 1 as const, operation: 'unfollow' as const, commandId: randomUUID(),
          connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch, enrollmentId: record.enrollment.id,
          expectedRevision: record.enrollment.revision };
        this.follows.prepare(command, path);
        const result = await this.observer.resolvePermission(command, record.enrollment.noteId, () => sameIdentity(record.enrollment.noteId));
        if (this.retired) return;
        new Notice(result.message); this.close();
      })));
    for (const pending of pendingAtPath()) {
      const command = pending.command;
      const noteId = command.operation === 'follow' ? command.noteId : this.follows.list().find(item => item.enrollment.id === command.enrollmentId)?.enrollment.noteId;
      new Setting(this.contentEl).setName(`Pending ${command.operation} permission command`)
        .setDesc('Recovery checks the original command. Discarding local tracking does not cancel a request that may have completed. Saved material is retained.')
        .addButton(button => button.setButtonText('Recover pending permission').onClick(() => void run(async () => {
          if (!noteId || !sameFile()) throw new Error('Original note tracking is unavailable.');
          const owner = this.connection.state;
          if (owner.phase !== 'connected' || owner.connectionId !== command.connectionId || owner.workspaceEpoch !== command.workspaceEpoch) throw new Error('Reconnect to the original permission owner.');
          const result = await this.observer.resolvePermission(command, noteId, () => confirmed && sameIdentity(noteId) &&
            (command.operation === 'unfollow' || command.identityMode !== 'frontmatter' || this.stableIdentity() === noteId));
          if (this.retired) return;
          if (result.canActivate()) {
            if (command.operation !== 'unfollow' && command.identityMode === 'frontmatter') this.registry.bindProperty(noteId, path);
            else this.registry.enroll(path, true);
            this.confirmFile(noteId, this.file); this.observer.changed(noteId); this.outbox.wake();
          }
          new Notice(result.message); this.close();
        })))
        .addButton(button => button.setButtonText('Discard permission tracking').onClick(() => void run(async () => {
          if (!sameFile() || !pendingAtPath().some(item => item.command.commandId === command.commandId)) throw new Error('Permission tracking changed. Reopen Follow.');
          this.follows.discardPending(command.commandId);
          new Notice('Permission tracking discarded locally. Reopen Follow for fresh approval.'); this.close();
        })));
    }
    let copyConfirmed = false;
    new Setting(this.contentEl).setName('This is an independent copy')
      .setDesc('Creates a new memoro_id property and local identity for this file. Existing Memoro material stays with the original identity; no import occurs until you approve a new preview.')
      .addToggle(toggle => toggle.onChange(value => { copyConfirmed = value; }))
      .addButton(button => button.setButtonText('Give this copy a new identity').onClick(() => void run(async () => {
        if (!copyConfirmed) throw new Error('Confirm that this file is an independent copy.');
        if (pendingAtPath().length) throw new Error('Resolve pending permission tracking before replacing the local identity.');
        if (this.file.path !== path || this.app.vault.getAbstractFileByPath(path) !== this.file) throw new Error('File moved or was replaced.');
        if (this.outbox.store.list().some(item => !item.receipt && item.command.origin.noteId === prior?.noteId)) throw new Error('Resolve existing note operations before replacing its local identity.');
        const noteId = randomUUID();
        await this.app.fileManager.processFrontMatter(this.file, (properties: Record<string, unknown>) => { properties['memoro_id'] = noteId; });
        if (this.retired) return;
        this.registry.confirmProperty(noteId, path); this.confirmFile(noteId, this.file);
        new Notice('Independent identity created. Reopen Follow to approve its full saved snapshot.'); this.close();
      })));
    if (prior) new Setting(this.contentEl).setName('Keep identity through offline moves')
      .setDesc('Optional: add memoro_id to this note using Obsidian properties. Other properties are retained. Duplicate IDs pause delivery. Resolve the delivery queue first.')
      .addButton(button => button.setButtonText('Add stable identity property').onClick(() => void run(async () => {
        const record = this.follows.list().find(item => item.enrollment.noteId === prior.noteId);
        if (!record || !confirmed) throw new Error('Follow and confirm this note first.');
        const owner = this.connection.state;
        if (owner.phase !== 'connected' || owner.connectionId !== record.connectionId || owner.workspaceEpoch !== record.enrollment.workspaceEpoch) throw new Error('Reconnect to the approved follow owner first.');
        if (this.outbox.store.list().some(item => !item.receipt && item.command.origin.noteId === prior.noteId)) throw new Error('Resolve pending note operations before changing identity mode.');
        if (pendingAtPath().length) throw new Error('Resolve the pending permission command first.');
        if (this.file.path !== path || this.app.vault.getAbstractFileByPath(path) !== this.file) throw new Error('Note identity changed.');
        // Public atomic property API rejects malformed YAML and avoids overwriting
        // intervening file changes. A failed remote transition remains replayable.
        await this.app.fileManager.processFrontMatter(this.file, (properties: Record<string, unknown>) => {
          if (properties['memoro_id'] !== undefined && properties['memoro_id'] !== prior.noteId) throw new Error('A different memoro_id already exists. Resolve the identity conflict first.');
          properties['memoro_id'] = prior.noteId;
        });
        if (this.retired) return;
        if (!sameIdentity(prior.noteId) || owner !== this.connection.state) throw new Error('Note identity or destination changed. Reopen Follow.');
        const command = { protocolVersion: 1 as const, operation: 'identity' as const, commandId: randomUUID(),
          connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch,
          enrollmentId: record.enrollment.id, expectedRevision: record.enrollment.revision, identityMode: 'frontmatter' as const };
        this.follows.prepare(command, path);
        const result = await this.observer.resolvePermission(command, prior.noteId, () => sameIdentity(prior.noteId));
        if (this.retired) return;
        if (result.canActivate()) {
          this.registry.bindProperty(prior.noteId, path); this.confirmFile(prior.noteId, this.file); this.observer.changed(prior.noteId); this.outbox.wake();
        }
        new Notice(result.message); this.close();
      })));
  }
  onClose(): void { this.retired = true; this.contentEl.empty(); }
}
