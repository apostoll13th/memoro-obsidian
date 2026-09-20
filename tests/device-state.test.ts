import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { DeviceState, createPrivateJson } from '../src/device-state';

describe('device-local identity and configuration', () => {
  it('retains installation/vault identity across reopen without writing vault files or tokens', () => {
    const root = mkdtempSync(join(tmpdir(), 'memoro-plugin-state-'));
    try {
      const first = new DeviceState(join(root, 'state'), join(root, 'vault'));
      first.saveEndpoint('http://127.0.0.1:4567');
      const reopened = new DeviceState(join(root, 'state'), join(root, 'vault'));
      expect(reopened.installationId).toBe(first.installationId);
      expect(reopened.vaultId).toBe(first.vaultId);
      expect(reopened.endpoint).toBe(first.endpoint);
      expect(readdirSync(root)).toEqual(['state']);
      expect(statSync(first.directory).mode & 0o777).toBe(0o700);
      const saved = readdirSync(first.directory).map(name => {
        const path = join(first.directory, name);
        expect(statSync(path).mode & 0o777).toBe(0o600);
        return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      });
      expect(Object.keys(saved[0]!).sort()).toEqual(['endpoint', 'vaultId', 'version']);
      expect(new DeviceState(join(root, 'state'), join(root, 'copied-vault')).vaultId).not.toBe(first.vaultId);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it('publishes an initial identity without overwriting another creator', () => {
    const root = mkdtempSync(join(tmpdir(), 'memoro-plugin-identity-'));
    try {
      const file = join(root, 'identity.json');
      createPrivateJson(file, { identity: 'first' });
      createPrivateJson(file, { identity: 'second' });
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ identity: 'first' });
      expect(readdirSync(root)).toEqual(['identity.json']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it('fails closed on corrupted installation identity instead of silently generating another one', () => {
    const root = mkdtempSync(join(tmpdir(), 'memoro-plugin-state-'));
    try {
      new DeviceState(root, '/disposable-vault');
      writeFileSync(join(root, 'installation.json'), '{}');
      expect(() => new DeviceState(root, '/disposable-vault')).toThrow();
      expect(readFileSync(join(root, 'installation.json'), 'utf8')).toBe('{}');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
