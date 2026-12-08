/* Types for policy.js (the services run as plain Node ESM). */
import type { IncomingMessage, ServerResponse } from 'node:http';

export function isAllowedOrigin(origin: string, extra?: string[]): boolean;
export function isAllowedHost(host: string | undefined, extra?: string[]): boolean;
export function createRateLimiter(max?: number, windowMs?: number, now?: () => number): () => boolean;
export function guardRequest(req: IncomingMessage, res: ServerResponse, allowRate: () => boolean): boolean;
export function readJsonBody(req: AsyncIterable<Uint8Array>, maxBytes: number): Promise<unknown>;
export class SourcePolicyError extends Error {}
export function assertSourceAllowed(code: string): void;
export function parseDependencies(makeRule: string): string[];
export function assertDependenciesAllowed(files: string[], roots: string[]): void;
export function assertAssemblyAllowed(asm: string): void;
export function redactPaths(message: unknown, tmpDir: string): string;
