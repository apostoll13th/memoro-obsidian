import { Modal, Notice, Setting, type App } from 'obsidian';
import type { ConnectionController, ConnectionState } from './connection';

/** Approval is bound to the connection shown when this dialog opens. */
export class DisconnectModal extends Modal {
  private retired = false;
  private approved = false;
  private readonly expected: ConnectionState;
  constructor(app: App, private readonly connection: ConnectionController) {
    super(app);
    this.expected = connection.state;
  }
  onOpen(): void {
    this.setTitle('Disconnect Memoro?');
    this.contentEl.createEl('p', { text:
      'Following and queued delivery will stop. Local queued text is kept, and already sent commands may still have completed. Saved material and learning history in Memoro are not deleted.' });
    this.contentEl.createEl('p', { text:
      'Memoro will be asked to revoke access when a session token is available. If revocation cannot be confirmed, disable integration in Memoro. Pair again to continue; a replaced connection may require explicit note relinking. Resolve unknown deliveries before creating replacements.' });
    new Setting(this.contentEl)
      .addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(button => button.setButtonText('Disconnect and revoke').setWarning().onClick(async () => {
        if (this.retired || this.approved) return;
        this.approved = true;
        button.setDisabled(true);
        try { await this.connection.disconnect(this.expected); this.close(); }
        catch (error) {
          if (!this.retired) new Notice(error instanceof Error ? error.message : 'Connection changed. Reopen this dialog.');
        }
      }));
  }
  onClose(): void { this.retired = true; this.contentEl.empty(); }
}
