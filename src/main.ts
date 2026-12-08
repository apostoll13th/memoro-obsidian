import { VaultRecoveryModal } from './vault-recovery-modal';
import { DisconnectModal } from './disconnect-modal';
import { BulkFollowModal } from './bulk-follow-modal';
import { uniqueNoteIdentities } from './identity-inventory';
import { FollowStore, type FollowRecord } from './follow-store';
import { NoteObserver } from './note-observer';
import { FollowModal } from './follow-modal';
import { FileSystemAdapter, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting, requestUrl, type App, type Editor, type TFile, type MarkdownFileInfo } from 'obsidian';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { ProtocolFailure, ConnectionController, validateEndpoint, preferredObserveGrant, type HttpTransport } from './connection';
import { DeviceState } from './device-state';
import { OutboxStore } from './outbox';
import { OutboxWorker } from './outbox-worker';
import { OutboxModal } from './outbox-modal';
import { acquireOutboxLease } from './outbox-lease';
import { NoteRegistry } from './note-registry';
import { selectionPreview } from './selection';
import { CaptureModal } from './capture-modal';
import { NoteStatusModal } from './note-status-modal';

const transport: HttpTransport = {
  async request(url, method, body, token) {
    const response = await requestUrl({ url, method, throw: false,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(body === undefined ? {} : { contentType: 'application/json', body: JSON.stringify(body) }) });
    const text = response.text;
    if (new TextEncoder().encode(text).byteLength > 2 * 1024 * 1024) throw new ProtocolFailure('INVALID_RESPONSE', false);
    let parsed: unknown;
    try { parsed = JSON.parse(text) as unknown; } catch { throw new ProtocolFailure('INVALID_RESPONSE', false); }
    return { status: response.status, body: parsed };
  },
};

export default class MemoroPlugin extends Plugin {
  connection: ConnectionController | undefined;
  device: DeviceState | undefined;
  outbox: OutboxWorker | undefined;
  registry: NoteRegistry | undefined;
  follows: FollowStore | undefined;
  observer: NoteObserver | undefined;
  private readonly confirmedFiles = new Map<string, TFile>();
  private releaseOutbox: (() => Promise<void>) | undefined;
  private unloaded = false;
  private inventoryGeneration = 0;
  private pendingInventoryGeneration: number | undefined;
  private inventoryTimer: ReturnType<typeof setTimeout> | undefined;
  private inventoryRunning = false;
  private propertyPaths = new Map<string, string>();
  private modal: Modal | undefined;
  private showModal(modal: Modal): void { this.modal?.close(); this.modal = modal; modal.open(); }

  async onload(): Promise<void> {
    if (process.platform !== 'linux' || !(this.app.vault.adapter instanceof FileSystemAdapter)) {
      new Notice('Memoro integration currently supports Linux desktop only.'); return;
    }
    const configured = process.env['XDG_STATE_HOME'];
    if (configured && !isAbsolute(configured)) throw new Error('XDG_STATE_HOME must be absolute.');
    const root = join(configured || join(homedir(), '.local', 'state'), 'memoro-obsidian');
    this.device = new DeviceState(root, this.app.vault.adapter.getBasePath());
    const release = await acquireOutboxLease(this.device.directory, this.device.vaultId);
    if (this.unloaded) { await release(); return; }
    this.releaseOutbox = release;
    let store: OutboxStore;
    try { store = new OutboxStore(this.device.directory, this.device.vaultId);
      this.registry = new NoteRegistry(this.device.directory, this.device.vaultId);
      this.follows = new FollowStore(this.device.directory, this.device.vaultId); }
    catch (error) { await release(); this.releaseOutbox = undefined; throw error; }
    this.connection = new ConnectionController(transport, this.device);
    this.outbox = new OutboxWorker(store, this.connection);
    const confirmed = (record: FollowRecord) => {
      const identity = this.registry?.find(record.enrollment.noteId);
      if (record.enrollment.identityMode === 'frontmatter' && this.propertyPaths.get(record.enrollment.noteId) !== identity?.path) return false;
      return !!identity?.confirmed && this.confirmedFiles.get(identity.noteId) === this.app.vault.getAbstractFileByPath(identity.path);
    };
    this.observer = new NoteObserver(this.follows!, this.connection, this.outbox, {
      permitted: confirmed,
      read: async record => {
        if (!confirmed(record)) throw new Error('Confirm note identity before observing.');
        const file = this.confirmedFiles.get(record.enrollment.noteId)!;
        if (file.stat.size > 1024 * 1024) throw new Error('Note exceeds 1 MiB.');
        const text = await this.app.vault.read(file);
        const editor = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (editor?.file === file && editor.editor.getValue() !== text) throw new Error('Save editor changes before delivery.');
        return { text, path: file.path, title: file.basename };
      },
    });
    const refreshInventory = () => this.requestInventory();
    this.registerEvent(this.app.metadataCache.on('changed', refreshInventory));
    this.registerEvent(this.app.metadataCache.on('resolved', refreshInventory));
    this.registerEvent(this.app.vault.on('create', refreshInventory));
    this.registerEvent(this.app.vault.on('delete', refreshInventory));
    this.registerEvent(this.app.vault.on('rename', refreshInventory));
    refreshInventory();
    this.registerEvent(this.app.vault.on('modify', file => {
      this.invalidateInventory();
      const identity = this.registry?.lookup(file.path); if (identity) this.observer?.changed(identity.noteId);
    }));
    this.addCommand({ id: 'follow-scope', name: 'Preview notes to follow by folder or tag', callback: () => {
      if (this.connection && this.follows && this.registry && this.observer) this.showModal(new BulkFollowModal(this.app, this.connection, this.follows, this.registry, this.observer,
        (noteId, file) => { this.confirmedFiles.set(noteId, file); }));
    } });
    this.addCommand({ id: 'follow-note', name: 'Follow or stop following current note', callback: () => {
      const file = this.app.workspace.getActiveFile();
      if (!file || file.extension !== 'md') { new Notice('Open a Markdown note.'); return; }
      if (this.unloaded || !this.connection || !this.follows || !this.registry || !this.observer || !this.outbox) return;
      this.showModal(new FollowModal(this.app, file, this.connection, this.follows, this.registry, this.observer, this.outbox,
        (noteId, approved) => { this.confirmedFiles.set(noteId, approved); refreshInventory(); }, () => [...this.propertyPaths].find(([, path]) => path === file.path)?.[0]));
    } });
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      try { this.registry?.rename(oldPath, file.path); this.follows?.renameHints(oldPath, file.path); } catch { new Notice('Memoro note identity needs explicit relinking. Reload the plugin before capturing.'); this.registry?.close(); }
    }));
    this.registerEvent(this.app.vault.on('delete', file => this.registry?.forgetLiveIdentity(file.path)));
    const previewCapture = (editor: Editor, view: MarkdownView | MarkdownFileInfo, mode: 'learning' | 'source_only') => {
      try {
        if (!view.file || !this.connection || !this.registry || !this.outbox || !this.device || !this.follows) throw new Error('Open a Markdown note and connect to Memoro first.');
        const preview = selectionPreview(editor.getValue(), editor.posToOffset(editor.getCursor('from')), editor.posToOffset(editor.getCursor('to')));
        this.showModal(new CaptureModal(this.app, view.file, view.file.path, preview, this.connection, this.registry, this.outbox, this.device.vaultId, this.follows, mode));
      } catch (error) { new Notice(error instanceof Error ? error.message : 'Cannot preview this selection.'); }
    };
    this.addCommand({ id: 'capture-selection', name: 'Send selection to Memoro', editorCallback: (editor, view) => previewCapture(editor, view, 'learning') });
    this.addCommand({ id: 'capture-source', name: 'Save selection as source only', editorCallback: (editor, view) => previewCapture(editor, view, 'source_only') });
    this.addCommand({ id: 'note-status', name: 'Show current note status', callback: () => {
      const file = this.app.workspace.getActiveFile();
      if (!file || !this.connection || !this.registry || !this.outbox) { new Notice('Open a note first.'); return; }
      this.showModal(new NoteStatusModal(this.app, file, this.connection, this.registry, this.outbox, mode => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view || view.file !== file) { new Notice('Open this note in an editor and select a passage first.'); return; }
        previewCapture(view.editor, view, mode);
      }, this.observer));
    } });
    this.addCommand({ id: 'delivery-queue', name: 'Open delivery queue', callback: () => { if (this.outbox && this.registry) this.showModal(new OutboxModal(this.app, this.outbox, this.registry)); } });
    const statusBar = this.addStatusBarItem();
    this.register(this.connection.subscribe(state => {
      statusBar.setText(`Memoro: ${state.phase}`); statusBar.setAttribute('aria-label', `Memoro: ${state.message}`);
    }));
    this.addSettingTab(new MemoroSettings(this.app, this));
    this.addCommand({ id: 'connect', name: 'Connect to Memoro', callback: () => this.showModal(new ConnectionModal(this.app, this)) });
    this.addCommand({ id: 'recover-moved-vault', name: 'Recover a moved vault',
      callback: () => this.showModal(new VaultRecoveryModal(this.app, path => this.recoverVault(path))) });
    this.addCommand({ id: 'disconnect', name: 'Disconnect and revoke Memoro access', callback: () => { if (this.connection) new DisconnectModal(this.app, this.connection).open(); } });
  }
  private async recoverVault(previousPath: string): Promise<void> {
    const device = this.device;
    if (!device) throw new Error('Reload the plugin before recovering vault identity.');
    if (this.connection?.state.phase === 'connected' || this.connection?.state.phase === 'connecting') {
      throw new Error('Disconnect before recovering a moved vault.');
    }
    this.unloaded = true;
    this.cancelInventory();
    this.observer?.dispose(); this.observer = undefined;
    this.outbox?.dispose(); this.outbox = undefined;
    this.registry?.close(); this.registry = undefined;
    this.follows?.close(); this.follows = undefined;
    this.connection?.dispose(); this.connection = undefined;
    this.confirmedFiles.clear(); this.propertyPaths.clear();
    this.device = undefined;
    const release = this.releaseOutbox; this.releaseOutbox = undefined;
    await release?.();
    await device.recoverMovedVault(previousPath);
  }

  private invalidateInventory(): void {
    // An edit can invalidate cached metadata before its replacement is ready.
    this.propertyPaths.clear();
    this.inventoryGeneration++;
    this.pendingInventoryGeneration = undefined;
  }
  private requestInventory(): void {
    this.invalidateInventory();
    if (this.unloaded) return;
    this.pendingInventoryGeneration = this.inventoryGeneration;
    this.scheduleInventory();
  }
  private scheduleInventory(): void {
    if (this.unloaded || this.inventoryRunning || this.inventoryTimer !== undefined || this.pendingInventoryGeneration === undefined) return;
    this.inventoryTimer = setTimeout(() => {
      this.inventoryTimer = undefined;
      const generation = this.pendingInventoryGeneration;
      if (this.unloaded || generation === undefined) return;
      this.pendingInventoryGeneration = undefined;
      this.inventoryRunning = true;
      void this.refreshProperties(generation).finally(() => {
        this.inventoryRunning = false;
        this.scheduleInventory();
      });
    }, 0);
  }
  private cancelInventory(): void {
    this.invalidateInventory();
    clearTimeout(this.inventoryTimer);
    this.inventoryTimer = undefined;
  }

  private async refreshProperties(generation: number): Promise<void> {
    try {
      const files = this.app.vault.getMarkdownFiles();
      if (files.length > 10000) return;
      // Read metadata inside the existing cancellable batches, rather than mapping
      // the whole vault synchronously before the first generation check.
      const unique = await uniqueNoteIdentities(files, file => {
        const cache = this.app.metadataCache.getFileCache(file);
        return { path: file.path, ready: cache !== null, identity: cache?.frontmatter?.['memoro_id'] as unknown };
      }, () => !this.unloaded && this.inventoryGeneration === generation);
      if (this.unloaded || this.inventoryGeneration !== generation) return;
      this.propertyPaths = unique;
      for (const record of this.follows?.list() ?? []) {
        if (record.enrollment.identityMode !== 'frontmatter') continue;
        const path = unique.get(record.enrollment.noteId);
        const file = files.find(candidate => candidate.path === path);
        if (!path || !file) continue;
        this.registry?.bindProperty(record.enrollment.noteId, path);
        this.confirmedFiles.set(record.enrollment.noteId, file);
      }
      this.observer?.reconcile(); this.outbox?.wake();
    } catch { /* Incomplete or ambiguous inventory retains no property authority. */ }
  }
  onunload(): void {
    this.unloaded = true; this.cancelInventory(); this.modal?.close(); this.modal = undefined;
    this.observer?.dispose(); this.observer = undefined;
    this.confirmedFiles.clear();
    this.outbox?.dispose(); this.outbox = undefined;
    this.registry?.close(); this.registry = undefined;
    // Forget session credentials; preserve connection identity so an outbox can resume after explicit pairing.
    this.connection?.dispose(); this.connection = undefined;
    void this.releaseOutbox?.(); this.releaseOutbox = undefined;
  }
}

class ConnectionModal extends Modal {
  private unsubscribe: (() => void) | undefined;
  constructor(app: App, private readonly plugin: MemoroPlugin) { super(app); }
  onOpen(): void { this.setTitle('Connect to Memoro'); this.unsubscribe = renderConnection(this.contentEl, this.plugin); }
  onClose(): void { this.unsubscribe?.(); this.contentEl.empty(); }
}
class MemoroSettings extends PluginSettingTab {
  private unsubscribe: (() => void) | undefined;
  constructor(app: App, private readonly memoro: MemoroPlugin) { super(app, memoro); }
  display(): void { this.unsubscribe?.(); this.containerEl.empty(); this.unsubscribe = renderConnection(this.containerEl, this.memoro); }
  hide(): void { this.unsubscribe?.(); this.unsubscribe = undefined; this.containerEl.empty(); }
}
function renderConnection(container: HTMLElement, plugin: MemoroPlugin): () => void {
  const connection = plugin.connection; const device = plugin.device;
  if (!connection || !device) { container.createEl('p', { text: 'Memoro is unavailable on this device.' }); return () => undefined; }
  container.createEl('p', { text: 'Linux only. Enable Obsidian integration in Memoro and create a one-use pairing code.' });
  container.createEl('p', { text: 'After a temporary network failure, reconnect the saved session. After restarting the plugin or an authorization failure, pair again. Tokens remain in session memory; no credentials are saved in your vault.' });
  let endpoint = device.endpoint; let code = '';
  let allowObserve = preferredObserveGrant(connection.state, plugin.outbox?.store.savedOwner() ?? null);
  new Setting(container).setName('Allow following individually approved notes').setDesc('Also enable whole-note permission in Memoro. Changing grants replaces the connection; resolve all queued work first.').addToggle(toggle => toggle.setValue(allowObserve).onChange(value => { allowObserve = value; }));
  new Setting(container).setName('Local Memoro endpoint').setDesc('Copy the address displayed in Memoro.').addText(input => {
    input.setPlaceholder('http://127.0.0.1:port').setValue(endpoint).onChange(value => { endpoint = value; });
    input.inputEl.setAttribute('aria-label', 'Local Memoro endpoint');
  });
  new Setting(container).setName('Pairing code').addText(input => {
    input.inputEl.type = 'password'; input.inputEl.autocomplete = 'off';
    input.inputEl.setAttribute('aria-label', 'Memoro pairing code');
    input.onChange(value => { code = value; });
  });
  const status = container.createEl('p', { attr: { role: 'status' } });
  let connectButton: HTMLButtonElement | undefined;
  let reconnectButton: HTMLButtonElement | undefined;
  new Setting(container).setName('Connection').setDesc('Grants capture and status access. Ratings stay in Memoro.')
    .addButton(button => {
      connectButton = button.buttonEl;
      button.setButtonText('Connect').setCta().onClick(async () => {
        try { const validated = validateEndpoint(endpoint); if (plugin.outbox?.store.list().some(entry => !entry.receipt) && allowObserve !== (plugin.outbox.store.savedOwner()?.grantedScopes?.includes('observe') ?? false)) throw new Error('Resolve queued operations before changing scopes.');
          device.saveEndpoint(validated); await connection.connect(validated, code, allowObserve); }
        catch (error) { new Notice(error instanceof Error ? error.message : 'Check the local endpoint and device state permissions.'); }
      });
    }).addButton(button => { reconnectButton = button.buttonEl; button.setButtonText('Reconnect saved session')
      .onClick(async () => { await connection.reconnect(); });
    }).addButton(button => button.setButtonText('Disconnect and revoke').onClick(() => { new DisconnectModal(plugin.app, connection).open(); }));
  return connection.subscribe(state => {
    if (reconnectButton) reconnectButton.disabled = !connection.canReconnect;
    status.setText(state.workspaceLabel ? `${state.message} — ${state.workspaceLabel}` : state.message);
    if (connectButton) connectButton.disabled = state.phase === 'connecting';
  });
}
