import { randomUUID } from 'node:crypto';
import type { ConnectionController } from './connection';
import type { FollowStore } from './follow-store';
import type { OutboxStore } from './outbox';

/** Explicit "different note" approval retires old follow consent before replacing its ID. */
export async function retireReplacedNote(
  noteId: string, follows: FollowStore, outbox: OutboxStore, connection: ConnectionController,
): Promise<void> {
  if (outbox.list().some(entry => entry.command.origin.noteId === noteId && !entry.receipt)) {
    throw new Error('Resolve or explicitly cancel old queued work before enrolling a different note.');
  }
  const record = follows.list().find(item => item.enrollment.noteId === noteId);
  const pending = follows.pending().filter(item =>
    item.command.operation === 'follow' ? item.command.noteId === noteId : item.command.enrollmentId === record?.enrollment.id);
  if (pending.some(item => item.command.operation !== 'unfollow')) {
    throw new Error('Resolve the old note permission operation before replacing its identity.');
  }
  if (!record) return;
  const owner = connection.state;
  if (owner.phase !== 'connected' || owner.connectionId !== record.connectionId
    || owner.workspaceEpoch !== record.enrollment.workspaceEpoch) {
    throw new Error('Reconnect to the original workspace to stop following the old note before replacing it.');
  }
  if (!pending.length) {
    const active = await connection.enrollment(noteId);
    if (owner !== connection.state || JSON.stringify(follows.list().find(item => item.enrollment.noteId === noteId)) !== JSON.stringify(record) ||
      follows.pending().some(item => item.command.operation === 'follow' ? item.command.noteId === noteId : item.command.enrollmentId === record.enrollment.id) ||
      outbox.list().some(entry => entry.command.origin.noteId === noteId && !entry.receipt)) throw new Error('Note permission or queued work changed. Reopen capture.');
    // Explicit identity replacement may proceed after the old local approval is
    // verified absent. Retain the historical tracking; there is no stop receipt.
    if (active === null) return;
    if (active.lifecycle !== 'active' || active.id !== record.enrollment.id || active.revision !== record.enrollment.revision ||
      active.identityMode !== record.enrollment.identityMode) throw new Error('The saved follow approval changed. Resolve the original permission in Follow.');
  }
  const command = pending[0]?.command ?? {
    protocolVersion: 1 as const, operation: 'unfollow' as const, commandId: randomUUID(),
    connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch,
    enrollmentId: record.enrollment.id, expectedRevision: record.enrollment.revision,
  };
  if (!pending.length) follows.prepare(command, record.path);
  let result: Awaited<ReturnType<ConnectionController['changeEnrollment']>>;
  try { result = await connection.changeEnrollment(command); }
  catch (error) {
    if (owner === connection.state) {
      const active = await connection.enrollment(noteId).catch(() => undefined);
      if (owner === connection.state && active === null) throw new Error('No active follow permission in Memoro. The pending stop command outcome is unconfirmed; resolve its tracking in Follow.');
    }
    throw error;
  }
  follows.confirm(command.commandId, result);
}
