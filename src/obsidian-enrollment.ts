import { z } from 'zod';

const id = z.uuid();
const identityMode = z.enum(['device_registry', 'frontmatter']);
const common = { protocolVersion: z.literal(1), connectionId: id, workspaceEpoch: id, commandId: id };
const existing = { enrollmentId: id, expectedRevision: z.number().int().positive() };
export const obsidianEnrollmentCommandSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...common, operation: z.literal('follow'), noteId: id, identityMode }),
  z.strictObject({ ...common, ...existing, operation: z.literal('unfollow') }),
  z.strictObject({ ...common, ...existing, operation: z.literal('identity'), identityMode: z.literal('frontmatter') }),
]);
export const obsidianEnrollmentSchema = z.strictObject({ id, vaultId: id, noteId: id,
  workspaceEpoch: id, identityMode, lifecycle: z.enum(['active', 'revoked']),
  revision: z.number().int().positive(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime() });
export const obsidianEnrollmentReceiptSchema = z.strictObject({ commandId: id, workspaceEpoch: id,
  enrollment: obsidianEnrollmentSchema });
export type ObsidianEnrollmentCommand = z.infer<typeof obsidianEnrollmentCommandSchema>;
