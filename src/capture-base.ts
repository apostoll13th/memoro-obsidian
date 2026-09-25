import { ProtocolFailure, TransportFailure, type ConnectionController } from './connection';
import type { OutboxOwner, OutboxStore } from './outbox';

/** A capture receipt is never an observed head; only a read or observation establishes it. */
export async function resolveCaptureBase(input: {
  connection: Pick<ConnectionController, 'state' | 'originHead' | 'waitForReconnect'>;
  store: OutboxStore;
  owner: OutboxOwner;
  noteId: string;
  newIdentity: boolean;
  isCurrent: () => boolean;
}): Promise<string | null | undefined> {
  const { connection, store, owner, noteId, isCurrent } = input;
  if (!isCurrent()) return undefined;
  if (connection.state.phase === 'connected') {
    try {
      const head = await connection.originHead(noteId);
      if (!isCurrent()) return undefined;
      if (head?.lifecycle === 'archived') throw new ProtocolFailure('ORIGIN_CONFLICT', false);
      const base = head?.sourceVersionId ?? null;
      store.rememberHead(owner, noteId, base);
      return base;
    } catch (error) {
      if (!(error instanceof TransportFailure)) throw error;
      if (!isCurrent()) return undefined;
      connection.waitForReconnect();
    }
  }
  const remembered = store.rememberedHead(owner, noteId);
  if (!remembered && !input.newIdentity) throw new Error('No saved Source version for this note. Reconnect before capturing.');
  return remembered?.sourceVersionId ?? null;
}
