import { beforeEach, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import type { ConnectionController } from '../src/connection';
const ui = vi.hoisted(() => ({ buttons: [] as { label: string; click: (() => unknown) | undefined }[] }));
vi.mock('obsidian', () => ({
  Modal: class {
    contentEl = { createEl: vi.fn(), empty: vi.fn() };
    setTitle() {}
    close() { (this as unknown as { onClose(): void }).onClose(); }
  },
  Notice: class {},
  Setting: class {
    addButton(configure: (button: unknown) => void) {
      const item = { label: '', click: undefined as (() => unknown) | undefined };
      const button = {
        setButtonText(label: string) { item.label = label; return button; },
        setWarning() { return button; },
        setDisabled() { return button; },
        onClick(click: () => unknown) { item.click = click; return button; },
      };
      configure(button); ui.buttons.push(item); return this;
    }
  },
}));
import { DisconnectModal } from '../src/disconnect-modal';
beforeEach(() => { ui.buttons = []; });
it('cancel/close never revokes and a late approval from a closed modal is ignored', async () => {
  const disconnect = vi.fn();
  const modal = new DisconnectModal({} as App, { state: {}, disconnect } as unknown as ConnectionController);
  modal.onOpen();
  ui.buttons.find(button => button.label === 'Cancel')!.click!();
  await ui.buttons.find(button => button.label === 'Disconnect and revoke')!.click!();
  expect(disconnect).not.toHaveBeenCalled();
});
it('explicit approval submits once and is bound to the displayed session', async () => {
  const state = {};
  const disconnect = vi.fn().mockResolvedValue(undefined);
  const modal = new DisconnectModal({} as App, { state, disconnect } as unknown as ConnectionController);
  modal.onOpen();
  const approve = ui.buttons.find(button => button.label === 'Disconnect and revoke')!.click!;
  await Promise.all([approve(), approve()]);
  expect(disconnect).toHaveBeenCalledExactlyOnceWith(state);
});
