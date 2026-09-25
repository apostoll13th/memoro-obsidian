import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, fsyncSync, lstatSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { acquireOutboxLease } from './outbox-lease';
import { z } from 'zod';

const installationSchema = z.strictObject({ version: z.literal(1), installationId: z.uuid() });
const vaultSchema = z.strictObject({ version: z.literal(1), vaultId: z.uuid(), endpoint: z.string().max(128) });
const movedVaultSchema = z.strictObject({ version: z.literal(2), status: z.literal('moved'),
  vaultId: z.uuid(), endpoint: z.string().max(128), targetKey: z.string().regex(/^[0-9a-f]{64}$/) });

/** Plugin-owned Linux state outside the vault. Credentials never enter these schemas. */
export class DeviceState {
  readonly installationId: string;
  readonly vaultId: string;
  readonly directory: string;
  private readonly vaultFile: string;
  private endpointValue: string;
  private retired = false;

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
    const storedVault = readPrivateJson(this.vaultFile);
    if (movedVaultSchema.safeParse(storedVault).success) {
      throw new Error('This former vault location was retired by an explicit move. Open the moved vault; do not reuse its saved identity for a copy.');
    }
    const vault = vaultSchema.parse(storedVault);
    this.vaultId = vault.vaultId; this.endpointValue = vault.endpoint;
  }
  /**
   * Call only after retiring local stores/releasing their lease. Both queues are
   * locked here; no data files are moved or rewritten, only path bindings.
   */
  async recoverMovedVault(previousPath: string): Promise<void> {
    if (this.retired) throw new Error('Reload the plugin after a vault recovery attempt.');
    if (!isAbsolute(previousPath)) throw new Error('Enter the previous absolute vault path.');
    if (lstatSync(previousPath, { throwIfNoEntry: false }) !== undefined) {
      throw new Error('The previous vault path still exists. Copies cannot adopt another vault identity.');
    }
    const previousKey = createHash('sha256').update(resolve(previousPath)).digest('hex');
    const previousFile = join(this.directory, `vault-${previousKey}.json`);
    if (previousFile === this.vaultFile) throw new Error('Choose a different previous vault path.');
    const original = readPrivateJson(previousFile);
    const parsed = z.union([vaultSchema, movedVaultSchema]).safeParse(original);
    if (!parsed.success) throw new Error('No compatible saved identity exists for that previous path on this installation.');
    const targetKey = this.vaultFile.slice(this.vaultFile.lastIndexOf('vault-') + 6, -5);
    const previous = parsed.data;
    if (previous.version === 2 && previous.targetKey !== targetKey) {
      throw new Error('That identity was moved to another path. Recovery cannot retarget it.');
    }
    if (previous.vaultId === this.vaultId) {
      if (previous.version === 2) return;
      throw new Error('Two active paths share this identity. Reconcile their bindings before recovery.');
    }
    const releaseCurrent = await acquireOutboxLease(this.directory, this.vaultId);
    try {
      const releasePrevious = await acquireOutboxLease(this.directory, previous.vaultId);
      try {
        const current = vaultSchema.parse(readPrivateJson(this.vaultFile));
        if (current.vaultId !== this.vaultId || JSON.stringify(readPrivateJson(previousFile)) !== JSON.stringify(original)) {
          throw new Error('Vault binding changed. Reload before recovery.');
        }
        if (lstatSync(previousPath, { throwIfNoEntry: false }) !== undefined) throw new Error('The previous vault path reappeared; recovery stopped.');
        for (const prefix of ['outbox', 'notes', 'follows']) {
          if (readPrivateJson(join(this.directory, `${prefix}-${this.vaultId}.json`), 16 * 1024 * 1024) !== undefined) {
            throw new Error('This new vault already has local state. Export/reconcile it first; recovery never merges or overwrites queues.');
          }
        }
        this.retired = true;
        createPrivateJson(`${previousFile}.before-move-${randomUUID()}`, original);
        createPrivateJson(`${this.vaultFile}.before-move-${randomUUID()}`, current);
        // Retire the old location first. Its durable target permits an interrupted
        // operation to resume only at the explicitly approved new location.
        writePrivateJson(previousFile, { version: 2, status: 'moved', vaultId: previous.vaultId,
          endpoint: previous.endpoint, targetKey });
        writePrivateJson(this.vaultFile, { version: 1, vaultId: previous.vaultId, endpoint: previous.endpoint });
      } finally { await releasePrevious(); }
    } finally { await releaseCurrent(); }
  }

  get endpoint(): string { return this.endpointValue; }
  saveEndpoint(endpoint: string): void {
    if (this.retired) throw new Error('Reload the plugin after vault recovery before changing the endpoint.');
    const current = vaultSchema.safeParse(readPrivateJson(this.vaultFile));
    if (!current.success || current.data.vaultId !== this.vaultId) throw new Error('Vault binding changed; reload the plugin.');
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
