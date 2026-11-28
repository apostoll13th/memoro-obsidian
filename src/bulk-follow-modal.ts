import { getAllTags, MarkdownView, Modal, Notice, Setting, TFile, type App } from 'obsidian';
import { randomUUID } from 'node:crypto';
import type { ConnectionController, ConnectionState } from './connection';
import type { FollowStore } from './follow-store';
import type { NoteRegistry } from './note-registry';
import type { NoteObserver } from './note-observer';
import { selectFollowScope } from './follow-scope';

interface Preview { file: TFile; path: string; text: string; noteId?: string; confirmed: boolean }
export class BulkFollowModal extends Modal {
  private retired = false;
  private busy = false;
  private generation = 0;
  private preview: Preview[] = [];
  private previewOwner: ConnectionState | undefined;
  constructor(app: App, private readonly connection: ConnectionController, private readonly follows: FollowStore,
    private readonly registry: NoteRegistry, private readonly observer: NoteObserver,
    private readonly confirmFile: (noteId: string, file: TFile) => void) { super(app); }
  onOpen(): void {
    this.setTitle('Preview notes to follow');
    this.contentEl.createEl('p', { text: 'Select a fixed set of saved notes. Future folder/tag changes do not add notes. Full Markdown includes properties, without attachment or embed expansion. This does not create learning tasks or change Memoro folders/tags/decks.' });
    let kind: 'note' | 'folder' | 'tag' = 'folder'; let value = ''; let exclusions = '';
    const invalidate = () => { this.preview = []; this.generation++; previewEl.empty(); };
    new Setting(this.contentEl).setName('Select by').addDropdown(dropdown => dropdown.addOption('note', 'Exact note path').addOption('folder', 'Folder').addOption('tag', 'Tag')
      .setValue(kind).onChange(next => { kind = next as typeof kind; invalidate(); }));
    new Setting(this.contentEl).setName('Note, folder or tag').addText(input => input.onChange(next => { value = next; invalidate(); }));
    new Setting(this.contentEl).setName('Exclude paths').setDesc('Comma-separated exact paths or folder prefixes. No wildcards.').addText(input => input.onChange(next => { exclusions = next; invalidate(); }));
    const previewEl = this.contentEl.createDiv();
    const run = async (work: () => Promise<void>) => {
      if (this.busy || this.retired) return; this.busy = true;
      try { await work(); } catch (error) { if (!this.retired) new Notice(error instanceof Error ? error.message : 'Bulk preview failed.'); }
      finally { this.busy = false; }
    };
    new Setting(this.contentEl).addButton(button => button.setButtonText('Preview selected saved notes').onClick(() => void run(async () => {
      invalidate(); const generation = this.generation;
      const previewOwner = this.connection.state;
      const files = this.app.vault.getMarkdownFiles();
      if (files.length > 10000) throw new Error('Use individual Follow in vaults larger than 10,000 notes.');
      const paths = selectFollowScope(files.map(file => {
        const cache = this.app.metadataCache.getFileCache(file);
        if (kind === 'tag' && !cache) throw new Error('Wait for complete tag metadata before previewing.');
        return { path: file.path, tags: cache ? getAllTags(cache) ?? [] : [] };
      }), { kind, value, exclusions: exclusions.split(',') });
      const prepared: Preview[] = []; let bytes = 0;
      for (const path of paths) {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile) || file.stat.size > 1024 * 1024) throw new Error('A selected note is unavailable or exceeds 1 MiB.');
        const identity = this.registry.lookup(path);
        if (this.app.metadataCache.getFileCache(file)?.frontmatter?.['memoro_id'] !== undefined || identity?.identityMode === 'frontmatter') throw new Error('Use individual Follow for notes with stable identity properties. Bulk approval uses the no-write registry.');
        if (this.follows.pending().some(item => item.path === path)) throw new Error('Resolve pending permission changes with individual Follow first.');
        const text = await this.app.vault.read(file);
        if (this.retired || generation !== this.generation) return;
        const size = new TextEncoder().encode(text).byteLength; bytes += size;
        if (!size || size > 1024 * 1024 || bytes > 4 * 1024 * 1024) throw new Error('Approve non-empty notes, at most 1 MiB each and 4 MiB in total.');
        prepared.push({ file, path, text, ...(identity ? { noteId: identity.noteId } : {}), confirmed: !identity || identity.confirmed });
      }
      if (previewOwner !== this.connection.state) throw new Error('Destination changed. Preview the selection again.');
      this.previewOwner = previewOwner;
      this.preview = prepared;
      previewEl.createEl('p', { text: `${prepared.length} notes · ${bytes} bytes · Vault ${this.app.vault.getName()} · ${this.connection.state.workspaceLabel ?? 'Not connected'}` });
      for (const item of prepared) {
        const detail = previewEl.createEl('details'); detail.createEl('summary', { text: item.path });
        detail.createEl('pre', { text: item.text });
        if (!item.confirmed) new Setting(detail).setName('This is the same previously linked note').addToggle(toggle => toggle.onChange(next => { item.confirmed = next; }));
      }
    })))
      .addButton(button => button.setButtonText('Approve this set and follow').setCta().onClick(() => void run(async () => {
        const owner = this.connection.state; const generation = this.generation;
        if (owner !== this.previewOwner) throw new Error('Destination changed after preview. Preview again.');
        if (owner.phase !== 'connected' || !owner.grantedScopes?.includes('observe') || !owner.capabilities?.includes('observe_note')) throw new Error('Pair with whole-note permission in both apps first.');
        if (!this.preview.length || this.preview.some(item => !item.confirmed)) throw new Error('Preview the set and confirm every existing note identity first.');
        // Validate the whole selected set before granting the first note. Changes during
        // delivery are independently checked again for each note; partial success is explicit.
        for (const item of this.preview) await this.validate(item);
        let completed = 0; let paused = 0;
        for (const item of this.preview) {
          await this.validate(item);
          if (this.retired || generation !== this.generation) return;
          if (owner !== this.connection.state) throw new Error(`${completed} notes verified; ${paused} paused. Destination changed. Reopen Follow.`);
          if (this.follows.pending().some(pending => pending.path === item.path)) throw new Error('Resolve pending permission changes with individual Follow first.');
          const noteId = this.registry.enroll(item.path, item.noteId !== undefined);
          const existing = this.follows.list().find(record => record.enrollment.noteId === noteId);
          if (existing && (existing.connectionId !== owner.connectionId || existing.enrollment.workspaceEpoch !== owner.workspaceEpoch)) throw new Error(`${completed} notes followed. Relink previous-workspace notes individually.`);
          const command = { protocolVersion: 1 as const, operation: 'follow' as const, commandId: randomUUID(), connectionId: owner.connectionId!,
            workspaceEpoch: owner.workspaceEpoch!, noteId, identityMode: 'device_registry' as const };
          this.follows.prepare(command, item.path);
          const result = await this.observer.resolvePermission(command, noteId, () => !this.retired && generation === this.generation &&
            this.registry.lookup(item.path)?.noteId === noteId && item.file.path === item.path && this.app.vault.getAbstractFileByPath(item.path) === item.file);
          if (this.retired || generation !== this.generation) return;
          if (result.canActivate()) { this.confirmFile(noteId, item.file); this.observer.changed(noteId); completed++; }
          else paused++;
          // Never reapprove already completed rows from this stale preview.
          item.noteId = noteId;
        }
        new Notice(`${completed} notes verified for following; ${paused} paused. Check individual Follow for permission status and the queue for delivery.`); this.close();
      })));
    this.contentEl.createEl('p', { text: 'If an operation fails partway, completed notes remain followed. Reopen individual Follow to recover any pending permission reply; never assume the whole set was rolled back.' });
  }
  private async validate(item: Preview): Promise<void> {
    if (item.file.path !== item.path || this.app.vault.getAbstractFileByPath(item.path) !== item.file || this.registry.lookup(item.path)?.noteId !== item.noteId) throw new Error('A selected note changed identity. Reopen the preview.');
    const saved = await this.app.vault.read(item.file);
    if (item.file.path !== item.path || this.app.vault.getAbstractFileByPath(item.path) !== item.file || this.registry.lookup(item.path)?.noteId !== item.noteId) throw new Error('A selected note changed identity. Reopen the preview.');
    const editor = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (saved !== item.text || (editor?.file === item.file && editor.editor.getValue() !== saved)) throw new Error('A selected note changed or has unsaved edits. Save and preview again.');
  }
  onClose(): void { this.retired = true; this.generation++; this.preview = []; this.contentEl.empty(); }
}
