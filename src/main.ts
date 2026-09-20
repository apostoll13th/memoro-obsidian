import { FileSystemAdapter, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting, requestUrl, type App, type Editor, type MarkdownFileInfo } from 'obsidian';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { ProtocolFailure, ConnectionController, validateEndpoint, type HttpTransport } from './connection';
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
  private releaseOutbox: (() => Promise<void>) | undefined;
  private unloaded = false;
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
      this.registry = new NoteRegistry(this.device.directory, this.device.vaultId); }
    catch (error) { await release(); this.releaseOutbox = undefined; throw error; }
    this.connection = new ConnectionController(transport, this.device);
    this.outbox = new OutboxWorker(store, this.connection);
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      try { this.registry?.rename(oldPath, file.path); } catch { new Notice('Memoro note identity needs explicit relinking. Reload the plugin before capturing.'); this.registry?.close(); }
    }));
    this.registerEvent(this.app.vault.on('delete', file => this.registry?.forgetLiveIdentity(file.path)));
    const previewCapture = (editor: Editor, view: MarkdownView | MarkdownFileInfo, mode: 'learning' | 'source_only') => {
      try {
        if (!view.file || !this.connection || !this.registry || !this.outbox || !this.device) throw new Error('Open a Markdown note and connect to Memoro first.');
        const preview = selectionPreview(editor.getValue(), editor.posToOffset(editor.getCursor('from')), editor.posToOffset(editor.getCursor('to')));
        this.showModal(new CaptureModal(this.app, view.file, view.file.path, preview, this.connection, this.registry, this.outbox, this.device.vaultId, mode));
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
      }));
    } });
    this.addCommand({ id: 'delivery-queue', name: 'Open delivery queue', callback: () => { if (this.outbox && this.registry) this.showModal(new OutboxModal(this.app, this.outbox, this.registry)); } });
    const statusBar = this.addStatusBarItem();
    this.register(this.connection.subscribe(state => {
      statusBar.setText(`Memoro: ${state.phase}`); statusBar.setAttribute('aria-label', `Memoro: ${state.message}`);
    }));
    this.addSettingTab(new MemoroSettings(this.app, this));
    this.addCommand({ id: 'connect', name: 'Connect to Memoro', callback: () => this.showModal(new ConnectionModal(this.app, this)) });
    this.addCommand({ id: 'disconnect', name: 'Disconnect and revoke Memoro access', callback: () => { void this.connection?.disconnect(); } });
  }
  onunload(): void {
    this.unloaded = true; this.modal?.close(); this.modal = undefined;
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
  container.createEl('p', { text: 'Reconnect after restarting either app. Tokens remain in session memory; no credentials are saved in your vault.' });
  let endpoint = device.endpoint; let code = '';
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
  new Setting(container).setName('Connection').setDesc('Grants capture and status access. Ratings stay in Memoro.')
    .addButton(button => {
      connectButton = button.buttonEl;
      button.setButtonText('Connect').setCta().onClick(async () => {
        try { const validated = validateEndpoint(endpoint); device.saveEndpoint(validated); await connection.connect(validated, code); }
        catch { new Notice('Check the local endpoint and device state permissions.'); }
      });
    }).addButton(button => button.setButtonText('Disconnect and revoke').onClick(() => { void connection.disconnect(); }));
  return connection.subscribe(state => {
    status.setText(state.workspaceLabel ? `${state.message} — ${state.workspaceLabel}` : state.message);
    if (connectButton) connectButton.disabled = state.phase === 'connecting';
  });
}
