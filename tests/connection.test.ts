import { describe, expect, it, vi } from 'vitest';
import { ConnectionController, RequestDeferred, validateEndpoint, preferredObserveGrant, type HttpTransport } from '../src/connection';
import fixture from './fixtures/obsidian-v1.json';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeviceState } from '../src/device-state';
import { obsidianPairRequestSchema, obsidianCommandSchema } from '../src/protocol-v1';
const identity = { installationId: crypto.randomUUID(), vaultId: crypto.randomUUID() };
const epoch = crypto.randomUUID();
const info = { status: 200, body: { protocolVersion: 1, workspaceEpoch: epoch, workspaceLabel: 'Fixture', capabilities: [] } };
const paired = { status: 200, body: { protocolVersion: 1, workspaceEpoch: epoch,
  connectionId: crypto.randomUUID(), token: 'a'.repeat(43), grantedScopes: ['capture', 'status'] } };
const code = 'a'.repeat(32);
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }

describe('plugin connection ownership', () => {
  it('validates loopback endpoints and the shared protocol fixture', () => {
    expect(obsidianCommandSchema.parse(fixture)).toEqual(fixture);
    expect(validateEndpoint('http://127.0.0.1:4567/')).toBe('http://127.0.0.1:4567');
    for (const url of ['http://localhost:4567', 'https://127.0.0.1:4567', 'http://127.0.0.1:80',
      'http://127.0.0.1:4567/path', 'http://127.0.0.1:4567?token=secret', 'http://127.0.0.1:99999']) {
      expect(() => validateEndpoint(url)).toThrow();
    }
  });
  it('pairs with real device state without sending private filesystem or endpoint fields', async () => {
    const root = mkdtempSync(join(tmpdir(), 'memoro-pair-test-'));
    const device = new DeviceState(join(root, 'state'), join(root, 'vault'));
    device.saveEndpoint('http://127.0.0.1:4567');
    const request = vi.fn<HttpTransport['request']>(async (_url, method, body) => {
      if (method === 'GET') return info;
      const valid = obsidianPairRequestSchema.safeParse(body);
      return valid.success ? paired : { status: 400, body: {} };
    });
    const controller = new ConnectionController({ request }, device);
    try {
      expect(await controller.connect(device.endpoint, code)).toBe(true);
      expect(request.mock.calls[1]?.[2]).toEqual({ protocolVersion: 1, code,
        installationId: device.installationId, vaultId: device.vaultId, requestedScopes: ['capture', 'status'] });
    } finally { controller.dispose(); rmSync(root, { recursive: true, force: true }); }
  });
  it('pairs without exposing credentials in state and revokes explicitly', async () => {
    const request = vi.fn<HttpTransport['request']>().mockResolvedValueOnce(info).mockResolvedValueOnce(paired)
      .mockResolvedValueOnce({ status: 200, body: { revoked: true } });
    const controller = new ConnectionController({ request }, identity);
    expect(await controller.connect('http://127.0.0.1:4567', code)).toBe(true);
    expect(controller.state.phase).toBe('connected');
    expect(JSON.stringify(controller.state)).not.toContain(paired.body.token);
    await controller.disconnect();
    expect(request.mock.calls[2]?.[0]).toContain('/v1/revoke');
    expect(controller.state.phase).toBe('disconnected');
    controller.dispose();
  });
  it('does not let a late pairing response reconnect an unloaded owner or retain subscribers', async () => {
    const pending = gate<{ status: number; body: unknown }>();
    const request = vi.fn<HttpTransport['request']>().mockResolvedValueOnce(info).mockReturnValueOnce(pending.promise);
    const controller = new ConnectionController({ request }, identity);
    const listener = vi.fn(); const unsubscribe = controller.subscribe(listener);
    const connecting = controller.connect('http://127.0.0.1:4567', code);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    unsubscribe(); const calls = listener.mock.calls.length;
    controller.dispose(); pending.resolve(paired);
    expect(await connecting).toBe(false);
    expect(listener).toHaveBeenCalledTimes(calls);
    expect(controller.state.phase).not.toBe('connected');
  });
  it('times out, rejects duplicate connect and ignores a late previous reply', async () => {
    const pending = gate<{ status: number; body: unknown }>();
    const request = vi.fn<HttpTransport['request']>().mockReturnValueOnce(pending.promise);
    const controller = new ConnectionController({ request }, identity, 10);
    const first = controller.connect('http://127.0.0.1:4567', code);
    expect(await controller.connect('http://127.0.0.1:4567', code)).toBe(false);
    expect(await first).toBe(false);
    expect(controller.state.phase).toBe('error'); pending.resolve(info);
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    expect(controller.state.phase).toBe('error'); controller.dispose();
  });
});

it('keeps one bounded note-view request scoped to its owner and rejects late responses after unload', async () => {
  const noteId = crypto.randomUUID();
  const pending = gate<{ status: number; body: unknown }>();
  const request = vi.fn<HttpTransport['request']>().mockResolvedValueOnce(info).mockResolvedValueOnce(paired).mockReturnValueOnce(pending.promise);
  const controller = new ConnectionController({ request }, identity);
  await controller.connect('http://127.0.0.1:4567', code);
  const loading = controller.noteView(noteId);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[2]?.[0]).toContain(`/v1/notes/${noteId}/view?workspaceEpoch=${epoch}`);
  controller.dispose();
  pending.resolve({ status: 200, body: { workspaceEpoch: epoch, noteId, status: null, documents: { items: [], nextCursor: null } } });
  await expect(loading).rejects.toThrow();
});
it('rejects a note view for another note even when the response shape is valid', async () => {
  const request = vi.fn<HttpTransport['request']>().mockResolvedValueOnce(info).mockResolvedValueOnce(paired)
    .mockResolvedValueOnce({ status: 200, body: { workspaceEpoch: epoch, noteId: crypto.randomUUID(), status: null, documents: { items: [], nextCursor: null } } });
  const controller = new ConnectionController({ request }, identity);
  await controller.connect('http://127.0.0.1:4567', code);
  await expect(controller.noteView(crypto.randomUUID())).rejects.toThrow('ownership');
  controller.dispose();
});


it('paces the 200 origin/delivery requests for 100 changed notes below the server budget', async () => {
  vi.useFakeTimers();
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  const timestamps: number[] = [];
  const connection = new ConnectionController({ request: async (url, _method, body) => {
    timestamps.push(Date.now());
    if (url.endsWith('/v1/info')) return { ...info, body: { ...info.body, capabilities: ['observe_note', 'status'] } };
    if (url.endsWith('/v1/pair')) return { ...paired, body: { ...paired.body, grantedScopes: ['capture', 'status', 'observe'] } };
    if (url.includes('/v1/origins/')) return { status: 200, body: null };
    const command = obsidianCommandSchema.parse(body);
    return { status: 200, body: { commandId: command.commandId, workspaceEpoch: epoch,
      sourceId: crypto.randomUUID(), sourceVersionId: crypto.randomUUID(), documentId: null } };
  } }, identity);
  const retry = async <T,>(operation: () => Promise<T>): Promise<T> => {
    for (;;) {
      try { return await operation(); }
      catch (error) {
        if (!(error instanceof RequestDeferred)) throw error;
        await vi.advanceTimersByTimeAsync(error.retryAfterMs);
      }
    }
  };
  try {
    await connection.connect('http://127.0.0.1:4567', code, true);
    for (let index = 0; index < 100; index++) {
      const noteId = crypto.randomUUID();
      await retry(() => connection.originHead(noteId));
      await retry(() => connection.deliver({
        protocolVersion: 1, operation: 'observe_note', commandId: crypto.randomUUID(),
        connectionId: paired.body.connectionId, workspaceEpoch: epoch, enrollmentId: crypto.randomUUID(),
        baseVersionId: null, snapshot: `# Note ${index}`,
        origin: { vaultId: identity.vaultId, noteId, identityMode: 'device_registry', title: 'Note', pathHint: `${index}.md` },
      }));
    }
    expect(timestamps).toHaveLength(202);
    for (const at of timestamps.slice(2)) {
      expect(timestamps.slice(2).filter(value => value > at - 60_000 && value <= at).length).toBeLessThanOrEqual(100);
    }
    expect(connection.state.phase).toBe('connected');
  } finally { connection.dispose(); clock.mockRestore(); vi.useRealTimers(); }
});


it.each(['unauthorized', 'refused', 'lost'] as const)('downgrades a connected session after %s without leaking credentials', async failure => {
  const request = vi.fn<HttpTransport['request']>().mockResolvedValueOnce(info).mockResolvedValueOnce(paired);
  if (failure === 'unauthorized') request.mockResolvedValueOnce({ status: 401, body: {} });
  else request.mockRejectedValueOnce(Object.assign(new Error('transport'), failure === 'refused' ? { code: 'ECONNREFUSED' } : {}));
  const controller = new ConnectionController({ request }, identity);
  try {
    await controller.connect('http://127.0.0.1:4567', code);
    await expect(controller.focusMemoro()).rejects.toThrow();
    expect(controller.state.phase).toBe('error');
    expect(controller.state.connectionId).toBe(paired.body.connectionId);
    expect(JSON.stringify(controller.state)).not.toContain(paired.body.token);
    const calls = request.mock.calls.length;
    await expect(controller.focusMemoro()).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(calls);
  } finally { controller.dispose(); }
});

it('ignores a late unauthorized response from a replaced connection', async () => {
  const pending = gate<{ status: number; body: unknown }>();
  const request = vi.fn<HttpTransport['request']>()
    .mockResolvedValueOnce(info).mockResolvedValueOnce(paired).mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(info).mockResolvedValueOnce(paired);
  const controller = new ConnectionController({ request }, identity);
  try {
    await controller.connect('http://127.0.0.1:4567', code);
    const stale = controller.focusMemoro();
    const rejected = expect(stale).rejects.toThrow();
    await controller.connect('http://127.0.0.1:4567', code);
    pending.resolve({ status: 401, body: {} });
    await rejected;
    expect(controller.state.phase).toBe('connected');
  } finally { controller.dispose(); }
});


it('prefills actual observation grants without inferring permission from capabilities', () => {
  const disconnected = { phase: 'disconnected' as const, message: '', endpoint: '' };
  expect(preferredObserveGrant(disconnected, { grantedScopes: ['capture', 'status', 'observe'] })).toBe(true);
  expect(preferredObserveGrant({ ...disconnected, phase: 'connected', grantedScopes: ['capture', 'status'] },
    { grantedScopes: ['observe'] })).toBe(false);
  expect(preferredObserveGrant({ ...disconnected, capabilities: ['observe_note'] }, {})).toBe(false);
  expect(preferredObserveGrant(disconnected, null)).toBe(false);
});

it('refuses a stale disconnect approval after re-pairing without revoking the new session', async () => {
  const request = vi.fn<HttpTransport['request']>()
    .mockResolvedValueOnce(info).mockResolvedValueOnce(paired)
    .mockResolvedValueOnce(info).mockResolvedValueOnce(paired);
  const controller = new ConnectionController({ request }, identity);
  try {
    await controller.connect('http://127.0.0.1:4567', code);
    const old = controller.state;
    await controller.connect('http://127.0.0.1:4567', code);
    await expect(controller.disconnect(old)).rejects.toThrow('Connection changed');
    expect(controller.state.phase).toBe('connected');
    expect(request).toHaveBeenCalledTimes(4);
  } finally { controller.dispose(); }
});


it('preserves the granted observe scope when re-pairing with the prefilled choice', async () => {
  const request = vi.fn<HttpTransport['request']>(async url => url.endsWith('/v1/info') ? info
    : { ...paired, body: { ...paired.body, grantedScopes: ['capture', 'status', 'observe'] } });
  const controller = new ConnectionController({ request }, identity);
  try {
    await controller.connect('http://127.0.0.1:4567', code, true);
    const selected = preferredObserveGrant(controller.state, null);
    await controller.connect('http://127.0.0.1:4567', code, selected);
    expect(request.mock.calls[3]?.[2]).toMatchObject({ requestedScopes: ['capture', 'status', 'observe'] });
  } finally { controller.dispose(); }
});

it.each(['network', 'timeout', 'unauthorized'])('retains a resumable token after %s only when authorization remains valid', async failure => {
  const request = vi.fn<HttpTransport['request']>().mockResolvedValueOnce(info).mockResolvedValueOnce(paired);
  const controller = new ConnectionController({ request }, identity, 5);
  try {
    await controller.connect('http://127.0.0.1:4567', code);
    if (failure === 'timeout') request.mockReturnValueOnce(new Promise(() => {}));
    else if (failure === 'unauthorized') request.mockResolvedValueOnce({ status: 401, body: {} });
    else request.mockRejectedValueOnce(new Error('offline'));
    await expect(controller.focusMemoro()).rejects.toThrow();
    expect(controller.canReconnect).toBe(failure !== 'unauthorized');
    request.mockResolvedValueOnce({ status: 200, body: null });
    expect(await controller.reconnect()).toBe(failure !== 'unauthorized');
    if (failure !== 'unauthorized') {
      expect(request.mock.calls.at(-1)![3]).toBe(paired.body.token);
      expect(controller.state.phase).toBe('connected');
      expect(request.mock.calls.filter(call => call[0].endsWith('/v1/pair'))).toHaveLength(1);
    }
  } finally { controller.dispose(); }
});

it.each([503, 429])('paces temporary refusal and permits pairing (HTTP %s)', async status => {
  const request = vi.fn<HttpTransport['request']>().mockResolvedValueOnce(info).mockResolvedValueOnce(paired)
    .mockResolvedValueOnce({ status, body: { code: 'BUSY', message: 'Busy', retryable: true } });
  const controller = new ConnectionController({ request }, identity);
  try {
    await controller.connect('http://127.0.0.1:4567', code);
    const failure = await controller.focusMemoro().catch(error => error as RequestDeferred);
    expect(failure).toMatchObject({ retryAfterMs: 1000 });
    expect((failure as RequestDeferred).message).toMatch(/Retry in \d+ seconds?/);
    expect((failure as RequestDeferred).message).not.toContain('automatically');
    request.mockResolvedValueOnce(info).mockResolvedValueOnce(paired);
    expect(await controller.connect('http://127.0.0.1:4567', code)).toBe(true);
  } finally { controller.dispose(); }
});

it('backs off repeated protocol BUSY up to a minute and resets after success', async () => {
  let now = 0; const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const request = vi.fn<HttpTransport['request']>().mockResolvedValueOnce(info).mockResolvedValueOnce(paired);
  const controller = new ConnectionController({ request }, identity);
  try {
    await controller.connect('http://127.0.0.1:4567', code);
    for (const delay of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
      request.mockResolvedValueOnce({ status: 503, body: { code: 'BUSY', message: 'Busy', retryable: true } });
      await expect(controller.focusMemoro()).rejects.toMatchObject({ retryAfterMs: delay });
      const count = request.mock.calls.length;
      await expect(controller.focusMemoro()).rejects.toMatchObject({ retryAfterMs: delay });
      expect(request).toHaveBeenCalledTimes(count);
      now += delay;
    }
    request.mockResolvedValueOnce({ status: 200, body: {} }); await controller.focusMemoro();
    request.mockResolvedValueOnce({ status: 503, body: { code: 'BUSY', message: 'Busy', retryable: true } });
    await expect(controller.focusMemoro()).rejects.toMatchObject({ retryAfterMs: 1000 });
    request.mockResolvedValueOnce(info).mockResolvedValueOnce(paired);
    expect(await controller.connect('http://127.0.0.1:4567', code)).toBe(true);
  } finally { controller.dispose(); clock.mockRestore(); }
});

it.each(['unauthorized', 'transport', 'timeout'])('uses session-check feedback for %s', async failure => {
  const request = vi.fn<HttpTransport['request']>().mockResolvedValueOnce(info).mockResolvedValueOnce(paired);
  const controller = new ConnectionController({ request }, identity, 5);
  try {
    await controller.connect('http://127.0.0.1:4567', code);
    controller.waitForReconnect();
    if (failure === 'unauthorized') request.mockResolvedValueOnce({ status: 401, body: {} });
    else if (failure === 'transport') request.mockRejectedValueOnce(new Error('offline'));
    else request.mockReturnValueOnce(new Promise(() => {}));
    expect(await controller.reconnect()).toBe(false);
    expect(controller.state.message).toContain(failure === 'unauthorized' ? 'Pair again' : 'Memoro is unavailable');
    expect(controller.state.message).not.toContain('may have succeeded');
  } finally { controller.dispose(); }
});
it('uses singular retry wording for one second', () => {
  expect(new RequestDeferred(1000).message).toContain('1 second.');
});
