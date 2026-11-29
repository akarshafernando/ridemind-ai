import { z } from 'zod';
import { TraceIdSchema } from './common';

export const MemoryTypeSchema = z.enum(['episodic', 'semantic', 'procedural']);
export const MemoryScopeTypeSchema = z.enum([
  'global',
  'tenant',
  'user',
  'project',
  'agent',
]);

/**
 * The caller's scope is deliberately absent from every tool input: it is read
 * from trusted MCP request headers by the memory server, never from model
 * output or tool arguments (blueprint §10.8).
 */
export const SearchMemoryInputSchema = z.object({
  traceId: TraceIdSchema,
  query: z.string().min(2).max(2000),
  memoryTypes: z.array(MemoryTypeSchema).min(1).max(3).optional(),
  limit: z.number().int().min(1).max(20).default(8),
  minSimilarity: z.number().min(0).max(1).default(0.15),
});

export const MemoryRecordSchema = z.object({
  id: z.string().uuid(),
  memoryType: MemoryTypeSchema,
  scopeType: MemoryScopeTypeSchema,
  scopeId: z.string(),
  title: z.string(),
  content: z.string(),
  metadata: z.record(z.unknown()),
  sourceRef: z.string().nullable(),
  status: z.string(),
  version: z.number().int(),
  similarity: z.number().optional(),
  createdAt: z.string(),
});

export const SaveMemoryCandidateInputSchema = z.object({
  traceId: TraceIdSchema,
  memoryType: MemoryTypeSchema,
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(8000),
  metadata: z.record(z.unknown()).optional(),
  sourceRef: z.string().min(1).max(256).optional(),
  version: z.number().int().min(1).max(1000).optional(),
});

export const GetInvestigationHistoryInputSchema = z.object({
  traceId: TraceIdSchema,
  investigationId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(50).default(10),
});

export const InvestigationHistoryItemSchema = z.object({
  investigationId: z.string().uuid(),
  status: z.string(),
  title: z.string(),
  content: z.string(),
  createdAt: z.string(),
});

export const GetProcedureInputSchema = z.object({
  traceId: TraceIdSchema,
  procedureId: z.string().min(1).max(128),
  version: z.number().int().min(1).max(1000).optional(),
});

export const ProcedureSchema = z.object({
  procedureId: z.string(),
  version: z.number().int(),
  status: z.string(),
  content: z.record(z.unknown()),
  allowedTools: z.array(z.string()),
});

export const ForgetMemoryInputSchema = z.object({
  traceId: TraceIdSchema,
  memoryId: z.string().uuid(),
});

export type SearchMemoryInput = z.infer<typeof SearchMemoryInputSchema>;
export type SaveMemoryCandidateInput = z.infer<typeof SaveMemoryCandidateInputSchema>;
export type GetInvestigationHistoryInput = z.infer<
  typeof GetInvestigationHistoryInputSchema
>;
export type GetProcedureInput = z.infer<typeof GetProcedureInputSchema>;
export type ForgetMemoryInput = z.infer<typeof ForgetMemoryInputSchema>;
