import { join } from 'node:path';
import { z } from 'zod';
import { obsidianEnrollmentCommandSchema, obsidianEnrollmentSchema, type ObsidianEnrollmentCommand } from './obsidian-enrollment';
import { readPrivateJson, writePrivateJson } from './device-state';

const record = z.strictObject({ enrollment: obsidianEnrollmentSchema, connectionId: z.uuid(), path: z.string().min(1).max(2048) });
const envelope = z.strictObject({ version: z.literal(1), records: z.array(record).max(100),
  pending: z.array(z.strictObject({ command: obsidianEnrollmentCommandSchema, path: z.string().min(1).max(2048) })).max(100) });
export type FollowRecord = z.infer<typeof record>;
/** Durable consent/recovery metadata; never a token or copied-vault grant. */
export class FollowStore {
  private value: z.infer<typeof envelope>;
  private readonly path: string;
  private closed = false;
  constructor(directory: string, private readonly vaultId: string) {
    this.path = join(directory, `follows-${z.uuid().parse(vaultId)}.json`);
    const stored = readPrivateJson(this.path);
    this.value = envelope.parse(stored === undefined ? { version: 1, records: [], pending: [] } : stored);
    if (this.value.records.some(item => item.enrollment.vaultId !== vaultId) ||
      new Set(this.value.records.map(item => item.enrollment.noteId)).size !== this.value.records.length) throw new Error('Conflicting followed note identities');
  }
  list(): FollowRecord[] { return structuredClone(this.value.records); }
  pending() { return structuredClone(this.value.pending); }
  prepare(command: ObsidianEnrollmentCommand, path: string): void {
    if (command.operation === 'follow' && this.value.records.length >= 100 && !this.value.records.some(item => item.enrollment.noteId === command.noteId)) throw new Error('At most 100 notes can be followed on this device.');
    if (this.value.pending.some(item => item.command.commandId === command.commandId)) throw new Error('Enrollment command already pending');
    this.save({ ...this.value, pending: [...this.value.pending, { command, path }] });
  }
  confirm(commandId: string, enrollment: FollowRecord['enrollment']): void {
    const pending = this.value.pending.find(item => item.command.commandId === commandId);
    if (!pending || enrollment.vaultId !== this.vaultId || enrollment.workspaceEpoch !== pending.command.workspaceEpoch ||
      (pending.command.operation === 'follow' ? enrollment.noteId !== pending.command.noteId : enrollment.id !== pending.command.enrollmentId)) throw new Error('Enrollment result mismatch');
    const records = this.value.records.filter(item => item.enrollment.noteId !== enrollment.noteId);
    if (enrollment.lifecycle === 'active') records.push({ enrollment, connectionId: pending.command.connectionId, path: pending.path });
    this.save({ ...this.value, records, pending: this.value.pending.filter(item => item.command.commandId !== commandId) });
  }
  discardPending(commandId: string): void {
    this.save({ ...this.value, pending: this.value.pending.filter(item => item.command.commandId !== commandId) });
  }
  renameHints(oldPath: string, newPath: string): void {
    const rename = (path: string) => path === oldPath || path.startsWith(oldPath + '/') ? newPath + path.slice(oldPath.length) : path;
    const next = { ...this.value, records: this.value.records.map(item => ({ ...item, path: rename(item.path) })),
      pending: this.value.pending.map(item => ({ ...item, path: rename(item.path) })) };
    if (JSON.stringify(next) !== JSON.stringify(this.value)) this.save(next);
  }
  available(): boolean { return !this.closed; }
  close(): void { this.closed = true; }
  private save(value: z.infer<typeof envelope>): void {
    if (this.closed) throw new Error('Follow storage unavailable; reload the plugin.');
    const parsed = envelope.parse(value);
    try { writePrivateJson(this.path, parsed); } catch { this.closed = true; throw new Error('Follow storage failed; reload before retrying.'); }
    this.value = parsed;
  }
}
