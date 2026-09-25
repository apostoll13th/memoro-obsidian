import { Modal, Notice, Setting, type App } from 'obsidian';

export class VaultRecoveryModal extends Modal {
  private retired = false;
  private busy = false;
  constructor(app: App, private readonly recover: (previousPath: string) => Promise<void>) { super(app); }
  onOpen(): void {
    this.setTitle('Recover a moved vault');
    this.contentEl.createEl('p', { text:
      'Use only for the original vault after a rename or move on this installation. The previous path must no longer exist. Recovery reuses its saved queue and note identities; it does not merge data or copy notes.' });
    this.contentEl.createEl('p', { text:
      'Do this before pairing or capturing in the new location. Local state at the new location is never overwritten. Both vault queues must be closed elsewhere. Reload this plugin after the recovery attempt, then pair again and confirm note identities.' });
    let path = '';
    let confirmed = false;
    new Setting(this.contentEl).setName('Previous absolute vault path')
      .addText(input => input.onChange(value => { path = value; }));
    new Setting(this.contentEl).setName('This is the original moved vault, not a copy')
      .addToggle(toggle => toggle.onChange(value => { confirmed = value; }));
    new Setting(this.contentEl)
      .addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(button => button.setButtonText('Recover saved identity').onClick(async () => {
        if (this.retired || this.busy) return;
        if (!confirmed) { new Notice('Confirm this is the original moved vault. Copies keep independent identities.'); return; }
        this.busy = true; button.setDisabled(true);
        try {
          await this.recover(path);
          new Notice('Vault identity recovered. Reload the plugin, pair again, and confirm linked notes.');
          this.close();
        } catch (error) {
          new Notice((error instanceof Error ? error.message : 'Recovery failed.')
            + ' Reload the plugin before another attempt.');
        }
      }));
  }
  onClose(): void { this.retired = true; this.contentEl.empty(); }
}
