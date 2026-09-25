import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
const script = resolve('scripts/check-protocol-pin.mjs');
const write = (root: string, path: string, value: string | Buffer) => { const target = join(root, path); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, value); };
it('refuses required upstream verification without a checkout and labels local-only checks honestly', () => {
  const missing = spawnSync(process.execPath, [script, '--require-upstream'], { encoding: 'utf8' });
  expect(missing.status).not.toBe(0); expect(missing.stderr).toContain('upstream checkout is required');
  const local = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  expect(local.status).toBe(0); expect(local.stdout).toContain('upstream comparison NOT performed');
});
it('compares immutable committed protocol and extension bytes, ignoring a dirty upstream worktree', () => {
  const root = mkdtempSync(join(tmpdir(), 'memoro-pin-')); directories.push(root);
  const plugin = join(root, 'plugin'); const upstream = join(root, 'upstream'); mkdirSync(upstream);
  const paths = [
    ['src/protocol-v1.ts', 'packages/contracts/src/obsidian-protocol.ts'],
    ['tests/fixtures/obsidian-v1.json', 'packages/contracts/tests/fixtures/obsidian-v1.json'],
    ['src/obsidian-enrollment.ts', 'packages/contracts/src/obsidian-enrollment.ts'],
    ['tests/fixtures/obsidian-enrollment-v1.json', 'packages/contracts/tests/fixtures/obsidian-enrollment-v1.json'],
  ] as const;
  for (const [local, remote] of paths) { const bytes = readFileSync(local); write(plugin, local, bytes); write(upstream, remote, bytes); }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: upstream, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init'); git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  const sha = git('rev-parse', 'HEAD');
  const pin = JSON.parse(readFileSync('docs/PROTOCOL_PIN.json', 'utf8'));
  pin.memoroBaseCommit = sha; pin.enrollmentExtension.memoroCommit = sha;
  write(plugin, 'docs/PROTOCOL_PIN.json', JSON.stringify(pin));
  const run = () => spawnSync(process.execPath, [script, upstream, '--require-upstream'], { cwd: plugin, encoding: 'utf8' });
  expect(run().status).toBe(0);
  write(upstream, paths[0][1], 'changed upstream schema');
  expect(run().status).toBe(0);
  git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'changed');
  pin.memoroBaseCommit = git('rev-parse', 'HEAD'); write(plugin, 'docs/PROTOCOL_PIN.json', JSON.stringify(pin));
  const mismatch = run(); expect(mismatch.status).not.toBe(0); expect(mismatch.stderr).toContain('Pinned upstream differs');
});
