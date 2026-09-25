import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { DeviceState } from '../src/device-state';
import { acquireOutboxLease } from '../src/outbox-lease';

it('explicitly moves only the binding, preserves old queued bytes and retires the former path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-vault-move-'));
  try {
    const oldPath = join(root, 'old'); const newPath = join(root, 'new'); const state = join(root, 'state');
    mkdirSync(oldPath);
    const old = new DeviceState(state, oldPath);
    const queue = join(old.directory, `outbox-${old.vaultId}.json`);
    writeFileSync(queue, '{"private":"pending approved text"}');
    renameSync(oldPath, newPath);
    const moved = new DeviceState(state, newPath);
    expect(moved.vaultId).not.toBe(old.vaultId);
    await moved.recoverMovedVault(oldPath);
    expect(new DeviceState(state, newPath).vaultId).toBe(old.vaultId);
    expect(readFileSync(queue, 'utf8')).toBe('{"private":"pending approved text"}');
    expect(() => moved.saveEndpoint('http://127.0.0.1:1234')).toThrow('Reload');
    mkdirSync(oldPath);
    expect(() => new DeviceState(state, oldPath)).toThrow('retired');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('rejects copies, occupied old queues and nonempty destination state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-vault-guards-'));
  try {
    const oldPath = join(root, 'old'); const newPath = join(root, 'new'); const state = join(root, 'state');
    mkdirSync(oldPath); mkdirSync(newPath);
    const old = new DeviceState(state, oldPath); const moved = new DeviceState(state, newPath);
    await expect(moved.recoverMovedVault(oldPath)).rejects.toThrow('still exists');
    rmSync(oldPath, { recursive: true });
    const release = await acquireOutboxLease(old.directory, old.vaultId);
    try { await expect(moved.recoverMovedVault(oldPath)).rejects.toThrow('already open'); }
    finally { await release(); }
    writeFileSync(join(moved.directory, `notes-${moved.vaultId}.json`), '{}');
    await expect(moved.recoverMovedVault(oldPath)).rejects.toThrow('already has local state');
    expect(new DeviceState(state, newPath).vaultId).toBe(moved.vaultId);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('resumes a durable interrupted move only for its approved target', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-vault-resume-'));
  try {
    const state = join(root, 'state'); const oldPath = join(root, 'old');
    const newPath = join(root, 'new');
    const old = new DeviceState(state, oldPath); const target = new DeviceState(state, newPath);
    const hash = (path: string) => createHash('sha256').update(path).digest('hex');
    writeFileSync(join(old.directory, `vault-${hash(oldPath)}.json`), JSON.stringify({
      version: 2, status: 'moved', vaultId: old.vaultId, endpoint: '', targetKey: hash(newPath),
    }));
    const other = new DeviceState(state, join(root, 'other'));
    await expect(other.recoverMovedVault(oldPath)).rejects.toThrow('another path');
    await target.recoverMovedVault(oldPath);
    expect(new DeviceState(state, newPath).vaultId).toBe(old.vaultId);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
