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
  const command = pending[0]?.command ?? {
    protocolVersion: 1 as const, operation: 'unfollow' as const, commandId: randomUUID(),
    connectionId: record.connectionId, workspaceEpoch: record.enrollment.workspaceEpoch,
    enrollmentId: record.enrollment.id, expectedRevision: record.enrollment.revision,
  };
  if (!pending.length) follows.prepare(command, record.path);
  const result = await connection.changeEnrollment(command);
  follows.confirm(command.commandId, result);
}
