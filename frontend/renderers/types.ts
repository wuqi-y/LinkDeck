import type { AgentOperation } from '../../shared/agents.ts';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
export type AgentCaller = <T = unknown>(op: AgentOperation, args?: Record<string, unknown>) => Promise<T>;
export type Report = (message: string) => void;
export interface FileReference { path: string; view?: string }
export interface PreviewChunk { path: string; view: string; mime: string; size: number; offset: number; version: string; data: string; line?: number; endLine?: number }
export interface PreviewFile { path: string; mime: string; size: number; version: string; bytes: Uint8Array<ArrayBuffer>; line?: number; endLine?: number }
export interface SourceFile { path: string; view: string; content: string; diff?: string; line?: number; endLine?: number }
export interface Panel { html: string; length: number; version: string; tool: Tool }
export interface Usage { plan: string; updatedAt: number; groups: { name: string; buckets: { name: string; window: string; remaining: number | null; resetAt: number | null }[] }[] }
