import { z } from 'zod';

/** T133 v1 wire contract only. HTTP admission/auth and persistence belong to T134/T135. */
const id = z.uuid();
const text = z.string().min(1).refine(value => new TextEncoder().encode(value).byteLength <= 1024 * 1024,
  'Snapshot exceeds 1 MiB UTF-8').refine(value => !Array.from(value).some(symbol => {
    const code = symbol.charCodeAt(0);
    return symbol.length === 1 && code >= 0xd800 && code <= 0xdfff;
  }), 'Text contains an unpaired UTF-16 surrogate');
export const obsidianScopeSchema = z.enum(['capture', 'status', 'observe']);
export const obsidianErrorCodeSchema = z.enum([
  'VALIDATION', 'PAYLOAD_TOO_LARGE', 'UNAUTHORIZED', 'ORIGIN_REJECTED', 'PAIRING_REJECTED',
  'WORKSPACE_CHANGED', 'CONNECTION_REVOKED', 'IDEMPOTENCY_KEY_REUSED', 'BASE_VERSION_CONFLICT',
  'ORIGIN_CONFLICT', 'NOT_FOUND', 'UNSUPPORTED_PROTOCOL', 'SCOPE_DENIED', 'BUSY', 'INTERNAL',
]);
const origin = z.strictObject({ vaultId: id, noteId: id, identityMode: z.enum(['frontmatter', 'device_registry']),
  title: z.string().min(1).max(512), pathHint: z.string().max(2048) });
const common = { protocolVersion: z.literal(1), commandId: id, workspaceEpoch: id, connectionId: id,
  origin, baseVersionId: id.nullable() };
export const obsidianCommandSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...common, operation: z.literal('capture_selection'), snapshot: text,
    mode: z.enum(['learning', 'source_only']).optional(),
    answer: text.refine(value => new TextEncoder().encode(value).byteLength <= 16384, 'Answer exceeds 16 KiB').nullable().optional(),
    selection: z.strictObject({ start: z.number().int().nonnegative(), end: z.number().int().positive(), exact: text }) }),
  z.strictObject({ ...common, operation: z.literal('observe_note'), snapshot: text,
    enrollmentId: id }),
]).superRefine((command, context) => {
  if (command.operation !== 'capture_selection') return;
  const { start, end, exact } = command.selection;
  if (command.answer !== undefined && command.answer !== null) {
    const offset = exact.indexOf(command.answer);
    if (offset < 0 || exact.indexOf(command.answer, offset + 1) !== -1) {
      context.addIssue({ code: 'custom', message: 'Answer must occur exactly once in the selected passage' });
    }
  }
  const scalars = Array.from(command.snapshot);
  if (start >= end || end > scalars.length || scalars.slice(start, end).join('') !== exact ||
      start > 256 || scalars.length - end > 256) {
    context.addIssue({ code: 'custom', message: 'Selection must exactly match Unicode scalar offsets' });
  }
});
export const obsidianPairRequestSchema = z.strictObject({ protocolVersion: z.literal(1),
  code: z.string().regex(/^[a-f0-9]{32}$/), installationId: id, vaultId: id,
  requestedScopes: z.array(obsidianScopeSchema).min(1).max(3) });
export const obsidianPairResponseSchema = z.strictObject({ protocolVersion: z.literal(1),
  workspaceEpoch: id, connectionId: id, token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  grantedScopes: z.array(obsidianScopeSchema).min(1).max(3) });
export const obsidianInfoResponseSchema = z.strictObject({ protocolVersion: z.literal(1),
  workspaceEpoch: id, workspaceLabel: z.string().min(1).max(256),
  capabilities: z.array(z.enum(['capture_selection', 'observe_note', 'status'])).max(3) });
export const obsidianReceiptSchema = z.strictObject({ commandId: id, workspaceEpoch: id,
  sourceId: id, sourceVersionId: id, documentId: id.nullable() });
export const obsidianCommandStatusSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('committed'), receipt: obsidianReceiptSchema }),
  z.strictObject({ kind: z.literal('unknown'), commandId: id, workspaceEpoch: id }),
]);
export const obsidianStatusRequestSchema = z.strictObject({ protocolVersion: z.literal(1), workspaceEpoch: id,
  connectionId: id, noteIds: z.array(id).min(1).max(40).refine(ids => new Set(ids).size === ids.length, 'Duplicate note IDs'), afterId: id.optional() });
export const obsidianStatusResponseSchema = z.strictObject({ workspaceEpoch: id,
  items: z.array(z.strictObject({ noteId: id, sourceId: id, sourceVersionId: id,
    linkedDocumentCount: z.number().int().nonnegative(), dueItemCount: z.number().int().nonnegative() })).max(40),
  nextCursor: id.nullable() });
export const obsidianErrorSchema = z.strictObject({ code: obsidianErrorCodeSchema,
  message: z.string().min(1).max(1024), retryable: z.boolean() });
export const obsidianRevokeResponseSchema = z.strictObject({ revoked: z.literal(true) });
export type ObsidianCommand = z.infer<typeof obsidianCommandSchema>;

export const obsidianOriginResponseSchema = z.strictObject({ noteId: id, sourceId: id, sourceVersionId: id,
  lifecycle: z.enum(['active', 'archived']) }).nullable();
export const obsidianLinkedDocumentsSchema = z.strictObject({
  items: z.array(z.strictObject({ documentId: id, title: z.string().max(2048) })).max(40), nextCursor: id.nullable(),
});
export const obsidianOpenLinkedSchema = z.strictObject({ documentId: id });
export const obsidianNoteViewSchema = z.strictObject({
  workspaceEpoch: id, noteId: id,
  status: obsidianStatusResponseSchema.shape.items.element.nullable(), documents: obsidianLinkedDocumentsSchema,
});
