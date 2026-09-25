import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, fsyncSync, lstatSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';

const installationSchema = z.strictObject({ version: z.literal(1), installationId: z.uuid() });
const vaultSchema = z.strictObject({ version: z.literal(1), vaultId: z.uuid(), endpoint: z.string().max(128) });

/** Plugin-owned Linux state outside the vault. Credentials never enter these schemas. */
export class DeviceState {
  readonly installationId: string;
  readonly vaultId: string;
  readonly directory: string;
  private readonly vaultFile: string;
  private endpointValue: string;

  constructor(root: string, vaultPath: string) {
    ensurePrivateDirectory(root);
    const installationFile = join(root, 'installation.json');
    createPrivateJson(installationFile, { version: 1, installationId: randomUUID() });
    this.installationId = installationSchema.parse(readPrivateJson(installationFile)).installationId;
    this.directory = join(root, this.installationId);
    ensurePrivateDirectory(this.directory);
    const vaultKey = createHash('sha256').update(resolve(vaultPath)).digest('hex');
    this.vaultFile = join(this.directory, `vault-${vaultKey}.json`);
    createPrivateJson(this.vaultFile, { version: 1, vaultId: randomUUID(), endpoint: '' });
    const vault = vaultSchema.parse(readPrivateJson(this.vaultFile));
    this.vaultId = vault.vaultId; this.endpointValue = vault.endpoint;
  }
  get endpoint(): string { return this.endpointValue; }
  saveEndpoint(endpoint: string): void {
    const value = vaultSchema.parse({ version: 1, vaultId: this.vaultId, endpoint });
    writePrivateJson(this.vaultFile, value); this.endpointValue = endpoint;
  }
}

export function ensurePrivateDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw new Error('Private state path must be a directory');
  chmodSync(directory, 0o700);
}
export function readPrivateJson(path: string, maxBytes = 2 * 1024 * 1024): unknown {
  let stat;
  try { stat = lstatSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('Invalid private state file');
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}
export function writePrivateJson(path: string, value: unknown): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(file, JSON.stringify(value)); fsyncSync(file); } finally { closeSync(file); }
    renameSync(temporary, path);
    const directory = openSync(dirname(path), 'r');
    try { fsyncSync(directory); } finally { closeSync(directory); }
  } finally { rmSync(temporary, { force: true }); }
}

/** Publish an initial identity without replacing a competing creator's identity. */
export function createPrivateJson(path: string, value: unknown): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(file, JSON.stringify(value)); fsyncSync(file); } finally { closeSync(file); }
    try { linkSync(temporary, path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const directory = openSync(dirname(path), 'r');
    try { fsyncSync(directory); } finally { closeSync(directory); }
  } finally { rmSync(temporary, { force: true }); }
}


/** Reject unknown formats before any migration or write; never reset to empty state. */
export function assertStateVersion(value: unknown, label: string, supported: readonly number[]): void {
  if (value === undefined) return;
  const version = value !== null && typeof value === 'object' && 'version' in value ? value.version : undefined;
  if (typeof version !== 'number' || !supported.includes(version)) {
    throw new Error(`${label} uses an unsupported state format (${String(version)}). Reinstall a compatible plugin; the file was not changed.`);
  }
}

/** Backup precedes atomic replacement. Retained backups require explicit owner cleanup. */
export function migratePrivateJson(path: string, original: unknown, next: unknown, previousVersion = 1): void {
  createPrivateJson(`${path}.v${previousVersion}-backup-${randomUUID()}`, original);
  writePrivateJson(path, next);
}
