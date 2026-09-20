import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { realpathSync } from 'node:fs';

/** Linux abstract socket: exclusive ownership, no filesystem lock to survive a crash. */
export async function acquireOutboxLease(directory: string, vaultId: string): Promise<() => Promise<void>> {
  if (process.platform !== 'linux') throw new Error('Outbox supports Linux only');
  const key = createHash('sha256').update(realpathSync(directory)).update('\0').update(vaultId).digest('hex');
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', () => reject(new Error('This vault queue is already open in another plugin instance.')));
    server.listen(`\0memoro-outbox-${key}`, resolve);
  });
  let released: Promise<void> | undefined;
  return () => released ??= new Promise<void>(resolve => server.close(() => resolve()));
}
