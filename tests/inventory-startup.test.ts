import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { FileSystemAdapter, type App, type TFile, type PluginManifest } from 'obsidian';
import type { ObsidianCommand } from '../src/protocol-v1';
import type { FollowRecord } from '../src/follow-store';
import { DeviceState } from '../src/device-state';
import { FollowStore } from '../src/follow-store';
import { NoteRegistry } from '../src/note-registry';

const http = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('obsidian', () => ({
  FileSystemAdapter: class { constructor(private readonly path: string) {} getBasePath() { return this.path; } },
  Plugin: class {
    constructor(readonly app: App) {}
    registerEvent() {}
    register() {}
    addCommand() {}
    addSettingTab() {}
    addStatusBarItem() { return { setText() {}, setAttribute() {} }; }
  },
  MarkdownView: class {}, Modal: class {}, Notice: class {}, Setting: class {}, PluginSettingTab: class {}, TFile: class {},
  getAllTags: () => [], requestUrl: http.request,
}));
import MemoroPlugin from '../src/main';

class Events {
  private readonly handlers = new Map<string, ((...args: unknown[]) => void)[]>();
  on(name: string, callback: (...args: unknown[]) => void) {
    const callbacks = this.handlers.get(name) ?? [];
    callbacks.push(callback); this.handlers.set(name, callbacks);
    return {};
  }
  emit(name: string, ...args: unknown[]) { for (const callback of this.handlers.get(name) ?? []) callback(...args); }
}
interface InventoryRuntime {
  refreshProperties(generation: number): Promise<void>;
  propertyPaths: Map<string, string>;
  inventoryGeneration: number;
  releaseOutbox: (() => Promise<void>) | undefined;
}
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); http.request.mockReset();
});

async function host(noteCount: number, identityCount: number, followed = false) {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), 'memoro-inventory-'));
  const vaultPath = join(root, 'vault');
  vi.stubEnv('XDG_STATE_HOME', root);
  const ids: string[] = Array.from({ length: identityCount }, () => randomUUID());
  const files = Array.from({ length: noteCount }, (_, index) => ({ path: `Note-${index}.md`, basename: `Note-${index}`, extension: 'md', stat: { size: 18 } })) as TFile[];
  const caches = new Map(files.map((file, index) => [file.path, { frontmatter: ids[index] === undefined ? {} : { memoro_id: ids[index] } }] as const));
  const connectionId = randomUUID(); const workspaceEpoch = randomUUID();
  const device = new DeviceState(join(root, 'memoro-obsidian'), vaultPath);
  let record: FollowRecord | undefined;
  if (followed) {
    const noteId = ids[0]!;
    const registry = new NoteRegistry(device.directory, device.vaultId);
    registry.confirmProperty(noteId, files[0]!.path); registry.close();
    const store = new FollowStore(device.directory, device.vaultId);
    const command = { protocolVersion: 1 as const, operation: 'follow' as const, commandId: randomUUID(), connectionId, workspaceEpoch, noteId, identityMode: 'frontmatter' as const };
    const enrollment = { id: randomUUID(), vaultId: device.vaultId, noteId, workspaceEpoch, identityMode: 'frontmatter' as const,
      lifecycle: 'active' as const, revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    store.prepare(command, files[0]!.path); store.confirm(command.commandId, enrollment); record = store.list()[0]; store.close();
  }
  const counts = { listed: 0, metadata: 0, scans: 0, active: 0, maxActive: 0, bodyReads: 0 };
  const metadata = new Events(); const vault = new Events();
  const requests: string[] = []; const sent: ObsidianCommand[] = [];
  let savedText = '# Saved observation';
  let remoteEnrollment = record?.enrollment ?? null;
  let nextEnrollment: Promise<void> | undefined;
  const app = { metadataCache: { on: metadata.on.bind(metadata), getFileCache(file: TFile) { counts.metadata++; return caches.get(file.path) ?? null; } },
    vault: { on: vault.on.bind(vault), adapter: new (FileSystemAdapter as unknown as new (path: string) => FileSystemAdapter)(vaultPath),
      getMarkdownFiles() { counts.listed++; return files; }, getAbstractFileByPath: (path: string) => files.find(file => file.path === path) ?? null,
      read: async () => { counts.bodyReads++; requests.push('read'); return savedText; } }, workspace: { getActiveViewOfType: () => null } } as unknown as App;
  http.request.mockImplementation(async (input: { url: string; body?: string }) => {
    const url = new URL(input.url); let body: unknown;
    if (url.pathname === '/v1/info') body = { protocolVersion: 1, workspaceEpoch, workspaceLabel: 'Synthetic', capabilities: ['observe_note', 'status'] };
    else if (url.pathname === '/v1/pair') body = { protocolVersion: 1, workspaceEpoch, connectionId, token: 'a'.repeat(43), grantedScopes: ['capture', 'status', 'observe'] };
    else if (url.pathname.startsWith('/v1/enrollments/')) {
      requests.push('enrollment'); const gate = nextEnrollment; nextEnrollment = undefined; if (gate) await gate; body = remoteEnrollment;
    }
    else if (url.pathname.startsWith('/v1/origins/')) { requests.push('origin'); body = null; }
    else if (url.pathname === '/v1/commands') {
      const command = JSON.parse(input.body ?? '{}') as ObsidianCommand; sent.push(command); requests.push('send');
      body = { commandId: command.commandId, workspaceEpoch, sourceId: randomUUID(), sourceVersionId: randomUUID(), documentId: null };
    } else throw new Error('Unexpected mocked request');
    return { status: 200, text: JSON.stringify(body) };
  });
  const plugin = new MemoroPlugin(app, {} as PluginManifest);
  const inventory = plugin as unknown as InventoryRuntime;
  const refresh = inventory.refreshProperties.bind(plugin);
  vi.spyOn(inventory, 'refreshProperties').mockImplementation(async generation => {
    counts.scans++; counts.active++; counts.maxActive = Math.max(counts.maxActive, counts.active);
    try { await refresh(generation); } finally { counts.active--; }
  });
  let closed = false;
  const close = async () => {
    if (closed) return; closed = true;
    const release = inventory.releaseOutbox;
    plugin.onunload(); await release?.();
    rmSync(root, { recursive: true, force: true });
  };
  cleanup.push(close);
  await plugin.onload();
  return { plugin, inventory, counts, metadata, vault, files, ids, caches, record, requests, sent, close,
    setSavedText: (text: string) => { savedText = text; },
    setRemoteEnrollment: (value: FollowRecord['enrollment'] | null) => { remoteEnrollment = value; },
    holdEnrollment: () => { let release!: () => void; nextEnrollment = new Promise<void>(resolve => { release = resolve; }); return release; } };
}

it('coalesces a startup burst and a superseded active scan through actual registered host callbacks', async () => {
  const h = await host(10000, 100);
  for (let i = 0; i < 32; i++) h.metadata.emit('changed', h.files[i]);
  h.metadata.emit('resolved');
  const beforeYield = { ...h.counts };
  await vi.runAllTimersAsync();
  const startup = { ...h.counts };
  const generation = h.inventory.inventoryGeneration;
  expect(h.inventory.propertyPaths.size).toBe(100);
  h.metadata.emit('changed', h.files[0]);
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; i < 8; i++) h.metadata.emit('changed', h.files[i]);
  await vi.runAllTimersAsync();
  const later = { ...h.counts };
  console.log(JSON.stringify({ beforeYield, startup, later, startupGeneration: generation, finalGeneration: h.inventory.inventoryGeneration }));
  expect(beforeYield.metadata).toBe(0);
  expect(startup).toEqual({ listed: 1, metadata: 10000, scans: 1, active: 0, maxActive: 1, bodyReads: 0 });
  expect(later).toEqual({ listed: 3, metadata: 20100, scans: 3, active: 0, maxActive: 1, bodyReads: 0 });
  expect(h.inventory.propertyPaths.size).toBe(100);
  expect(h.plugin.follows!.list()).toEqual([]);
  expect(h.inventory.inventoryGeneration).toBe(generation + 9);
  expect(h.sent).toEqual([]);
});

it('clears authority synchronously, cancels a pre-modify request and pauses read/send until a later complete unique inventory', async () => {
  const h = await host(201, 2, true);
  const record = h.record!;
  const first = h.files[0]!; const last = h.files.at(-1)!;
  await vi.runAllTimersAsync();
  expect(h.inventory.propertyPaths.get(record.enrollment.noteId)).toBe(first.path);
  expect(h.plugin.registry!.find(record.enrollment.noteId)?.confirmed).toBe(true);
  expect(h.plugin.registry!.find(h.ids[1]!)).toBeUndefined();
  expect(await h.plugin.connection!.connect('http://127.0.0.1:5555', 'a'.repeat(32), true)).toBe(true);
  const command: Extract<ObsidianCommand, { operation: 'observe_note' }> = {
    protocolVersion: 1, operation: 'observe_note', commandId: randomUUID(), connectionId: record.connectionId,
    workspaceEpoch: record.enrollment.workspaceEpoch, enrollmentId: record.enrollment.id, baseVersionId: null,
    snapshot: '# Saved observation', origin: { vaultId: record.enrollment.vaultId, noteId: record.enrollment.noteId,
      identityMode: 'frontmatter', title: first.basename, pathHint: first.path },
  };
  const release = h.holdEnrollment();
  h.plugin.outbox!.enqueue(command);
  expect(h.requests).toEqual(['enrollment']);
  h.metadata.emit('changed', first);
  expect(h.inventory.propertyPaths.size).toBe(0);
  h.vault.emit('modify', first); // no metadata readiness proof for this edit yet
  release();
  await vi.advanceTimersByTimeAsync(10);
  await h.plugin.observer!.flush();
  expect(h.counts.scans).toBe(1);
  expect(h.counts.bodyReads).toBe(0);
  expect(h.sent).toEqual([]);
  expect(h.plugin.outbox!.store.list()[0]).toMatchObject({ command, sent: false, receipt: null });

  h.caches.delete(last.path);
  h.metadata.emit('changed', first);
  await vi.advanceTimersByTimeAsync(10);
  expect(h.inventory.propertyPaths.size).toBe(0);
  h.caches.set(last.path, { frontmatter: { memoro_id: record.enrollment.noteId } });
  h.metadata.emit('resolved');
  await vi.advanceTimersByTimeAsync(10);
  expect(h.inventory.propertyPaths.has(record.enrollment.noteId)).toBe(false);
  await h.plugin.observer!.flush();
  expect(h.counts.bodyReads).toBe(0);
  expect(h.sent).toEqual([]);

  h.caches.set(last.path, { frontmatter: {} });
  h.metadata.emit('changed', last); // a genuinely later, complete pass
  expect(h.inventory.propertyPaths.size).toBe(0);
  await vi.advanceTimersByTimeAsync(20);
  expect(h.inventory.propertyPaths.get(record.enrollment.noteId)).toBe(first.path);
  expect(h.sent).toEqual([command]);
  expect(h.requests.slice(0, 3)).toEqual(['enrollment', 'enrollment', 'send']);
  expect(h.plugin.outbox!.store.list()).toEqual([]);

  h.setSavedText('# New saved observation');
  h.vault.emit('modify', first);
  expect(h.inventory.propertyPaths.size).toBe(0);
  await h.plugin.observer!.flush();
  expect(h.counts.bodyReads).toBe(0);
  h.metadata.emit('changed', first);
  await vi.advanceTimersByTimeAsync(20);
  const before = h.requests.length;
  await h.plugin.observer!.flush();
  await vi.advanceTimersByTimeAsync(20);
  expect(h.requests.slice(before)).toEqual(['enrollment', 'read', 'origin', 'enrollment', 'send']);
  expect(h.counts.bodyReads).toBe(1);
  expect(h.sent[1]).toMatchObject({ operation: 'observe_note', snapshot: '# New saved observation', enrollmentId: record.enrollment.id });
  h.setRemoteEnrollment(null);
  h.setSavedText('# Stopped approval');
  h.vault.emit('modify', first);
  h.metadata.emit('resolved');
  await vi.advanceTimersByTimeAsync(20);
  await h.plugin.observer!.flush();
  expect(h.counts.bodyReads).toBe(1); // current identity is insufficient without remote consent
  expect(h.sent).toHaveLength(2);
  expect(h.plugin.follows!.list()).toEqual([record]);
  expect(h.plugin.follows!.pending()).toEqual([]);
  expect(h.plugin.registry!.find(h.ids[1]!)).toBeUndefined();
  expect(h.counts.maxActive).toBe(1);
});

it.each(['scheduled', 'running'] as const)('cancels %s inventory work on unload and never publishes a late map', async stage => {
  const h = await host(201, 10);
  if (stage === 'running') await vi.advanceTimersByTimeAsync(0);
  const before = { ...h.counts };
  expect(before.metadata).toBe(stage === 'running' ? 100 : 0);
  await h.close();
  h.metadata.emit('resolved');
  await vi.runAllTimersAsync();
  expect(h.counts.metadata).toBe(before.metadata);
  expect(h.counts.scans).toBe(before.scans);
  expect(h.counts.active).toBe(0);
  expect(h.inventory.propertyPaths.size).toBe(0);
});

it('keeps the 10,000-note ceiling and handles create/delete/rename invalidation without stale authority', async () => {
  const h = await host(10001, 1);
  await vi.runAllTimersAsync();
  expect(h.counts).toMatchObject({ listed: 1, metadata: 0, active: 0, scans: 1 });
  expect(h.inventory.propertyPaths.size).toBe(0);
  const removed = h.files.pop()!;
  h.vault.emit('delete', removed);
  await vi.runAllTimersAsync();
  expect(h.inventory.propertyPaths.get(h.ids[0]!)).toBe(h.files[0]!.path);
  h.vault.emit('create', removed);
  expect(h.inventory.propertyPaths.size).toBe(0);
  h.vault.emit('rename', h.files[0], 'Previous.md');
  expect(h.inventory.propertyPaths.size).toBe(0);
  await vi.runAllTimersAsync();
  expect(h.inventory.propertyPaths.size).toBe(1);
  expect(h.counts.metadata).toBe(20000);
  expect(h.counts.scans).toBe(3);
  expect(h.counts.maxActive).toBe(1);
});
